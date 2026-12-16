// 超算环境探测与连接测试（设置页和首次向导共用）
import { api } from './state.js';
import { mergeProfile } from './calc.js';
import { detectCommand as toolsCommand, parseDetect as parseTools, envFromDetect } from '../../core/tools.js';
import { potcarFindScript, rankPotcarLibs } from '../../core/potcar.js';

// 在登录节点上执行一组只读命令，识别调度系统、分区、核数/内存、软件模块、POTCAR 库；
// 最后附上 xTB / CREST 检测（与“检测 / 一键安装…”窗口同一套逻辑：加载命令、安装目录、主目录、conda）
const DETECT = [
  'echo "##HOST"; hostname; whoami',
  'echo "##SCHED"; for c in sbatch qsub bsub; do command -v $c >/dev/null 2>&1 && echo $c; done; true',
  'echo "##LSID"; (command -v lsid >/dev/null && timeout 20 lsid 2>/dev/null | head -3) || true',
  'echo "##SINFO"; (sinfo -h -o "%P|%c|%m|%l|%a|%D" 2>/dev/null | head -20) || true',
  'echo "##LSFQ"; (command -v bqueues >/dev/null && bqueues -w 2>/dev/null | tail -n +2 | head -12) || true',
  'echo "##LSFH"; (command -v lshosts >/dev/null && lshosts -w 2>/dev/null | awk \'NR>1 && $5 ~ /^[0-9]+$/ {print $5" "$6}\' | sort | uniq -c | sort -rn | head -1) || true',
  // LSF 实际分配的是“槽”：bhosts 的 MAX 列（lshosts 的 ncpus 可能把超线程也算上，偏大）；各队列每个作业的核数上限
  'echo "##LSFB"; (command -v bhosts >/dev/null && timeout 20 bhosts -w 2>/dev/null | awk \'NR>1 && $2 !~ /unavail|unreach|closed_Adm|closed_Lock|closed_LIM/ && $4 ~ /^[0-9]+$/ {print $4}\' | sort | uniq -c | sort -rn | head -1) || true',
  'echo "##LSFL"; (command -v bqueues >/dev/null && timeout 20 bqueues -l 2>/dev/null | awk \'/^QUEUE:/{q=$2} /^ *(TASKLIMIT|PROCLIMIT) *$/{getline; n=split($0,a," "); if(n) print q, a[n]}\') || true',
  'echo "##PBSQ"; (command -v qstat >/dev/null && qstat -Q 2>/dev/null | tail -n +3 | head -12) || true',
  'echo "##MODULES"; (module -t avail 2>&1 | grep -iE "gaussian|g16|g09|vasp|xtb|crest|multiwfn|intel|oneapi|openmpi|mpich|impi" | grep -v ":$" | head -60) || true',
  'echo "##WHICH"; for c in g16 vasp_std vasp_gam vasp_ncl xtb crest Multiwfn formchk mpirun srun; do p=$(command -v $c 2>/dev/null) && echo "$c $p"; done; true',
  // POTCAR 库：vaspkit 配置 → 环境变量 → 常见位置 → 在共享目录中搜索（只判断文件是否存在，不读取内容）
  'echo "##POTCAR"; ' + potcarFindScript(),
  'echo "##CPU"; nproc 2>/dev/null; awk \'/MemTotal/{printf "%d\\n", $2/1048576}\' /proc/meminfo 2>/dev/null',
].join('; ');
export const detectScript = (profile, dir = '~') => `${DETECT}; echo "##TOOLS"; (\n${toolsCommand(mergeProfile(JSON.parse(JSON.stringify(profile || {}))), dir)}\n)`;

export function parseDetect(stdout, profileIn = {}) {
  const sec = {}; let k = null;
  for (const l of String(stdout).split('\n')) { const m = l.match(/^##(\w+)/); if (m) { k = m[1]; sec[k] = []; } else if (k && l.trim()) sec[k].push(l.trim()); }
  const p = mergeProfile(JSON.parse(JSON.stringify(profileIn || {})));
  const notes = [];
  const sch = sec.SCHED || [];
  // 以“能正常查询队列”为准：LSF 集群常带一个 qsub 兼容命令（直接调用可能报错甚至段错误），不能只看命令是否存在
  const works = { slurm: (sec.SINFO || []).length > 0, lsf: (sec.LSFQ || []).length > 0 || (sec.LSID || []).some(l => /LSF|IBM Spectrum/i.test(l)), pbs: (sec.PBSQ || []).length > 0 };
  const has = { slurm: sch.includes('sbatch'), lsf: sch.includes('bsub'), pbs: sch.includes('qsub') };
  const sched = ['slurm', 'lsf', 'pbs'].find(k => has[k] && works[k]) || ['slurm', 'lsf', 'pbs'].find(k => works[k]) || ['slurm', 'lsf', 'pbs'].find(k => has[k]);
  if (sched) p.scheduler = sched;
  const names = { slurm: 'Slurm', pbs: 'PBS / Torque', lsf: 'LSF' };
  const foundSched = Object.keys(has).filter(k => has[k]);
  notes.push(!sch.length ? '没有找到 sbatch / qsub / bsub：登录节点可能不能提交，或需要先 module load，请向管理员确认'
    : `调度系统：${names[p.scheduler]}${foundSched.length > 1 ? `（同时找到 ${foundSched.map(k => ({ slurm: 'sbatch', lsf: 'bsub', pbs: 'qsub' }[k])).join(' / ')}，按能正常查询队列的 ${names[p.scheduler]} 判断；不对请手动修改）` : ''}`);
  const parts = (sec.SINFO || []).map(l => l.split('|')).filter(x => x.length >= 3);
  if (parts.length) {
    const up = parts.filter(x => !x[4] || /up/i.test(x[4]));
    const def = up.find(x => x[0].endsWith('*')) || up[0] || parts[0];
    if (!p.partition) p.partition = def[0].replace('*', '');
    const c = parseInt(def[1], 10); if (c) p.coresPerNode = c;
    const mem = parseInt(def[2], 10); if (mem) p.memPerNodeGB = Math.max(1, Math.floor(mem / 1024));
    // 分区时长上限小于默认 24 小时时，默认时长取上限
    const lim = def[3] || '';
    const m2 = lim.match(/^(?:(\d+)-)?(\d+):(\d+)(?::(\d+))?$/);
    if (m2) { const hrs = (+(m2[1] || 0)) * 24 + +m2[2]; if (hrs < 24) p.walltime = `${String(hrs).padStart(2, '0')}:${m2[3]}:00`; }
    notes.push(`分区：${parts.map(x => x[0]).join('、')}；默认用 ${p.partition}（每节点 ${p.coresPerNode} 核、${p.memPerNodeGB} GB）`);
  } else if (p.scheduler === 'lsf' && sec.LSFQ?.length) {
    const q = sec.LSFQ.map(l => l.split(/\s+/)).filter(x => x[0] && /open/i.test(x[2] || 'open'));
    if (q.length && !p.partition) p.partition = (q.find(x => x[0] === 'normal') || q[0])[0];
    const hst = (sec.LSFH?.[0] || '').trim().split(/\s+/);   // "<主机数> <核数> <内存>"
    if (+hst[1]) p.coresPerNode = +hst[1];
    const slots = +((sec.LSFB?.[0] || '').trim().split(/\s+/)[1] || 0);   // "<主机数> <每节点槽数>"
    if (slots) p.coresPerNode = slots;
    const mem = (hst[2] || '').match(/([\d.]+)([GMT])/i); if (mem) p.memPerNodeGB = Math.floor(+mem[1] * (/t/i.test(mem[2]) ? 1024 : /m/i.test(mem[2]) ? 1 / 1024 : 1));
    // 队列每个作业的核数上限（TASKLIMIT / PROCLIMIT）：默认核数不超过它，否则提交会被拒（Too many tasks requested）
    const qlim = Object.fromEntries((sec.LSFL || []).map(l => l.trim().split(/\s+/)).filter(x => x[0] && +x[1]).map(x => [x[0], +x[1]]));
    const lim = qlim[p.partition];
    let limNote = '';
    if (lim) {
      if (p.coresPerNode > lim) { p.coresPerNode = lim; p.nodes = 1; }
      else if (p.coresPerNode * (p.nodes || 1) > lim) p.nodes = Math.max(1, Math.floor(lim / p.coresPerNode));
      limNote = `；队列 ${p.partition} 每个作业最多 ${lim} 核`;
    }
    notes.push(`队列：${q.map(x => x[0]).join('、')}；默认用 ${p.partition}${+hst[1] || slots ? `（每节点 ${p.coresPerNode} 核、${p.memPerNodeGB} GB）` : ''}${limNote}`);
  } else if (sec.PBSQ?.length) {
    const q = sec.PBSQ.map(l => l.split(/\s+/)[0]).filter(Boolean);
    if (q.length && !p.partition) p.partition = q[0];
    notes.push(`队列：${q.join('、')}`);
  }
  const mods = sec.MODULES || [];
  const pick = (re) => { const c = mods.filter(x => re.test(x)); return c.sort((a, b) => (b.includes('(D)') - a.includes('(D)')) || b.localeCompare(a, undefined, { numeric: true }))[0]?.replace(/\(D\)|\(L\)/g, '').trim(); };
  const found = { gaussian: pick(/g16|gaussian/i), vasp: pick(/vasp/i), xtb: pick(/^xtb|\/xtb/i), crest: pick(/crest/i), multiwfn: pick(/multiwfn/i) };
  const which = Object.fromEntries((sec.WHICH || []).map(l => l.split(/\s+/)));
  const orig = { ...p.modules };
  const isModLine = (v) => !String(v || '').trim() || /^\s*module\s+(load|add)\s/.test(v);
  for (const [sw, mod] of Object.entries(found)) {
    // module load 按探测结果更新；找不到模块时清空，避免作业脚本因 module load 失败而中断。
    // 你自己写的命令（source …、export PATH=… 等，包括一键安装写入的）保留不动
    if (isModLine(orig[sw])) p.modules[sw] = mod ? 'module load ' + mod : '';
  }
  if (which.srun && !which.mpirun && p.scheduler === 'slurm') p.exe.mpirun = 'srun';
  // xTB / CREST：以“实际找到并能运行”为准
  const tools = sec.TOOLS ? parseTools(sec.TOOLS.join('\n')) : null;
  const toolNote = {};
  if (tools) {
    const useDir = {};
    const ver = (x) => (x.version.match(/\d+\.\d+(?:\.\d+)?/) || [''])[0];
    for (const t of ['xtb', 'crest']) {
      const x = tools[t];
      const more = x.more ? `；另有 ${x.more} 个安装，已选最新且能运行的` : '';
      if (x.where === 'env') {
        if (String(orig[t] || '').trim()) p.modules[t] = orig[t];        // 当前加载命令已验证可用
        toolNote[t] = `可用 ${x.path}${ver(x) ? '（' + ver(x) + '）' : ''}${p.modules[t] ? '' : '，已在 PATH'}`;
      } else if (x.where === 'dir') {
        useDir[t] = true;
        toolNote[t] = `已安装在 ${x.path.replace(/\/[^/]+$/, '')}${ver(x) ? '（' + ver(x) + '）' : ''}，已填写加载命令${more}`;
      } else {
        if (!isModLine(orig[t])) p.modules[t] = found[t] ? 'module load ' + found[t] : '';   // 自己写的命令已找不到程序
        toolNote[t] = x.problem ? `找到 ${x.path} 但无法运行（${x.problem.slice(0, 80)}）` : null;
      }
    }
    const patch = envFromDetect({ xtb: useDir.xtb ? tools.xtb : {}, crest: useDir.crest ? tools.crest : {} }, p);
    if (patch) { Object.assign(p.modules, patch.modules); Object.assign(p.exe, patch.exe); }
  }
  const LABEL = { gaussian: 'Gaussian', vasp: 'VASP', xtb: 'xTB', crest: 'CREST', multiwfn: 'Multiwfn' };
  const okList = ['gaussian', 'vasp', 'xtb', 'crest', 'multiwfn'].map(sw => {
    const inPath = { gaussian: which.g16, vasp: which.vasp_std, xtb: which.xtb, crest: which.crest, multiwfn: which.Multiwfn }[sw];
    const kept = !isModLine(orig[sw]) && p.modules[sw] === orig[sw];
    return `${LABEL[sw]}：${toolNote[sw] || (kept ? '保留你填写的加载命令' : found[sw] ? '模块 ' + found[sw] : inPath ? '已在 PATH' : '未找到（用到时请在“软件环境”里手动填写加载命令' + (sw === 'xtb' || sw === 'crest' ? '，或点“检测 / 一键安装…”' : '') + '）')}`;
  });
  notes.push(...okList);   // 每个软件一行
  const libs = rankPotcarLibs((sec.POTCAR || []).join('\n'));
  if (libs.length) {
    p.potcarRoot = libs[0].path;
    notes.push(`POTCAR 库：${libs[0].path}（${libs[0].label}${libs.length > 1 ? `；另找到 ${libs.length - 1} 个，可在“POTCAR 库路径”旁点“查找…”切换` : ''}）`);
  } else notes.push('没有找到 POTCAR 库（做 VASP 计算时请在“POTCAR 库路径”填写，或点旁边的“查找…”；不知道在哪可以问课题组跑过 VASP 的同学）');
  return { profile: p, notes, host: sec.HOST?.[0] || '', user: sec.HOST?.[1] || '', found, which, raw: stdout };
}

// dir：xTB / CREST 的安装目录（站点的“登录后进入的目录”，没填时为主目录）
export async function detectCluster(serverId, profile, dir = '~') {
  const r = await api.ssh.exec(serverId, detectScript(profile, String(dir || '').trim() || '~'), { timeout: 120000 });
  return parseDetect(r.stdout, profile);
}
// 在超算上查找 POTCAR 库（设置页“查找…”和提交时找不到 POTCAR 时共用），返回按可信度排好的 [{ path, source, label }]
export async function findPotcarLibs(serverId) {
  const r = await api.ssh.exec(serverId, potcarFindScript(), { timeout: 60000 });
  return rankPotcarLibs(r.stdout);
}
export async function quickInfo(serverId) {
  const r = await api.ssh.exec(serverId, 'echo "$(whoami)@$(hostname)"; uname -sr; df -h ~ 2>/dev/null | tail -1 | awk \'{print "主目录剩余空间 " $4}\'', { timeout: 30000 });
  return r.stdout.trim();
}
