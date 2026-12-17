// “能不能跑起来”：
//  1) 提交前检查：mpirun -np 与申请核数、INCAR 并行参数（NCORE / NPAR / KPAR）、k 点与 vasp_std / vasp_gam、分子体系的 ISPIN，
//     每条都带一键修复（patch），由 applyPatch 改写对应文件
//  2) 提交前在超算上按作业脚本加载环境（module load / source），确认程序（vasp_std、g16 …）存在，找不到时列出可用的程序
//  3) 作业结束却没有主日志：读取调度系统输出与 vasp.out 末尾，说明真正的原因
// 纯函数，渲染进程与测试共用。只读取 POTCAR 以外的文件。
import { parseINCAR } from './vasp.js';
import { parsePOSCAR, isIsolatedMolecule } from './structure.js';
import { isTransitionMetal } from './elements.js';
import { systemOf } from './system.js';
import { initialMagnetism } from './spin.js';

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// ---------- 作业脚本里的程序启动行 ----------
const LAUNCHER = /^\s*(?:[\w./$-]*\/)?(mpirun|mpiexec(?:\.hydra)?|srun|aprun|ibrun)\b/;
const OPT_WITH_VALUE = new Set(['-np', '-n', '-c', '-ppn', '-npernode', '--npernode', '-machinefile', '--machinefile', '-hostfile', '--hostfile', '-f', '-host', '--host', '-hosts', '-x',
  '-env', '-map-by', '--map-by', '-bind-to', '--bind-to', '-wdir', '-iface', '-bootstrap', '-perhost', '-rr', '-N', '--ntasks', '--ntasks-per-node', '-p', '--mpi', '-genvlist', '-configfile']);
// 返回 { index（行号，0 起）, line, launcher, np, exe, exeAt（exe 在行内的起始位置） }；找不到返回 null
export function launchLine(script) {
  const L = String(script || '').replace(/\r/g, '').split('\n');
  for (let i = 0; i < L.length; i++) {
    const line = L[i];
    if (/^\s*#/.test(line)) continue;
    const m = line.match(LAUNCHER);
    if (!m) continue;
    const npm = line.match(/\s-(?:np|n)\s+(\d+)/);
    // 逐个读参数，跳过选项及其取值，第一个“像程序名”的就是要运行的程序
    const re = /\S+/g; let t; let first = true; let skip = 0; let exe = null; let exeAt = -1;
    while ((t = re.exec(line))) {
      const w = t[0];
      if (first) { first = false; continue; }
      if (/^[<>|&]|^\d*>/.test(w)) break;
      if (skip) { skip--; continue; }
      if (w === '-genv') { skip = 2; continue; }
      if (OPT_WITH_VALUE.has(w)) { skip = 1; continue; }
      if (w.startsWith('-')) continue;
      if (/^\w+=/.test(w)) continue;
      exe = w; exeAt = t.index; break;
    }
    return { index: i, line, launcher: m[1], np: npm ? +npm[1] : null, exe, exeAt };
  }
  return null;
}
// Gaussian：g16 < job.gjf > job.log
export function gaussianLine(script) {
  const L = String(script || '').replace(/\r/g, '').split('\n');
  for (let i = 0; i < L.length; i++) {
    const m = L[i].match(/^(\s*)(\S+)(\s*<\s*\S+\.(?:gjf|com)\b)/);
    if (m && !/^#/.test(m[2])) return { index: i, line: L[i], exe: m[2], exeAt: m[1].length };
  }
  return null;
}
// 作业要运行的程序（目前检查 VASP 与 Gaussian），key 是集群配置里 exe 的键
export function programOf(script, software, exeNames = {}) {
  if (software === 'vasp') {
    const l = launchLine(script); if (!l?.exe) return null;
    const base = l.exe.split('/').pop();
    const key = Object.entries({ vasp_std: exeNames.vasp_std, vasp_gam: exeNames.vasp_gam, vasp_ncl: exeNames.vasp_ncl }).find(([, v]) => v && v === l.exe)?.[0]
      || (/gam/i.test(base) ? 'vasp_gam' : /ncl|soc|noncol/i.test(base) ? 'vasp_ncl' : 'vasp_std');
    return { exe: l.exe, key, launcher: l.launcher, line: l };
  }
  if (software === 'gaussian') {
    const g = gaussianLine(script); if (!g) return null;
    return { exe: g.exe, key: 'gaussian', launcher: null, line: g };
  }
  return null;
}
// 把启动行里的程序名换掉（其余参数、重定向不变）
export function replaceExe(script, software, to) {
  const s = String(script || '').replace(/\r/g, '');
  const l = software === 'gaussian' ? gaussianLine(s) : launchLine(s);
  if (!l?.exe) return s;
  const L = s.split('\n');
  L[l.index] = l.line.slice(0, l.exeAt) + to + l.line.slice(l.exeAt + l.exe.length);
  return L.join('\n');
}

// ---------- 提交前检查 ----------
const divisors = (n) => { const d = []; for (let i = 1; i <= n; i++) if (n % i === 0) d.push(i); return d; };
// 常用的 NCORE：能整除每组进程数，且最好整除每节点核数；取不超过 8 的最大值
export function bestNcore(per, perNode = null) {
  const ok = divisors(per).filter(d => d <= 8 && (!perNode || perNode % d === 0));
  return ok.length ? ok[ok.length - 1] : 1;
}
function kmeshOf(kp) {
  const kl = String(kp || '').replace(/\r/g, '').split('\n');
  if (+kl[1] !== 0 || !/^\s*[gGmM]/.test(kl[2] || '')) return null;
  const mesh = (kl[3] || '').trim().split(/\s+/).slice(0, 3).map(Number);
  return mesh.length === 3 && mesh.every(v => Number.isFinite(v) && v >= 1) ? mesh : null;
}
export const GAMMA_KPOINTS = 'Gamma only (isolated molecule)\n0\nGamma\n  1 1 1\n  0 0 0\n';

// files：{ 文件名: 内容 }；res：parseResources 的结果；exeNames：集群配置里的程序名
export function runChecks(files, { script = 'job.sh', res = {}, exeNames = {} } = {}) {
  const out = [];
  const s = files[script];
  if (s == null) return out;
  const L = launchLine(s);
  const total = res.total || (res.coresPerNode ? res.coresPerNode * (res.nodes || 1) : null);
  // 1. mpirun -np 与调度系统申请的核数
  if (L?.np && total && L.np !== total) {
    if (L.np > total) out.push({ level: 'error', file: script, msg: `${L.launcher} -np ${L.np} 大于脚本向调度系统申请的 ${total} 核：会超额占用 CPU（${(L.np / total).toFixed(1).replace(/\.0$/, '')} 倍），计算变慢甚至被终止`, fix: `改为 -np ${total}；确实要用 ${L.np} 核的话，同时把申请的核数改成 ${L.np}`, patch: { file: script, kind: 'np', value: total, label: `改为 -np ${total}` } });
    else out.push({ level: 'warning', file: script, msg: `${L.launcher} -np ${L.np} 小于申请的 ${total} 核：多申请的核会空着`, fix: `改为 -np ${total}`, patch: { file: script, kind: 'np', value: total, label: `改为 -np ${total}` } });
  }
  const procs = total || L?.np;   // 以调度系统实际分配的核数为准（-np 不一致的问题上面已单独提示）
  // 2. VASP 并行参数
  if (files.INCAR != null) {
    const { tags } = parseINCAR(files.INCAR);
    const int = (k) => (k in tags && /^\s*\d+/.test(tags[k]) ? parseInt(tags[k], 10) : null);
    const perNode = res.coresPerNode || null;
    if (procs) {
      let kpar = int('KPAR') || 1;
      if (kpar > 1 && procs % kpar) {
        const k2 = divisors(procs).filter(d => d <= kpar).pop();
        out.push({ level: 'error', file: 'INCAR', msg: `KPAR = ${kpar} 不能整除进程数 ${procs}`, fix: `改为 KPAR = ${k2}`, patch: { file: 'INCAR', kind: 'incar', set: { KPAR: k2 }, label: `改为 KPAR = ${k2}` } });
        kpar = k2;
      }
      const per = procs / kpar;
      const nc = bestNcore(per, perNode);
      const ncore = int('NCORE'), npar = int('NPAR');
      const grp = `每组进程数 ${per}（${procs} 个进程${kpar > 1 ? ` ÷ KPAR ${kpar}` : ''}）`;
      if (ncore && per % ncore) out.push({ level: 'error', file: 'INCAR', msg: `NCORE = ${ncore} 不能整除${grp}：VASP 无法按它分组，会报错退出或被迫改设置`, fix: `改为 NCORE = ${nc}（能整除 ${per}${perNode ? ` 和每节点 ${perNode} 核` : ''}）；不确定可以删掉 NCORE 用默认值`, patch: { file: 'INCAR', kind: 'incar', set: { NCORE: nc }, remove: ['NPAR'], label: `改为 NCORE = ${nc}` } });
      else if (ncore && perNode && ncore > perNode) out.push({ level: 'warning', file: 'INCAR', msg: `NCORE = ${ncore} 大于每节点 ${perNode} 核：一条能带要跨节点通信，会很慢`, fix: `改为 NCORE = ${nc}`, patch: { file: 'INCAR', kind: 'incar', set: { NCORE: nc }, label: `改为 NCORE = ${nc}` } });
      if (npar && !ncore && per % npar) out.push({ level: 'error', file: 'INCAR', msg: `NPAR = ${npar} 不能整除${grp}`, fix: `改用 NCORE = ${nc}`, patch: { file: 'INCAR', kind: 'incar', set: { NCORE: nc }, remove: ['NPAR'], label: `改用 NCORE = ${nc}` } });
    }
    // 3. k 点与程序版本；分子体系
    let st = null; try { st = files.POSCAR ? parsePOSCAR(files.POSCAR) : null; } catch { st = null; }
    const molecule = st ? isIsolatedMolecule(st) : false;
    const mesh = kmeshOf(files.KPOINTS);
    const nk = mesh ? mesh[0] * mesh[1] * mesh[2] : null;
    const exe = L?.exe ? L.exe.split('/').pop() : '';
    const isGam = /gam/i.test(exe), isStd = !!exe && !isGam && !/ncl|soc|noncol/i.test(exe);
    if (isGam && nk && nk > 1) out.push({ level: 'error', file: script, msg: `${exe} 是 Γ 点专用版，但 KPOINTS 是 ${mesh.join('×')} 网格`, fix: `改用 ${exeNames.vasp_std || 'vasp_std'}，或把 KPOINTS 改为 Γ 点`, patch: { file: script, kind: 'exe', to: exeNames.vasp_std || 'vasp_std', label: `改用 ${exeNames.vasp_std || 'vasp_std'}` } });
    if (molecule && nk && nk > 1) out.push({ level: 'warning', file: 'KPOINTS', msg: `孤立分子（三个方向都有超过 6 Å 的真空）只需要 Γ 点，当前 ${mesh.join('×')} 网格只会成倍增加计算量`, fix: 'KPOINTS 改为 Gamma 1 1 1', patch: { file: 'KPOINTS', kind: 'text', text: GAMMA_KPOINTS, label: '改为 Γ 点（1 1 1）' } });
    if (isStd && (nk === 1 || (molecule && nk && nk > 1)) && exeNames.vasp_gam && exeNames.vasp_gam !== exe) out.push({ level: 'info', file: script, msg: `只用 Γ 点时，Γ 点专用版 ${exeNames.vasp_gam} 通常比 ${exe} 快 1.5–2 倍`, fix: `把程序改为 ${exeNames.vasp_gam}（提交时会先确认超算上有这个程序）`, patch: { file: script, kind: 'exe', to: exeNames.vasp_gam, label: `改用 ${exeNames.vasp_gam}` } });
    if (molecule && int('ISPIN') === 2 && st) {
      // 自由基、O₂、磁性元素本来就需要 ISPIN = 2，不提示
      if (!initialMagnetism(st, systemOf(st)).needed && !st.atoms.some(a => isTransitionMetal(a.el))) out.push({ level: 'info', file: 'INCAR', msg: '分子体系设置了 ISPIN = 2：闭壳层分子（电子全部配对）用 ISPIN = 1 可以省约一半时间，也不会收敛到虚假的自旋极化态', fix: '只有自由基、三重态或断键过程才需要 ISPIN = 2；确认是闭壳层再改', patch: { file: 'INCAR', kind: 'incar', set: { ISPIN: 1 }, remove: ['MAGMOM'], label: '改为 ISPIN = 1（删掉 MAGMOM）' } });
    }
  }
  return out;
}

// 应用一键修复
export function applyPatch(text, p) {
  const s = String(text ?? '');
  if (p.kind === 'np') {
    const l = launchLine(s); if (!l) return s;
    const L = s.replace(/\r/g, '').split('\n');
    L[l.index] = l.line.replace(/(\s-(?:np|n)\s+)\d+/, `$1${p.value}`);
    return L.join('\n');
  }
  if (p.kind === 'exe') return replaceExe(s, p.software || 'vasp', p.to);
  if (p.kind === 'text') return p.text;
  if (p.kind === 'incar') {
    let L = s.replace(/\r/g, '').split('\n');
    for (const k of p.remove || []) L = L.filter(l => !new RegExp(`^\\s*${k}\\s*=`, 'i').test(l.replace(/[#!].*$/, '')));
    for (const [k, v] of Object.entries(p.set || {})) {
      const re = new RegExp(`^(\\s*${k}\\s*=\\s*)([^#!;\\n]*?)(\\s*(?:[#!;].*)?)$`, 'i');
      const i = L.findIndex(l => re.test(l));
      if (i >= 0) L[i] = L[i].replace(re, `$1${v}$3`);
      else { let end = L.length; while (end > 0 && !L[end - 1].trim()) end--; L.splice(end, 0, `${k} = ${v}`); }
    }
    return L.join('\n');
  }
  return s;
}

// ---------- 提交前在超算上检查程序是否存在 ----------
// 作业脚本里设置运行环境的行（module / source / export / conda / spack / ulimit），只取启动行之前的
const ENV_LINE = /^\s*(?:module\s+(?:load|add|purge|use|swap|switch|unload)\b|ml\s+\S|(?:source|\.)\s+\S|export\s+\w+=|conda\s+activate\b|spack\s+load\b|ulimit\s)/;
export function envLinesOf(script, software = 'vasp') {
  const s = String(script || '').replace(/\r/g, '');
  const l = software === 'gaussian' ? gaussianLine(s) : launchLine(s);
  const L = s.split('\n').slice(0, l ? l.index : undefined);
  return L.filter(x => ENV_LINE.test(x) && !/^\s*#/.test(x)).map(x => x.trim());
}
// 按顺序执行这些行，再检查程序；同时列出加载后可用的同类程序、主目录与常见位置里的 VASP、可用的 VASP 模块
export function envCheckScript(envLines, exes, { software = 'vasp' } = {}) {
  const family = software === 'gaussian' ? 'g16|g09|g03' : 'vasp';
  const L = ['exec 2>&1', 'echo "@@ENV"', ...envLines, 'echo "@@CHECK"'];
  for (const e of exes.filter(Boolean)) L.push(`p=$(command -v ${q(e)} 2>/dev/null) && echo "@@HAS ${e.replace(/[^\w./+-]/g, '')} $p" || echo "@@MISS ${e.replace(/[^\w./+-]/g, '')}"`);
  L.push(`echo "@@CMDS"; compgen -c 2>/dev/null | grep -E '^(${family})' | sort -u | head -60`);
  if (software === 'vasp') {
    L.push('echo "@@ALT"; for d in $HOME/*/bin $HOME/*/*/bin $HOME/*/*/*/bin /share/apps/vasp*/bin /share/apps/vasp*/*/bin /share/apps/*/vasp*/bin /opt/vasp*/bin /opt/*/vasp*/bin /public/software/vasp*/bin /public/software/*/vasp*/bin; do for f in "$d"/vasp*; do [ -f "$f" ] && [ -x "$f" ] && echo "$f"; done; done 2>/dev/null | sort -u | head -40');
    L.push('echo "@@MODS"; (module -t avail 2>&1 | grep -iE "(^|/)vasp" | grep -v ":$" | head -20) || true');
  }
  L.push('true');
  return L.join('\n');
}
export function parseEnvCheck(text) {
  const r = { has: {}, missing: [], cmds: [], alts: [], mods: [], envOut: [] };
  let k = null;
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const m = line.match(/^@@(ENV|CHECK|CMDS|ALT|MODS)$/); if (m) { k = m[1]; continue; }
    let h;
    if ((h = line.match(/^@@HAS (\S+) (.+)$/))) { r.has[h[1]] = h[2]; continue; }
    if ((h = line.match(/^@@MISS (\S+)$/))) { r.missing.push(h[1]); continue; }
    if (!line) continue;
    if (k === 'ENV') r.envOut.push(line);
    else if (k === 'CMDS') r.cmds.push(line);
    else if (k === 'ALT') r.alts.push(line);
    else if (k === 'MODS') r.mods.push(line.replace(/\(D\)|\(L\)/g, '').trim());
  }
  return r;
}
// 同一类程序的常见名字（按推荐顺序）：不同站点 / 版本的 VASP 命名不一样
const FAMILY = {
  vasp_std: ['vasp_std', 'vasp', 'vasp-std', 'vasp.std', 'vasp_std.x', 'vasp6', 'vasp5', 'vasp-vtst', 'vasp_vtst'],
  vasp_gam: ['vasp_gam', 'vasp-gamma', 'vasp_gamma', 'vasp-gam', 'vasp.gam', 'vasp_gam.x'],
  vasp_ncl: ['vasp_ncl', 'vasp-soc', 'vasp_soc', 'vasp-ncl', 'vasp-noncol', 'vasp_ncl.x'],
  gaussian: ['g16', 'g09', 'g03'],
};
const ROLE = (n) => (/gam/i.test(n) ? 'Γ 点专用版' : /ncl|soc|noncol/i.test(n) ? '非共线 / 自旋轨道耦合版' : /vtst/i.test(n) ? '带 VTST 插件的标准版' : /^g\d\d/.test(n) ? 'Gaussian' : '标准版');
// 环境里可用的候选（推荐的排第一）；另附其他位置找到的同类程序（绝对路径）
export function exeCandidates(key, env) {
  const fam = FAMILY[key] || [];
  // vaspkit、vasp2xxx、各种 .py / .sh 小工具不是 VASP 本身
  const avail = env.cmds.filter(c => (key === 'gaussian' ? /^g\d\d$/.test(c) : /^vasp/i.test(c) && !/kit|tool|^vasp2|\.(py|pl|sh)$/i.test(c)));
  const rank = (c) => { const i = fam.indexOf(c); return i >= 0 ? i : 100 + (FAMILY.vasp_std.includes(c) || FAMILY.vasp_gam.includes(c) || FAMILY.vasp_ncl.includes(c) ? 50 : 0); };
  const list = [...new Set(avail)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map(c => ({ name: c, role: ROLE(c), fits: fam.includes(c) }));
  // 加载环境后已经能直接用的（同名命令）不重复列出
  const altFam = key === 'gaussian' ? [] : env.alts.filter(p => fam.includes(p.split('/').pop()) && !avail.includes(p.split('/').pop()));
  const alts = altFam.map(p => ({ name: p, role: ROLE(p.split('/').pop()), fits: true, outside: true }));
  return { list, alts, recommended: list.find(x => x.fits)?.name || null };
}

// ---------- 作业结束但没有主日志：诊断 ----------
export function failureProbeCommand(j) {
  const id = String(j.id || '').replace(/[^\w.-]/g, '');
  const L = [`cd ${q(j.remoteDir)} 2>/dev/null || { echo '@@NODIR'; exit 0; }`, 'echo "@@LS"; ls -1 2>/dev/null | head -n 80'];
  if (id) L.push(`for f in $(ls -t *${id}*.out *${id}*.err *${id}*.log 2>/dev/null | head -n 3); do echo "@@F $f"; tail -n 60 "$f"; done`);
  for (const f of ['vasp.out', j.software === 'gaussian' ? j.mainLog : null].filter(Boolean)) L.push(`if [ -f ${q(f)} ]; then echo "@@F ${f.replace(/[^\w.-]/g, '')}"; tail -n 60 ${q(f)}; echo "@@COUNT $(grep -c -E 'execvp|command not found|No such file or directory' ${q(f)})"; fi`);
  L.push('true');
  return L.join('\n');
}
const DIAG = [
  { code: 'exe', re: /execvp error on file\s+(\S+)|(?:^|[\s:])([\w./+-]+): command not found|exec(?:vp)?: ?([\w./+-]+): (?:not found|No such file or directory)|Cannot (?:execute|run) program "?([\w./+-]+)/m,
    title: (n) => (/^(mpirun|mpiexec|srun)/.test(n) ? `找不到 MPI 启动命令 ${n}` : `找不到程序 ${n}`),
    fix: (n) => (/^(mpirun|mpiexec|srun)/.test(n)
      ? '作业脚本没有加载 MPI 环境：在“设置 → 超算服务器 → 软件环境 → VASP 加载”里加上 MPI 的 module load（例如 intel/mpi、openmpi），或问管理员'
      : `作业脚本加载的环境里没有 ${n}（不同超算 / 版本的 VASP 程序名不一样，例如有的 module 提供的是 vasp、vasp-gamma）。下次提交时软件会先在超算上检查，并列出实际可用的程序让你选；也可以在“设置 → 超算服务器 → 可执行文件”里改`) },
  { code: 'module', re: /Unable to locate a modulefile for '([^']+)'|The following module\(s\) are unknown: "?([^"\n]+?)"?\s*$/m,
    title: (n) => `module 加载失败：${n}`, fix: () => '模块名写错或这个超算上没有：在终端运行 module avail 查看正确名称，再到“设置 → 超算服务器 → 软件环境”修改对应的“加载”一栏' },
  { code: 'module', re: /module: command not found/, title: () => 'module 命令不可用', fix: () => '作业脚本在非登录环境下运行，找不到 module：在“设置 → 超算服务器 → 环境初始化”加一行 source /etc/profile 或 source /etc/profile.d/modules.sh' },
  { code: 'lib', re: /error while loading shared libraries: (\S+?):/, title: (n) => `缺少运行库 ${n}`, fix: () => '程序编译时用的 Intel / MKL / MPI 环境没有加载（或版本不一致）：在“设置 → 超算服务器 → 软件环境 → VASP 加载”里 module load 或 source 对应的环境，和编译时保持一致' },
  { code: 'slots', re: /There are not enough slots available|more processes than (?:there are )?(?:available )?slots|oversubscri/i, title: () => 'mpirun 的进程数超过了申请的核数', fix: () => '把 mpirun -np 改成与申请的核数一致（提交前检查会提示并一键修改）' },
  { code: 'potcar', re: /POTCAR[^\n]*(?:No such file|not found)|cat: [^\n]*POTCAR[^\n]*No such file|ERROR[^\n]*POTCAR/i, title: () => '缺少 POTCAR', fix: () => '在“设置 → 超算服务器 → 集群配置 → POTCAR 库路径”点“查找…”，然后重新提交' },
  { code: 'ncore', re: /M_divide: can not subdivide|NPAR[^\n]*(?:not|must)[^\n]*divis|NCORE[^\n]*(?:not|must)[^\n]*divis/i, title: () => 'NCORE / NPAR 与进程数不匹配', fix: () => 'NCORE 要能整除每个 k 点组的进程数（提交前检查会提示并一键修改），不确定可以删掉 NCORE' },
  { code: 'time', re: /DUE TO TIME LIMIT|TERM_RUNLIMIT|walltime[^\n]*exceeded/i, title: () => '超过作业时长上限被终止', fix: () => '增加时长，或从中间结果续算（VASP 把 CONTCAR 复制为 POSCAR）' },
  { code: 'memory', re: /oom-kill|Out Of Memory|exceeded memory|TERM_MEMLIMIT|\bKilled\b/, title: () => '内存不足被系统终止', fix: () => '增加内存申请或节点数；VASP 可减小 NCORE、关闭 LWAVE/LCHARG' },
  { code: 'crash', re: /Segmentation fault|SIGSEGV|forrtl: severe|BAD TERMINATION|MPI_ABORT|Bus error/i, title: () => '程序异常退出（段错误 / MPI 终止）', fix: () => '常见原因：内存或栈空间不足（脚本里加 ulimit -s unlimited）、程序与 MPI 版本不匹配、输入有误；看 vasp.out 末尾的报错' },
];
// text：failureProbeCommand 的输出（或任意日志片段）。返回 { code, title, fix, exit, count, files } 或 null
export function diagnoseFailure(text) {
  const t = String(text || '').replace(/\r/g, '');
  const exit = (() => { const m = [...t.matchAll(/QF_DONE\s+(-?\d+)/g)]; return m.length ? +m[m.length - 1][1] : null; })();
  const files = (t.match(/^@@LS\n([\s\S]*?)(?=^@@|\s*$)/m)?.[1] || '').split('\n').filter(Boolean);
  for (const d of DIAG) {
    const m = t.match(d.re);
    if (!m) continue;
    const name = (m.slice(1).find(Boolean) || '').trim();
    const count = d.code === 'exe' && name ? (t.match(new RegExp(`execvp error on file ${name.replace(/[.+]/g, '\\$&')}|${name.replace(/[.+]/g, '\\$&')}: command not found`, 'g')) || []).length : null;
    return { code: d.code, title: d.title(name), fix: d.fix(name), exit, count, files };
  }
  if (exit != null && exit !== 0) return { code: 'exit', title: `程序异常退出（退出码 ${exit}）`, fix: '看 vasp.out（或主日志）和调度系统输出文件末尾的报错', exit, count: null, files };
  return null;
}
