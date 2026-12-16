// 运行中巡检：在超算上执行一条只读命令（grep / awk / tail，不修改任何文件、不读取 POTCAR），
// 把作业的输出汇总成“现在到哪一步 + 有什么需要注意”。巡检只报告，不会自动取消或重新提交作业。
import { diagnoseGaussianLog } from './gaussian.js';
import { diagnoseVasp } from './vasp.js';
import { readJobScript } from './scheduler.js';
import { diagnoseFailure } from './runcheck.js';

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const H2KCAL = 627.509474;

// ---------- 时间 ----------
// 调度系统给出的已用时间：Slurm "1-02:03:04" / "02:03:04" / "3:04"；PBS "02:03:04"；LSF "4521 s"
export function elapsedSeconds(v) {
  if (v == null) return null;
  const s = String(v).trim(); if (!s) return null;
  let m;
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*s(?:econd)?/i))) return +m[1];
  if ((m = s.match(/^(?:(\d+)-)?(\d+):(\d{1,2})(?::(\d{1,2}))?$/))) {
    const d = +(m[1] || 0);
    return m[4] != null ? d * 86400 + +m[2] * 3600 + +m[3] * 60 + +m[4] : d * 86400 + +m[2] * 60 + +m[3];
  }
  if (/^\d+$/.test(s)) return +s;
  return null;
}
// 作业脚本里的时长上限：Slurm "-t 2-00:00:00" / "72:00:00" / "90"（分钟）；PBS "walltime=72:00:00"；LSF "-W 72:00"（时:分）或 "-W 90"（分钟）
export function walltimeSeconds(v, scheduler = '') {
  if (v == null) return null;
  const s = String(v).trim(); if (!s) return null;
  let m;
  if ((m = s.match(/^(\d+)-(\d+)(?::(\d+))?(?::(\d+))?$/))) return +m[1] * 86400 + +m[2] * 3600 + +(m[3] || 0) * 60 + +(m[4] || 0);
  if ((m = s.match(/^(\d+):(\d+):(\d+)$/))) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  if ((m = s.match(/^(\d+):(\d+)$/))) return scheduler === 'slurm' ? +m[1] * 60 + +m[2] : +m[1] * 3600 + +m[2] * 60;   // Slurm 的 MM:SS 与 LSF 的 HH:MM
  if (/^\d+$/.test(s)) return +s * 60;
  return null;
}
export function fmtDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分钟`;
  return `${sec} 秒`;
}

// ---------- 远程命令 ----------
export function patrolCommand(j) {
  const id = String(j.id || '').replace(/[^\w.-]/g, '');
  const log = j.mainLog || '';
  const script = j.script || 'job.sh';
  const L = [
    `cd ${q(j.remoteDir)} 2>/dev/null || { echo '@@NODIR'; exit 0; }`,
    `echo "@@NOW $(date +%s)"`,
    `for f in ${[log, 'OSZICAR', 'OUTCAR', 'vasp.out'].filter(Boolean).map(q).join(' ')}; do [ -f "$f" ] && printf '@@STAT %s %s\\n' "$(stat -c '%s %Y' "$f" 2>/dev/null)" "$f"; done`,
    `echo '@@JOB'; grep -hE '^#(SBATCH|BSUB|PBS)' ${q(script)} 2>/dev/null | head -n 40`,
    id ? `for f in $(ls -t *${id}*.out *${id}*.err 2>/dev/null | head -n 2); do echo "@@SCHED $f"; tail -n 12 "$f"; done` : '',
  ];
  if (j.software === 'gaussian') {
    L.push(`L=${q(log)}`, `if [ -f "$L" ]; then`,
      `echo '@@GROUTE'; grep -m1 -A2 '^ #' "$L"`,
      `echo '@@GLINES'; grep -E 'SCF Done:|Maximum Force|RMS +Force|Maximum Displacement|RMS +Displacement|Step number +[0-9]+ out of a maximum|Point Number: +[0-9]+ +Path Number|Optimization completed|Stationary point found|Normal termination|Error termination|Frequencies --|Number of steps exceeded|Convergence failure|Proceeding to internal job step|Excited State +[0-9]+:|Optimization stopped' "$L" | tail -n 800`,
      `echo "@@GCYC $(awk '/SCF Done/{c=0} /^ Cycle +[0-9]+ /{c++} END{print c+0}' "$L")"`,
      `echo "@@GENTER $(grep -E '^ \\(Enter ' "$L" | tail -n 1)"`,
      `echo '@@TAIL'; tail -n 25 "$L"`, 'fi');
  } else if (j.software === 'vasp') {
    L.push(
      `echo '@@INCAR'; grep -iE '^[[:space:]]*(NSW|IBRION|NELM|EDIFFG|EDIFF|ISIF|POTIM|TEBEG|TEEND|MDALGO|ISPIN|IMAGES|LCLIMB|NFREE)[[:space:]]*=' INCAR 2>/dev/null | head -n 30`,
      `if [ -f OSZICAR ]; then echo '@@OSZ'; awk '/^[A-Z][A-Z][A-Z ]?:/{n++; last=$0; next} /F=/{print $0 " |NE " n; n=0} END{print "@@OSZCUR " n+0; print "@@OSZLAST " last}' OSZICAR | tail -n 400; fi`,
      `if [ -f OUTCAR ]; then echo "@@NIONS $(grep -m1 -o 'NIONS = *[0-9]*' OUTCAR | grep -o '[0-9]*$')"; echo '@@FORCE'; tail -c 30000000 OUTCAR | awk '/TOTAL-FORCE/{b=1;n=0;d=0;next} b{ if ($0 ~ /^ *-+ *$/) { d++; if (d==2) { b=0; m=n; for(i=1;i<=n;i++) k[i]=c[i] } ; next } ; n++; c[n]=$4" "$5" "$6 } END{ for(i=1;i<=m;i++) print k[i] }' | head -n 5000; echo '@@LOOP'; tail -c 30000000 OUTCAR | grep 'LOOP+' | tail -n 5; echo "@@REACHED $(tail -c 30000000 OUTCAR | grep -c 'reached required accuracy')"; fi`,
      `if [ -f vasp.out ]; then echo '@@VERR'; grep -m 20 -E 'ZBRENT|EDDDAV|ZHEGV|hermitian|SGRCON|POSMAP|rotation matrix|BRIONS|very small|REFUSE|Killed|out of memory|oom-kill|EDWAV|CNORMN|BAD TERMINATION|TOO FEW BANDS|RSPHER|execvp|command not found|error while loading shared libraries|Unable to locate a modulefile|not enough slots|M_divide' vasp.out; echo '@@TAIL'; tail -n 25 vasp.out; fi`,
      `echo '@@POSCAR'; head -c 400000 POSCAR 2>/dev/null`);
  } else if (j.software === 'xtb') {
    L.push(`L=${q(log)}`, `if [ -f "$L" ]; then`,
      `echo '@@XLINES'; grep -aE 'CYCLE +[0-9]+|GEOMETRY OPTIMIZATION CONVERGED|FAILED TO CONVERGE|normal termination|abnormal termination|#ERROR|TOTAL ENERGY|MTD +[0-9]+ +completed|Starting Meta-Dynamics|Meta-Dynamics|CREGEN|multilevel|Multilevel|ENSEMBLE|Starting .*optimization|terminated normally|CREST terminated|Total run time' "$L" | tail -n 200`,
      `echo '@@TAIL'; tail -n 25 "$L"`, 'fi');
  } else if (log) {
    L.push(`if [ -f ${q(log)} ]; then echo '@@TAIL'; tail -n 25 ${q(log)}; fi`);
  }
  L.push('true');   // 退出码始终为 0（个别文件不存在不算失败）
  return L.filter(Boolean).join('\n');
}

// 按 @@ 标记切分输出
export function parsePatrolOutput(text) {
  const out = { now: null, nodir: false, stat: {}, sec: {}, val: {}, sched: [] };
  let cur = null;
  for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
    const m = line.match(/^@@([A-Z]+)(?: (.*))?$/);
    if (m) {
      const [, k, rest = ''] = m;
      if (k === 'NODIR') { out.nodir = true; cur = null; continue; }
      if (k === 'NOW') { out.now = +rest; cur = null; continue; }
      if (k === 'STAT') { const p = rest.trim().split(/\s+/); if (p.length >= 3) out.stat[p.slice(2).join(' ')] = { size: +p[0], mtime: +p[1] }; cur = null; continue; }
      if (k === 'SCHED') { out.sched.push({ file: rest.trim(), lines: [] }); cur = out.sched[out.sched.length - 1].lines; continue; }
      if (['GCYC', 'GENTER', 'NIONS', 'REACHED', 'OSZCUR', 'OSZLAST'].includes(k)) { out.val[k] = rest.trim(); cur = null; continue; }
      cur = out.sec[k] = []; continue;
    }
    if (cur) cur.push(line);
  }
  return out;
}

// ---------- Gaussian ----------
const G_LINKS = { l1: '启动', l101: '读入分子', l103: '优化：更新结构', l202: '坐标与对称性', l301: '基组', l302: '单电子积分', l303: '多极积分', l401: '初猜', l502: 'SCF 迭代', l503: 'SCF（直接最小化）', l508: 'SCF（二次收敛 QC）', l601: '布居分析', l701: '单电子积分导数', l702: '双电子积分导数', l703: '双电子积分导数', l716: '处理力与频率', l801: '积分变换', l804: '积分变换（MP2）', l906: 'MP2', l913: 'CCSD / QCISD', l914: '激发态（CIS / TD）', l1002: '频率：求解 CPHF', l1101: '电场积分导数', l1102: '偶极导数', l1110: '频率：二阶导数', l1112: '二阶导数', l9999: '结束并写出' };
const LONG_LINKS = new Set(['l1002', 'l1110', 'l1112', 'l913', 'l914', 'l906', 'l804', 'l703']);
function gaussianPart(o, R, ctx) {
  const lines = o.sec.GLINES || [];
  // 路由行到下一行虚线为止（长路由会折行；虚线之后是内部参数行，不属于路由）
  const gr = o.sec.GROUTE || []; const cut = gr.findIndex(l => /^\s*-{5,}/.test(l));
  const routeRaw = (cut >= 0 ? gr.slice(0, cut) : gr.slice(0, 1)).map(l => l.trim()).join('').trim();
  const route = routeRaw || ctx.route || '';
  const rl = route.toLowerCase();
  const isTS = /opt\s*=\s*\(?[^)\s]*\bts\b/.test(rl) || /\bqst[23]\b/.test(rl);
  const isScan = /modredundant/.test(rl) && lines.some(l => /on scan point/i.test(l));
  const isIRC = /\birc\b/.test(rl);
  const hasOpt = /\bopt\b|\bopt=/.test(rl), hasFreq = /\bfreq\b|\bfreq=/.test(rl), hasTD = /\btda?\b|\btda?=/.test(rl);
  // 子任务（Opt Freq 会自动分成两步；--Link1-- 也算）
  let start = 0, jobStep = 1;
  lines.forEach((l, i) => { const m = l.match(/Proceeding to internal job step number\s+(\d+)/); if (m) { start = i + 1; jobStep = +m[1]; } });
  const nSteps = Math.max(jobStep, hasOpt && hasFreq ? 2 : 1);
  const cur = lines.slice(start);
  const all = lines;
  const normal = all.filter(l => /Normal termination/.test(l)).length;
  const errTerm = all.some(l => /Error termination/.test(l));
  const scf = cur.map(l => l.match(/SCF Done:\s+E\((\S+)\)\s*=\s*(-?\d+\.\d+)/)).filter(Boolean).map(m => +m[2]);
  const conv = [];
  for (let i = 0; i + 3 < cur.length; i++) {
    if (!/Maximum Force/.test(cur[i])) continue;
    const rows = cur.slice(i, i + 4).map(l => l.trim().split(/\s+/));
    const vals = rows.map(r => ({ v: +r[r.length - 3], th: +r[r.length - 2], ok: r[r.length - 1] === 'YES' }));
    if (vals.every(x => Number.isFinite(x.v))) conv.push(vals);
  }
  const stepLines = cur.map(l => l.match(/Step number\s+(\d+)\s+out of a maximum of\s+(\d+)(?:\s+on scan point\s+(\d+)\s+out of\s+(\d+))?/)).filter(Boolean);
  const lastStep = stepLines[stepLines.length - 1];
  const freqs = cur.filter(l => /Frequencies --/.test(l)).flatMap(l => l.split('--')[1].trim().split(/\s+/).map(Number)).filter(Number.isFinite);
  const nImag = freqs.filter(f => f < 0).length;
  const excited = cur.filter(l => /Excited State\s+\d+:/.test(l)).length;
  const irc = cur.map(l => l.match(/Point Number:\s+(\d+)\s+Path Number:\s+(\d+)/)).filter(Boolean);
  const cyc = +(o.val.GCYC || 0);
  const link = (o.val.GENTER || '').match(/\b(l\d+)\.exe/i)?.[1]?.toLowerCase() || null;
  R.longStage = link && LONG_LINKS.has(link);
  const linkTxt = link ? `${link}${G_LINKS[link] ? '（' + G_LINKS[link] + '）' : ''}` : '';
  const finishedStep = cur.some(l => /Normal termination/.test(l));
  const inFreqStep = hasFreq && (jobStep >= 2 || !hasOpt);
  const pre = nSteps > 1 ? `第 ${Math.min(jobStep, nSteps)}/${nSteps} 个子任务 · ` : '';

  if (errTerm) {
    R.kind = 'error'; R.stage = '计算已出错终止';
    const d = diagnoseGaussianLog([...all, ...(o.sec.TAIL || [])].join('\n')).issues.filter(i => i.level === 'error');
    if (d.length) d.forEach((x, k) => R.alerts.push({ key: 'g-err-' + k + x.title, level: 'error', msg: x.title, fix: x.fix }));
    else R.alerts.push({ key: 'g-err', level: 'error', msg: 'Gaussian 报错终止（Error termination）', fix: '查看日志末尾的报错信息，或点“让 AI 详细分析”' });
  } else if (normal >= nSteps && finishedStep) {
    R.kind = 'finished'; R.stage = '计算已正常结束（等待调度系统更新作业状态）'; R.progress = 1;
  } else if (isScan && lastStep) {
    const [, n, mx, p, P] = lastStep.map(Number);
    R.kind = 'scan'; R.stage = `${pre}柔性扫描：第 ${p}/${P} 个扫描点，该点优化第 ${n} 步`;
    R.progress = (p - 1) / P; R.count = (p - 1) * 1000 + n; R.unit = '扫描点';
    if (n >= 0.8 * mx) R.alerts.push({ key: 'g-scan-steps', level: 'warn', msg: `扫描点 ${p} 已优化 ${n} 步（上限 ${mx}），可能难以收敛`, fix: '可在路由中加 Opt=(MaxCycles=…) 或减小扫描步长' });
  } else if (isIRC && irc.length) {
    const last = irc[irc.length - 1];
    R.kind = 'irc'; R.stage = `${pre}IRC：第 ${last[2]} 个方向，第 ${last[1]} 个点`; R.count = irc.length;
  } else if (hasOpt && !inFreqStep) {
    const n = lastStep ? +lastStep[1] : conv.length, mx = lastStep ? +lastStep[2] : null;
    const lc = conv[conv.length - 1];
    const ok = lc ? lc.filter(x => x.ok).length : 0;
    R.kind = 'opt';
    R.stage = `${pre}${isTS ? '过渡态优化' : '几何优化'}第 ${n || 1} 步${mx ? `（上限 ${mx}）` : ''}${lc ? ` · 收敛判据 ${ok}/4 已满足` : ''}`;
    R.count = n; R.unit = '优化步';
    if (lc) R.metrics.push(['最大受力', `${lc[0].v.toExponential(2)}（阈值 ${lc[0].th.toExponential(2)}）Hartree/Bohr`]);
    if (mx && n >= 0.8 * mx) R.alerts.push({ key: n >= mx - 1 ? 'g-maxstep-2' : 'g-maxstep', level: 'warn', msg: `优化已到第 ${n} 步，接近上限 ${mx} 步`, fix: '如果力在下降可让它跑完；若到上限仍未收敛，用最后结构续算：Geom=AllCheck Guess=Read Opt=(MaxCycles=200,CalcFC)' });
    // 振荡：最近 10 步能量升降交替、受力不再下降
    if (scf.length >= 10) {
      const e = scf.slice(-10), d = e.slice(1).map((v, i) => v - e[i]);
      const flips = d.slice(1).filter((v, i) => Math.sign(v) !== Math.sign(d[i]) && Math.abs(v) > 1e-7).length;
      const f = conv.slice(-10).map(c => c[0].v);
      const noBetter = f.length >= 8 && Math.min(...f.slice(-4)) >= 0.9 * Math.min(...f.slice(0, -4));
      if (flips >= 5 && noBetter) R.alerts.push({ key: 'g-osc', level: 'warn', msg: `最近 10 步能量来回振荡（${flips} 次升降交替），受力没有继续下降`, fix: '常见于平坦势能面或内坐标问题：可停止后用 Opt=(CalcFC) 或 Opt=GDIIS 续算；必要时检查结构' });
    }
    if (scf.length >= 4) {
      const d = scf.slice(-4).map((v, i, a) => (i ? v - a[i - 1] : 0)).slice(1);
      if (d.every(x => x > 1e-5)) R.alerts.push({ key: 'g-rise', level: 'info', msg: `最近 3 步能量连续上升（共 +${((scf[scf.length - 1] - scf[scf.length - 4]) * H2KCAL).toFixed(2)} kcal/mol）`, fix: '优化初期偶尔出现属正常；若持续上升，检查结构与电荷/多重度' });
    }
  } else if (inFreqStep) {
    R.kind = 'freq';
    if (freqs.length) {
      R.stage = `${pre}频率计算已输出（${freqs.length} 个振动模式，虚频 ${nImag} 个）`;
      if (isTS && nImag !== 1) R.alerts.push({ key: 'g-ts-imag', level: 'warn', msg: `过渡态应恰好有 1 个虚频，当前 ${nImag} 个`, fix: '沿虚频模式扰动结构后重新优化，或确认是否找到了正确的过渡态' });
      if (!isTS && nImag > 0) R.alerts.push({ key: 'g-imag', level: 'warn', msg: `出现 ${nImag} 个虚频（最小 ${Math.min(...freqs).toFixed(1)} cm⁻¹），结构不是极小点`, fix: '沿虚频方向扰动结构，用 Opt=(Tight,CalcFC) Int=UltraFine 重新优化' });
    } else R.stage = `${pre}频率计算中${linkTxt ? ' · ' + linkTxt : ''}`;
  } else if (hasTD) {
    R.kind = 'td'; R.stage = `${pre}激发态计算${excited ? `（已输出 ${excited} 个激发态）` : '中'}`;
  } else {
    R.kind = 'sp'; R.stage = `${pre}单点能计算：${scf.length ? 'SCF 已完成' : 'SCF 迭代中'}`;
  }
  if (linkTxt && !['finished', 'error', 'freq'].includes(R.kind)) R.metrics.push(['当前程序段', linkTxt]);
  if (scf.length) R.metrics.push(['最新能量', `${scf[scf.length - 1].toFixed(6)} Hartree${scf.length > 1 ? `（较上一步 ${((scf[scf.length - 1] - scf[scf.length - 2]) * H2KCAL).toFixed(3)} kcal/mol）` : ''}`]);
  if (scf.length > 1) R.series = { label: 'SCF 能量 / Hartree', y: scf.slice(-60) };
  if (cyc > 0 && R.kind !== 'finished' && R.kind !== 'error') {
    R.metrics.push(['当前 SCF 迭代', `${cyc} 次`]);
    if (cyc >= 100) R.alerts.push({ key: 'g-scf', level: 'warn', msg: `当前这一步 SCF 已迭代 ${cyc} 次仍未收敛`, fix: '等待它结束；若报 Convergence failure，可改用 SCF=XQC 或 SCF=(MaxCycle=512,VShift=500) 并检查电荷/多重度' });
  }
  R.energy = scf.length ? scf[scf.length - 1] : null;
  R.maxF = conv.length ? conv[conv.length - 1][0].v : null;
}

// ---------- VASP ----------
function selectiveMask(poscar) {
  const L = String(poscar || '').replace(/\r/g, '').split('\n');
  if (L.length < 8) return null;
  const nums = L[6].trim().split(/\s+/).map(Number);
  const counts = nums.every(Number.isFinite) ? nums : L[5].trim().split(/\s+/).map(Number);
  if (!counts.every(Number.isFinite)) return null;
  const off = nums.every(Number.isFinite) ? 7 : 6;
  if (!/^\s*s/i.test(L[off] || '')) return null;
  const n = counts.reduce((a, b) => a + b, 0);
  const mask = [];
  for (let i = 0; i < n; i++) {
    const p = (L[off + 2 + i] || '').trim().split(/\s+/);
    mask.push([3, 4, 5].map(k => !/^F/i.test(p[k] || 'T')));
  }
  return mask;
}
function vaspPart(o, R, ctx) {
  const tags = {};
  for (const l of o.sec.INCAR || []) { const m = l.split(/[#!]/)[0].match(/^\s*(\w+)\s*=\s*(\S+)/); if (m) tags[m[1].toUpperCase()] = m[2]; }
  const NSW = +(tags.NSW ?? 0), IBRION = tags.IBRION != null ? +tags.IBRION : (NSW > 0 ? 0 : -1), NELM = +(tags.NELM ?? 60);
  const EDIFFG = tags.EDIFFG != null ? parseFloat(String(tags.EDIFFG).replace(/d/i, 'e')) : null;
  const TEBEG = tags.TEBEG != null ? +tags.TEBEG : null;
  if (+(tags.IMAGES || 0) > 0) { R.kind = 'neb'; R.stage = `NEB 作业（${tags.IMAGES} 个镜像）：各镜像的进度请在 01、02… 子目录中查看`; return; }
  const ion = [], md = [];
  for (const l of o.sec.OSZ || []) {
    const ne = +(l.match(/\|NE\s+(\d+)/)?.[1] || 0);
    let m;
    if ((m = l.match(/^\s*(\d+)\s+T=\s*([\d.]+)\s+E=\s*(\S+)\s+F=\s*(\S+)\s+E0=\s*(\S+)/))) md.push({ n: +m[1], T: +m[2], E: +m[3], E0: +m[5], ne });
    else if ((m = l.match(/^\s*(\d+)\s+F=\s*(\S+)\s+E0=\s*(\S+)\s+d E\s*=\s*(\S+)(?:\s+mag=\s*(\S+))?/))) ion.push({ n: +m[1], F: +m[2], E0: +m[3], dE: +m[4], mag: m[5] != null ? +m[5] : null, ne });
  }
  const curE = +(o.val.OSZCUR || 0);
  const reached = +(o.val.REACHED || 0) > 0;
  // 受力（扣掉 Selective dynamics 固定的方向）
  const mask = selectiveMask((o.sec.POSCAR || []).join('\n'));
  let maxF = null, maxAt = null;
  const F = (o.sec.FORCE || []).map(l => l.trim().split(/\s+/).map(Number)).filter(p => p.length === 3 && p.every(Number.isFinite));
  if (F.length) {
    F.forEach((f, i) => { const mk = mask?.[i] || [true, true, true]; const v = Math.hypot(...f.map((x, k) => (mk[k] ? x : 0))); if (maxF == null || v > maxF) { maxF = v; maxAt = i; } });
  }
  const loop = (o.sec.LOOP || []).map(l => +(l.match(/real time\s+([\d.]+)/)?.[1] || NaN)).filter(Number.isFinite);
  const perStep = loop.length ? loop.reduce((a, b) => a + b, 0) / loop.length : null;
  if (perStep) R.metrics.push(['每个离子步耗时', fmtDuration(perStep)]);
  R.perStep = perStep;
  const errs = diagnoseVasp({ stdout: [...(o.sec.VERR || []), ...(o.sec.TAIL || [])].join('\n') }).issues.filter(i => i.level === 'error');
  errs.forEach(e => R.alerts.push({ key: 'v-err-' + e.title, level: /ZBRENT|CNORMN|对称/.test(e.title) ? 'warn' : 'error', msg: e.title, fix: e.fix }));
  const hit = [...ion, ...md].filter(s => s.ne >= NELM).map(s => s.n);
  if (hit.length) R.alerts.push({ key: 'v-nelm', level: 'warn', msg: `第 ${hit.slice(-6).join('、')}${hit.length > 6 ? ' 等' : ''} 个离子步的电子步达到 NELM=${NELM} 上限（电子未收敛）`, fix: '增大 NELM；改 ALGO=All 或调小 AMIX/BMIX；检查 MAGMOM 初值。未收敛的离子步给出的受力不可靠' });
  if (curE >= 0.8 * NELM && !reached) R.alerts.push({ key: 'v-nelm-cur', level: 'warn', msg: `当前离子步已迭代 ${curE} 个电子步（NELM=${NELM}）`, fix: '若频繁出现，考虑 ALGO=All、增大 NELM 或检查初始磁矩' });
  if (IBRION === 0 && NSW > 0) {
    const last = md[md.length - 1];
    R.kind = 'md'; R.count = last?.n || 0; R.unit = 'MD 步'; R.total = NSW;
    R.stage = last ? `分子动力学第 ${last.n}/${NSW} 步 · T = ${last.T.toFixed(0)} K${TEBEG ? `（设定 ${TEBEG} K）` : ''}` : `分子动力学：第 1 步电子自洽中（第 ${curE} 个电子步）`;
    R.progress = last ? last.n / NSW : 0;
    if (md.length > 1) R.series = { label: 'E0 / eV', y: md.slice(-120).map(x => x.E0) };
    if (last && TEBEG && md.length >= 50) {
      const avg = md.slice(-50).reduce((a, x) => a + x.T, 0) / Math.min(50, md.length);
      R.metrics.push(['最近 50 步平均温度', `${avg.toFixed(0)} K`]);
      if (Math.abs(avg - TEBEG) > 0.3 * TEBEG + 30) R.alerts.push({ key: 'v-md-T', level: 'warn', msg: `最近 50 步平均温度 ${avg.toFixed(0)} K，与设定 ${TEBEG} K 相差较大`, fix: '检查 SMASS/MDALGO 恒温器设置与 POTIM；体系可能还没平衡' });
    }
    R.energy = last?.E0 ?? null;
  } else if (NSW > 0 && [1, 2, 3].includes(IBRION)) {
    const last = ion[ion.length - 1];
    R.kind = reached ? 'finished' : 'relax'; R.count = ion.length; R.unit = '离子步'; R.total = NSW;
    const fTxt = maxF != null ? ` · 最大受力 ${maxF.toFixed(3)} eV/Å${EDIFFG != null && EDIFFG < 0 ? `（目标 ${Math.abs(EDIFFG)}）` : ''}` : '';
    R.stage = reached ? `结构优化已收敛（${ion.length} 个离子步），正在结束` : `结构优化第 ${ion.length + 1} 个离子步（NSW=${NSW}）${fTxt} · 本步第 ${curE} 个电子步`;
    if (maxF != null) R.metrics.push(['最大受力', `${maxF.toFixed(4)} eV/Å（原子 ${maxAt + 1}${mask ? '，已扣除固定方向' : ''}）`]);
    if (last) R.metrics.push(['最新能量 E0', `${last.E0.toFixed(6)} eV（ΔE ${last.dE.toExponential(2)}）`]);
    if (last?.mag != null) R.metrics.push(['总磁矩', `${last.mag.toFixed(3)} μB`]);
    if (ion.length > 1) R.series = { label: 'E0 / eV', y: ion.slice(-80).map(x => x.E0) };
    const curIon = ion.length + 1;
    if (!reached && curIon >= 0.85 * NSW) R.alerts.push({ key: curIon >= NSW ? 'v-nsw-2' : 'v-nsw', level: 'warn', msg: curIon >= NSW ? `已进行到最后一个离子步（NSW=${NSW}），还没有收敛` : `已进行到第 ${curIon} 个离子步，接近 NSW=${NSW}`, fix: '到达 NSW 仍未收敛时：把 CONTCAR 复制为 POSCAR 续算；若能量和受力一直在下降，可适当增大 NSW' });
    if (ion.length >= 10) {
      const e = ion.slice(-10).map(x => x.E0), d = e.slice(1).map((v, i) => v - e[i]);
      const flips = d.slice(1).filter((v, i) => Math.sign(v) !== Math.sign(d[i]) && Math.abs(v) > 1e-5).length;
      if (flips >= 5) R.alerts.push({ key: 'v-osc', level: 'warn', msg: `最近 10 个离子步能量来回振荡（${flips} 次升降交替）`, fix: '可减小 POTIM（如 0.2），或改用 IBRION=1；检查是否有原子在两个位置之间来回跳' });
    }
    if (maxF != null && maxF > 10 && ion.length > 2) R.alerts.push({ key: 'v-bigF', level: 'warn', msg: `原子 ${maxAt + 1} 受力 ${maxF.toFixed(1)} eV/Å，明显偏大`, fix: '检查该原子附近是否有原子过近或位置不合理' });
    R.energy = last?.E0 ?? null;
  } else if (NSW > 0 && IBRION >= 5 && IBRION <= 8) {
    R.kind = 'phonon'; R.count = ion.length; R.unit = '位移';
    R.stage = `有限位移（声子 / 频率）：已完成 ${ion.length} 个位移构型 · 当前第 ${curE} 个电子步`;
  } else {
    // 单点：OSZICAR 出现第 1 个离子步的 F= 行即表示自洽已完成
    R.kind = ion.length ? 'finished' : 'sp';
    R.stage = ion.length ? `单点自洽已完成（E0 = ${ion[0].E0.toFixed(6)} eV）` : `单点自洽：第 ${curE} 个电子步（NELM=${NELM}）`;
    if (ion.length) R.progress = 1;
    const last = (o.val.OSZLAST || '').trim().split(/\s+/);
    if (!ion.length && last.length > 3) R.metrics.push(['最近一次电子步', `dE = ${last[3]}`]);
  }
  R.maxF = maxF;
  ctx.nsw = NSW; ctx.ibrion = IBRION;
}

// ---------- xTB / CREST ----------
function xtbPart(o, R) {
  const L = o.sec.XLINES || [];
  const crest = L.some(l => /CREGEN|Meta-Dynamics|MTD|ENSEMBLE|CREST/i.test(l)) || /crest/i.test(R.log || '');
  if (L.some(l => /abnormal termination|#ERROR|FAILED TO CONVERGE/i.test(l))) {
    const m = L.find(l => /abnormal termination|#ERROR|FAILED TO CONVERGE/i.test(l));
    R.alerts.push({ key: 'x-err', level: 'error', msg: m.trim().slice(0, 140), fix: '查看日志末尾；常见原因是结构不合理、电荷/未成对电子（--chrg / --uhf）设置不对' });
  }
  if (crest) {
    const mtd = L.filter(l => /MTD\s+\d+\s+completed/i.test(l)).length;
    const lastMark = [...L].reverse().find(l => /Starting|CREGEN|multilevel|Multilevel|optimization|Meta-Dynamics|ENSEMBLE/i.test(l));
    R.kind = L.some(l => /terminated normally|CREST terminated|Total run time/i.test(l)) ? 'finished' : 'crest';
    R.stage = R.kind === 'finished' ? 'CREST 构象搜索已结束' : `CREST 构象搜索${mtd ? `：已完成 ${mtd} 段元动力学` : ''}${lastMark ? ' · ' + lastMark.trim().replace(/[-=*|]{3,}/g, '').trim().slice(0, 60) : ''}`;
    R.count = mtd; R.unit = '段 MTD';
  } else {
    const cyc = L.map(l => l.match(/CYCLE\s+(\d+)/)).filter(Boolean);
    const done = L.some(l => /GEOMETRY OPTIMIZATION CONVERGED|normal termination/i.test(l));
    R.kind = done ? 'finished' : cyc.length ? 'opt' : 'sp';
    R.stage = done ? 'xTB 计算已结束' : cyc.length ? `xTB 几何优化第 ${cyc[cyc.length - 1][1]} 步` : 'xTB 计算中';
    R.count = cyc.length ? +cyc[cyc.length - 1][1] : 0; R.unit = '优化步';
    const e = L.map(l => l.match(/TOTAL ENERGY\s+(-?\d+\.\d+)/i)).filter(Boolean);
    if (e.length) { R.energy = +e[e.length - 1][1]; R.metrics.push(['总能量', `${R.energy.toFixed(8)} Eh`]); }
  }
}

// ---------- 汇总 ----------
// prev：上一次的报告；hist：[{t, n}] 进度计数历史（用于估算速度）；intervalMin：巡检间隔
export function patrolReport(j, rawText, { now = Date.now(), hist = [], intervalMin = 10 } = {}) {
  const o = parsePatrolOutput(rawText);
  const R = { t: now, kind: 'unknown', stage: '', progress: null, metrics: [], alerts: [], count: null, unit: '', total: null, energy: null, maxF: null, series: null, log: j.mainLog, tail: (o.sec.TAIL || []).slice(-25) };
  if (o.nodir) { R.kind = 'nodir'; R.stage = '找不到远程目录'; R.alerts.push({ key: 'nodir', level: 'error', msg: `远程目录 ${j.remoteDir} 不存在或无权限访问`, fix: '目录可能被移动或删除；在远程面板中确认' }); return R; }
  const remoteNow = o.now ? o.now * 1000 : now;
  const st = o.stat[j.mainLog];
  const ctx = {};
  // 作业时长上限
  const js = readJobScript((o.sec.JOB || []).join('\n'));
  const wt = walltimeSeconds(js.walltime || j.walltime, js.scheduler !== 'none' ? js.scheduler : j.scheduler);
  const el = elapsedSeconds(j.elapsed);
  if (j.software === 'gaussian') gaussianPart(o, R, ctx);
  else if (j.software === 'vasp') vaspPart(o, R, ctx);
  else if (j.software === 'xtb') xtbPart(o, R);
  else { R.kind = 'running'; R.stage = st ? '运行中（此软件只显示日志末尾）' : '运行中'; }
  if (!st && !(j.software === 'vasp' && (o.stat.OSZICAR || o.stat.OUTCAR))) {
    R.kind = 'starting'; R.stage = `还没有生成主日志 ${j.mainLog || ''}（程序可能刚启动）`;
    if (el != null && el > 15 * 60) R.alerts.push({ key: 'nolog', level: 'warn', msg: `作业已运行 ${fmtDuration(el)}，但还没有生成 ${j.mainLog}`, fix: '检查作业脚本里的输入/输出文件名与 module load 是否正确；看调度系统输出文件' });
  }
  // 程序已经退出（作业脚本最后一行打印 QF_DONE 退出码）：直接判为出错，并从调度系统输出 / vasp.out 找原因
  const schedText = o.sched.map(x => x.lines.join('\n')).join('\n');
  const exitM = [...schedText.matchAll(/QF_DONE\s+(-?\d+)/g)].pop();
  const diag = diagnoseFailure([schedText, ...(o.sec.VERR || []), ...(o.sec.TAIL || [])].join('\n'));
  if (exitM && +exitM[1] !== 0) { R.kind = 'error'; R.stage = `程序已退出（退出码 ${exitM[1]}）${diag && diag.code !== 'exit' ? '：' + diag.title : ''}`; }
  if (diag && ['exe', 'module', 'lib', 'slots', 'potcar', 'ncore'].includes(diag.code))
    R.alerts.push({ key: 'diag-' + diag.code, level: 'error', msg: diag.title + (diag.count > 1 ? `（${diag.count} 个进程都报了同样的错）` : ''), fix: diag.fix });
  // 日志长时间不更新
  const mt = Math.max(...[j.mainLog, 'OSZICAR', 'OUTCAR', 'vasp.out'].map(f => o.stat[f]?.mtime || 0));
  if (mt && R.kind !== 'finished' && R.kind !== 'error') {
    const idle = (remoteNow / 1000) - mt;
    const lim = Math.max(30 * 60, 3 * intervalMin * 60, (R.perStep || 0) * 2.5);
    R.idle = idle;
    if (idle > lim) R.alerts.push({ key: 'stale', level: R.longStage ? 'info' : 'warn', msg: `输出文件已 ${fmtDuration(idle)} 没有更新${R.longStage ? '（当前程序段本身耗时较长，可能是正常的）' : ''}`, fix: R.longStage ? '频率、CPHF、激发态等步骤可能长时间不输出；若远超预期，可登录计算节点用 top 查看进程' : '可能卡住或在做耗时很长的一步：登录计算节点用 top 查看进程是否仍在占用 CPU' });
  }
  // 调度系统输出中的报错
  for (const s of o.sched) {
    const t = s.lines.join('\n');
    const hit = [[/oom-kill|Out Of Memory|exceeded memory|Killed/i, '内存不足被系统终止', '增加内存申请（--mem / -M）或减小计算规模；Gaussian 让 %mem 比申请的内存小约 20%'],
      [/command not found/i, '程序找不到（command not found）', '在“设置 → 集群配置”中检查 module load 与可执行文件名'],
      [/DUE TO TIME LIMIT|TERM_RUNLIMIT|walltime.*exceeded/i, '超过作业时长上限被终止', '增加时长（-t / -W / walltime），或从中间结果续算'],
      [/Segmentation fault|Bus error|SIGSEGV|forrtl: severe|MPI_ABORT|BAD TERMINATION/i, '程序异常退出（段错误 / MPI 终止）', '查看该输出文件的报错上下文；常见于内存不足、栈空间不足（ulimit -s unlimited）或输入错误']];
    for (const [re, msg, fix] of hit) if (re.test(t)) R.alerts.push({ key: 'sched-' + msg, level: 'error', msg: `${msg}（${s.file}）`, fix });
  }
  // 时长
  if (wt && el != null) {
    const left = wt - el, pct = el / wt;
    R.metrics.push(['已用时长', `${fmtDuration(el)} / ${fmtDuration(wt)}（${Math.round(pct * 100)}%）`]);
    if (R.kind !== 'finished') {
      if (pct >= 0.9) R.alerts.push({ key: 'walltime-90', level: 'warn', msg: `已用掉 ${Math.round(pct * 100)}% 的作业时长，只剩约 ${fmtDuration(left)}`, fix: '到时会被调度系统终止：Gaussian 有 .chk 可续算，VASP 可把 CONTCAR 复制为 POSCAR 续算' });
      else if (pct >= 0.75) R.alerts.push({ key: 'walltime-75', level: 'info', msg: `已用掉 ${Math.round(pct * 100)}% 的作业时长（剩余约 ${fmtDuration(left)}）`, fix: '' });
    }
    R.wallLeft = left;
  } else if (el != null) R.metrics.push(['已用时长', fmtDuration(el)]);
  // 速度与预计剩余时间（用历次巡检的进度计数估算）
  if (R.count != null) {
    const pts = [...hist.filter(x => x.kind === R.kind && x.n != null), { t: now, n: R.count }].slice(-12);
    if (pts.length >= 2 && pts[pts.length - 1].n > pts[0].n) {
      const rate = (pts[pts.length - 1].n - pts[0].n) / ((pts[pts.length - 1].t - pts[0].t) / 1000);   // 每秒多少步
      if (rate > 0 && R.kind !== 'scan') R.metrics.push(['速度', `约 ${fmtDuration(1 / rate)} / ${R.unit.replace(/^MD /, '')}`]);
      if (R.total && R.kind === 'md') {
        R.eta = (R.total - R.count) / rate;
        R.metrics.push(['预计剩余', fmtDuration(R.eta)]);
        if (R.wallLeft != null && R.eta > R.wallLeft * 1.05) R.alerts.push({ key: 'eta-wall', level: 'warn', msg: `按当前速度还需约 ${fmtDuration(R.eta)} 才能跑完 NSW=${R.total} 步，超过剩余时长 ${fmtDuration(R.wallLeft)}`, fix: '可以让它跑到时长上限后从 CONTCAR 续跑，或减少 NSW' });
      }
    }
  }
  const rank = { error: 0, warn: 1, info: 2 };
  R.alerts.sort((a, b) => rank[a.level] - rank[b.level]);
  return R;
}

// 交给 AI 的巡检摘要（不含任何 POTCAR 内容；巡检命令本身也不读取 POTCAR）
export function patrolPrompt(j, R) {
  const sys = '你是计算化学作业的巡检助手。用户的作业正在超算上运行，下面是自动巡检收集到的数据。请用中文严格按三行回复：\n进度：（现在算到哪一步，一句话）\n提醒：（需要注意的问题；没有就写“无”）\n建议：（用户可以考虑的操作；一切正常就写“继续等待”）\n要求：只依据给出的数据，不要编造数字；不要说已经替用户取消或重新提交作业——这些操作只能由用户决定；整体不超过 120 字。';
  const data = {
    作业: { 作业号: j.id, 名称: j.name, 软件: j.software, 状态: j.state, 已用时长: j.elapsed || '' },
    阶段: R.stage, 指标: Object.fromEntries(R.metrics), 提醒: R.alerts.map(a => `[${a.level}] ${a.msg}`),
  };
  const tail = (R.tail || []).join('\n').slice(-2500);
  return [{ role: 'system', content: sys }, { role: 'user', content: `巡检数据：${JSON.stringify(data, null, 1)}\n\n日志末尾：\n${tail}` }];
}
