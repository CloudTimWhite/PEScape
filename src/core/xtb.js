// xTB / CREST：命令生成、参数校验、输出解析、报错诊断
import { electronCount, writeXYZ, parseXYZ } from './structure.js';
import { Z } from './elements.js';
import { defaultMultiplicity, spinIssue } from './spin.js';
import { toAscii } from './ascii.js';
import { XTB_SOLVENTS } from './catalog.js';
// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');

export const XTB_MODES = {
  opt: { label: 'xTB 结构优化' },
  sp: { label: 'xTB 单点' },
  ohess: { label: 'xTB 优化 + 频率' },
  hess: { label: 'xTB 频率' },
  md: { label: 'xTB 分子动力学' },
  crest: { label: 'CREST 构象搜索' },
  crest_prot: { label: 'CREST 质子化位点搜索' },
  crest_taut: { label: 'CREST 互变异构体搜索' },
  crest_qcg: { label: 'CREST QCG 显式溶剂团簇' },
};
// QCG 常用溶剂：名称 → ALPB 溶剂名（溶剂分子结构由界面按名称生成，水直接内置）
export const QCG_SOLVENTS = { 水: 'water', 甲醇: 'methanol', 乙醇: '', 乙腈: 'acetonitrile', DMSO: 'dmso', 丙酮: 'acetone', 氨: '', 二氯甲烷: 'ch2cl2', 氯仿: 'chcl3', 苯: 'benzene', 甲苯: 'toluene', THF: 'thf', DMF: 'dmf' };
export const WATER_XYZ = '3\nwater\nO   0.000000   0.000000   0.117300\nH   0.000000   0.757200  -0.469200\nH   0.000000  -0.757200  -0.469200\n';
export const OPT_LEVELS = ['crude', 'sloppy', 'loose', 'lax', 'normal', 'tight', 'vtight', 'extreme'];
// xtb 的 ALPB / GBSA 溶剂关键词（带中文名的完整表在 catalog.js；湿正辛醇是 woctanol）
export const ALPB_SOLVENTS = XTB_SOLVENTS.map(x => x[0]);

export const defaultUhf = (structure, charge = 0) => defaultMultiplicity(structure, charge) - 1;

export function buildXtbJob(structure, opts = {}) {
  const o = { mode: 'opt', gfn: 2, charge: 0, uhf: null, solvent: '', solventModel: 'alpb', optLevel: 'normal', nproc: 8,
    ewin: 6, mdTemp: 298.15, mdTime: 50, mdStep: 2, input: 'mol.xyz', extra: '', ...opts };
  const uhf = o.uhf ?? defaultUhf(structure, o.charge);
  const files = { [o.input]: writeXYZ(structure, toAscii(structure.title, 'PEScape')) };
  const solv = o.solvent ? ` --${o.solventModel} ${o.solvent}` : '';
  const common = ` --chrg ${o.charge} --uhf ${uhf}${solv}`;
  let cmd, outputs, env = `export OMP_NUM_THREADS=${o.nproc},1\nexport OMP_STACKSIZE=4G\nexport MKL_NUM_THREADS=${o.nproc}\nulimit -s unlimited 2>/dev/null || true`;
  const gfnFlag = o.gfn === 'ff' ? '--gfnff' : `--gfn ${o.gfn}`;
  switch (o.mode) {
    case 'sp': cmd = `xtb ${o.input} ${gfnFlag}${common} -P ${o.nproc} --json`; outputs = ['xtb.out', 'xtbout.json', 'charges', 'wbo']; break;
    case 'opt': cmd = `xtb ${o.input} ${gfnFlag} --opt ${o.optLevel}${common} -P ${o.nproc} --json`; outputs = ['xtb.out', 'xtbopt.xyz', 'xtbopt.log', 'xtbout.json']; break;
    case 'ohess': cmd = `xtb ${o.input} ${gfnFlag} --ohess ${o.optLevel}${common} -P ${o.nproc} --json`; outputs = ['xtb.out', 'xtbopt.xyz', 'hessian', 'g98.out', 'vibspectrum']; break;
    case 'hess': cmd = `xtb ${o.input} ${gfnFlag} --hess${common} -P ${o.nproc}`; outputs = ['xtb.out', 'hessian', 'g98.out', 'vibspectrum']; break;
    case 'md': {
      files['md.inp'] = `$md\n   temp=${o.mdTemp}\n   time=${o.mdTime}\n   dump=50.0\n   step=${o.mdStep}\n   shake=1\n   hmass=4\n$end\n`;
      cmd = `xtb ${o.input} ${gfnFlag} --md --input md.inp${common} -P ${o.nproc}`; outputs = ['xtb.out', 'xtb.trj', 'xtbmdok']; break;
    }
    case 'crest': {
      const g = o.gfn === 'ff' ? '--gfnff' : o.gfn === 1 ? '--gfn1' : '--gfn2';
      cmd = `crest ${o.input} ${g} --chrg ${o.charge} --uhf ${uhf}${o.solvent ? ` --alpb ${o.solvent}` : ''} --ewin ${o.ewin} --T ${o.nproc}`;
      outputs = ['crest.out', 'crest_conformers.xyz', 'crest_best.xyz', 'crest.energies']; break;
    }
    // QCG：在溶质周围逐个“长”出显式溶剂分子（grow/cluster.xyz），可选再做团簇系综采样（ensemble/）
    case 'crest_qcg': {
      const n = Math.max(1, Math.round(+o.nsolv || 10));
      files['solvent.xyz'] = o.qcgSolventXyz || WATER_XYZ;   // 默认水
      const g = o.gfn === 'ff' ? '--gfnff' : '--gfn2';
      cmd = `crest ${o.input} --qcg solvent.xyz --nsolv ${n} ${g} --chrg ${o.charge} --uhf ${uhf}${o.solvent ? ` --alpb ${o.solvent}` : ''}${o.qcgEnsemble ? ' --ensemble' : ''}${o.qcgNofix ? ' --nofix' : ''} --T ${o.nproc}`;
      outputs = ['crest.out', 'grow/cluster.xyz', 'grow/qcg_grow.xyz', 'grow/qcg_energy.dat', ...(o.qcgEnsemble ? ['ensemble/crest_best.xyz', 'ensemble/final_ensemble.xyz', 'ensemble/population.dat'] : [])]; break;
    }
    case 'crest_prot': cmd = `crest ${o.input} --protonate --chrg ${o.charge}${o.solvent ? ` --alpb ${o.solvent}` : ''} --T ${o.nproc}`; outputs = ['crest.out', 'protonated.xyz']; break;
    case 'crest_taut': cmd = `crest ${o.input} --tautomerize --chrg ${o.charge}${o.solvent ? ` --alpb ${o.solvent}` : ''} --T ${o.nproc}`; outputs = ['crest.out', 'tautomers.xyz']; break;
    default: throw new Error('未知 xTB 模式：' + o.mode);
  }
  if (o.extra) cmd += ' ' + o.extra.trim();
  const log = o.mode.startsWith('crest') ? 'crest.out' : 'xtb.out';
  cmd += ` > ${log} 2>&1`;
  return { files, command: cmd, env, outputs, log, uhf };
}

// ---------- 预优化（新建结构 / 新建计算前用 GFN2-xTB 快速优化）----------
// pairs：[{ i, j }]（0 起）需要保持的距离（过渡态初猜的反应位点、金属配位键）；返回 { files, args }，在临时目录运行
export const PREOPT_INPUT = 'qf_pre.xyz';
export function xtbPreoptJob(structure, { charge = 0, uhf = null, pairs = [], solvent = '', level = 'normal', nproc = 4, force = 0.5 } = {}) {
  if (structure.lattice) throw new Error('xTB 预优化只用于分子体系（周期性结构请用 VASP 弛豫）');
  if (!structure.atoms.length) throw new Error('结构为空');
  const u = uhf ?? defaultUhf(structure, charge);
  const files = { [PREOPT_INPUT]: writeXYZ(structure, 'PEScape xtb pre-optimization') };
  const args = [PREOPT_INPUT, '--opt', level, '--gfn', '2', '--chrg', String(charge), '--uhf', String(u), '-P', String(nproc)];
  if (solvent) args.push('--alpb', solvent);
  const uniq = [...new Map(pairs.filter(p => p.i !== p.j).map(p => [Math.min(p.i, p.j) + '-' + Math.max(p.i, p.j), { i: Math.min(p.i, p.j), j: Math.max(p.i, p.j) }])).values()];
  if (uniq.length) {
    files.xcontrol = `$constrain\n  force constant=${force}\n${uniq.map(p => `  distance: ${p.i + 1}, ${p.j + 1}, auto`).join('\n')}\n$end\n`;
    args.push('--input', 'xcontrol');
  }
  return { files, args, uhf: u, constrained: uniq.length };
}
// 预优化结果：新结构（保留电荷 / 多重度）、能量、是否收敛、原子平均位移
export function readPreoptResult(structure, outText, xyzText) {
  const p = parseXtbOutput(outText || '');
  if (!xyzText) throw new Error('xTB 没有生成 xtbopt.xyz：' + (p.errors[0] || (outText || '').trim().split('\n').slice(-3).join(' ') || '没有输出'));
  const s = parseXYZ(xyzText);
  if (s.atoms.length !== structure.atoms.length) throw new Error('xTB 输出的原子数与输入不一致');
  s.title = structure.title; s.charge = structure.charge; s.multiplicity = structure.multiplicity;
  const rmsd = Math.sqrt(s.atoms.reduce((t, a, k) => { const b = structure.atoms[k]; return t + (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2; }, 0) / s.atoms.length);
  return { structure: s, energy: p.energy, gap: p.gap, converged: p.converged !== false, nIter: p.nIter, rmsd, warnings: p.warnings.slice(0, 3) };
}

// uhf：实际写进命令的值；spinChosen：这个值是用户选的（不是自动取的）
export function validateXtbOptions(structure, o = {}) {
  const out = [];
  const charge = +(o.charge || 0), uhf = o.uhf == null ? null : +o.uhf;
  const si = spinIssue(structure, charge, { chosen: o.spinChosen ?? uhf != null });
  if (si) out.push(si);
  const ne = electronCount(structure, charge);
  if (uhf != null && (ne - uhf) % 2 !== 0) out.push({ level: 'error', msg: `电子数 ${ne} 与 --uhf ${uhf} 奇偶不一致（未成对电子数应与总电子数同奇偶）`, fix: `--uhf ${ne % 2}` });
  if (uhf != null && uhf > ne) out.push({ level: 'error', msg: '未成对电子数大于总电子数' });
  const heavy = [...new Set(structure.atoms.filter(a => Z(a.el) > 86).map(a => a.el))];
  if (heavy.length && o.gfn !== 'ff') out.push({ level: 'error', msg: `GFN-xTB 参数只覆盖到 Rn（Z≤86），不支持：${heavy.join(', ')}` });
  if (o.solvent && !ALPB_SOLVENTS.includes(String(o.solvent).toLowerCase())) out.push({ level: 'warning', msg: `溶剂 "${o.solvent}" 不在 ALPB 常用列表中，请确认 xtb 是否支持` });
  if (o.mode === 'crest_qcg') {
    const n = +o.nsolv || 0;
    if (n < 1 || n > 300) out.push({ level: 'error', msg: `溶剂分子数 ${o.nsolv} 不合理（1–300）` });
    if (n > 40 && o.gfn !== 'ff') out.push({ level: 'warning', msg: `${n} 个溶剂分子用 GFN2 生长会很慢`, fix: '大团簇用 GFN-FF（方法选“GFN-FF”），或减少溶剂数量' });
    if (o.gfn === 'ff' && structure.atoms.some(a => Z(a.el) > 20 && !['Ga', 'Ge', 'As', 'Se', 'Br', 'Kr'].includes(a.el) && Z(a.el) < 87 && (Z(a.el) <= 30 || Z(a.el) >= 39))) out.push({ level: 'warning', msg: 'GFN-FF 对金属离子的描述较粗糙', fix: '含金属时 QCG 用 GFN2-xTB' });
  }
  if (o.mode === 'crest' && structure.atoms.length > 200) out.push({ level: 'warning', msg: '原子数 > 200，CREST 构象搜索会非常耗时，考虑 --gfnff 预筛或 --quick' });
  if (o.mode === 'md' && (+o.mdStep > 4)) out.push({ level: 'warning', msg: 'MD 步长 > 4 fs 可能不稳定（即使开启 SHAKE）' });
  return out;
}

export function parseXtbOutput(text) {
  text = toLF(text);
  const r = { energy: null, gap: null, converged: null, nIter: null, freqs: [], gibbs: null, warnings: [], errors: [], normal: false, version: null };
  const ver = text.match(/xtb version\s+(\S+)/i); if (ver) r.version = ver[1];
  const e = [...text.matchAll(/TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh/g)]; if (e.length) r.energy = +e[e.length - 1][1];
  const g = [...text.matchAll(/HOMO-LUMO GAP\s+(-?\d+\.\d+)\s+eV/g)]; if (g.length) r.gap = +g[g.length - 1][1];
  const c = text.match(/GEOMETRY OPTIMIZATION CONVERGED AFTER\s+(\d+)\s+ITERATIONS/); if (c) { r.converged = true; r.nIter = +c[1]; }
  if (/FAILED TO CONVERGE GEOMETRY OPTIMIZATION/.test(text)) r.converged = false;
  const fb = text.match(/projected vibrational frequencies[\s\S]*?\n([\s\S]*?)\n\s*reduced masses/);
  if (fb) for (const m of fb[1].matchAll(/eigval\s*:\s*(.*)/g)) r.freqs.push(...m[1].trim().split(/\s+/).map(Number));
  const gg = text.match(/TOTAL FREE ENERGY\s+(-?\d+\.\d+)\s+Eh/); if (gg) r.gibbs = +gg[1];
  for (const m of text.matchAll(/\[ERROR\]\s*(.*)/g)) r.errors.push(m[1].trim());
  for (const m of text.matchAll(/#?\s*WARNING!?\s*(.*)/gi)) if (m[1].trim()) r.warnings.push(m[1].trim());
  r.normal = /normal termination of xtb/i.test(text) || /finished run on/i.test(text);
  r.nImag = r.freqs.filter(v => v < -1e-3).length;
  return r;
}
const fmtDur = (t) => (t >= 3600 ? `${Math.floor(t / 3600)} h ${Math.round((t % 3600) / 60)} min` : t >= 60 ? `${Math.floor(t / 60)} min ${Math.round(t % 60)} s` : `${t.toFixed(1)} s`);
export function parseCrestOutput(text, energiesText = '', conformersText = '') {
  text = toLF(text);
  const r = { normal: /CREST terminated normally/i.test(text), nConformers: null, energies: [], errors: [], best: null, table: [], groups: [] };
  const n = text.match(/number of unique conformers for further calc\s*:?\s*(\d+)/i) || text.match(/number of unique conformers.*?:\s*(\d+)/i) || text.match(/(\d+)\s+unique conformers/i);
  if (n) r.nConformers = +n[1];
  const g = (re) => { const m = text.match(re); return m ? +m[1] : null; };
  r.version = (text.match(/Version\s+([\d.]+)/i) || [])[1] || null;
  r.command = (text.match(/\$\s*(crest\s[^\n]+)/i) || [])[1]?.trim() || null;
  r.temperature = g(/T \/K\s*:\s*([\d.]+)/);
  r.eLowest = g(/E lowest\s*:\s*(-?[\d.]+)/);
  r.avgE = g(/ensemble average energy \(kcal\)\s*:\s*(-?[\d.]+)/);
  r.entropy = g(/ensemble entropy \(J\/mol K, cal\/mol K\)\s*:\s*(-?[\d.]+)/);
  r.freeEnergy = g(/ensemble free energy \(kcal\/mol\)\s*:\s*(-?[\d.]+)/);
  r.popLowest = g(/population of lowest in %\s*:\s*([\d.]+)/);
  r.ewin = g(/energy window \(EWIN\)\s*:\s*([\d.]+)/);
  r.mtd = (text.match(/Σ\(t\(MTD\)\) \/ ps\s*:\s*([\d.]+)\s*\((\d+) MTDs\)/) || []).slice(1).map(Number);
  r.points = g(/number of points on xyz files\s*:\s*(\d+)/);
  r.doubles = g(/number of doubles removed by rot\/RMSD\s*:\s*(\d+)/);
  const rt = text.match(/CREST runtime \(total\)\s*(\d+)\s*d,\s*(\d+)\s*h,\s*(\d+)\s*min,\s*([\d.]+)\s*sec/);
  if (rt) r.runtimeSec = +rt[1] * 86400 + +rt[2] * 3600 + +rt[3] * 60 + +rt[4];
  // CREGEN 表：Erel/kcal Etot weight/tot conformer set degen origin（取最后一张表）
  const blocks = text.split(/Erel\/kcal\s+Etot\s+weight\/tot/); 
  if (blocks.length > 1) {
    const last = blocks[blocks.length - 1].split('\n').slice(1);
    for (const l of last) {
      const m = l.match(/^\s*(\d+)\s+(-?[\d.]+)\s+(-?\d+\.\d+)\s+([\d.]+)(?:\s+([\d.]+)\s+(\d+)\s+(\d+))?\s+(\S+)\s*$/);
      if (!m) { if (r.table.length && !l.trim()) break; if (r.table.length && /^T \/K/.test(l.trim())) break; continue; }
      const row = { idx: +m[1], rel: +m[2], etot: +m[3], weight: +m[4], origin: m[8] };
      if (m[5] != null) { row.pop = +m[5]; row.conf = +m[6]; row.degen = +m[7]; r.groups.push({ conf: row.conf, rel: row.rel, pop: row.pop, degen: row.degen }); }
      r.table.push(row);
    }
  }
  // crest.energies：每行“序号 绝对能量(Eh) 相对能量(kcal/mol)”，旧版本只有两列
  if (energiesText) r.energies = energiesText.trim().split(/\r?\n/).map(l => l.trim().split(/\s+/).map(Number)).filter(p => p.length >= 2 && p.every(Number.isFinite))
    .map(p => (p.length >= 3 ? { idx: p[0], abs: p[1], rel: p[2] } : { idx: p[0], rel: p[1] }));
  if (!r.energies.length && r.groups.length) r.energies = r.groups.map(x => ({ idx: x.conf, rel: x.rel }));
  // QCG（显式溶剂团簇）
  const gr = text.match(/Growth finished after\s+(\d+)\s+solvents? added/i);
  if (gr || /--qcg\b|Quantum Cluster Growth|\bQCG\b/i.test(text.slice(0, 20000))) {
    r.qcg = { nsolv: gr ? +gr[1] : null, grown: !!gr, ensemble: /Ensemble generation finished/i.test(text) };
    const ct = text.match(/Conformers taken:\s*(\d+)/i); if (ct) r.qcg.taken = +ct[1];
    const gq = text.match(/G \/Eh\s*:\s*(-?[\d.]+)/); if (gq) r.qcg.G = +gq[1];
  }
  if (conformersText) { try { const fr = parseXYZ(conformersText, { allFrames: true }); r.conformers = fr; r.nConformers = r.nConformers ?? fr.length; r.best = fr[0]; } catch { /* 忽略 */ } }
  for (const m of text.matchAll(/^[^\n]*(\berror\b|abnormal termination|\bfailed\b)[^\n]*/gim)) if (!/error.*threshold|no error/i.test(m[0])) r.errors.push(m[0].trim());
  return r;
}
const XTB_ERRORS = [
  { re: /SCC did not converge|Self consistent charge iterator did not converge/i, title: 'SCC 不收敛', fix: '检查电荷/--uhf；加 --etemp 1000 提高电子温度；先用 --gfnff 预优化' },
  { re: /FAILED TO CONVERGE GEOMETRY OPTIMIZATION/i, title: '优化未收敛', fix: '用 xtbopt.xyz 续算；--opt loose 先粗优化；增加 --cycles' },
  { re: /Number of electrons and spin multiplicity do not match|Odd number of electrons/i, title: '电子数与 --uhf 不匹配', fix: '偶数电子用 --uhf 0/2…，奇数电子用 --uhf 1/3…' },
  { re: /Segmentation fault|stack overflow|SIGSEGV/i, title: '段错误（多为栈空间不足）', fix: '作业脚本中加 ulimit -s unlimited 和 export OMP_STACKSIZE=4G' },
  { re: /input geometry.*not found|cannot open|No such file/i, title: '找不到输入文件', fix: '检查文件名与工作目录' },
  { re: /no restart possible|crest.*error.*metadynamics/i, title: 'CREST 元动力学失败', fix: '降低 --T 并行数，或先 xtb 优化起始结构' },
  { re: /imaginary frequency|significant imaginary/i, title: '存在虚频', fix: '沿虚频方向扰动结构后用 --ohess tight 重新优化', level: 'warning' },
];
export function diagnoseXtb(text) {
  text = toLF(text);
  const out = [];
  for (const e of XTB_ERRORS) if (e.re.test(text)) out.push({ level: e.level || 'error', title: e.title, fix: e.fix });
  const p = parseXtbOutput(text);
  if (p.nImag > 0 && !out.some(o => o.title === '存在虚频')) out.push({ level: 'warning', title: `存在 ${p.nImag} 个虚频`, fix: '沿虚频扰动后 --ohess tight 重新优化' });
  if (p.normal && !out.some(o => o.level === 'error')) out.push({ level: 'ok', title: '正常结束', fix: '' });
  return { parsed: p, issues: out };
}
export function summarizeXtb(text, extra = {}) {
  if (extra.crest || /C R E S T|CREST version/i.test(text.slice(0, 3000))) {
    const c = parseCrestOutput(text, extra.energies || '', extra.conformers || '');
    const L = [`CREST${c.version ? ' ' + c.version : ''}：${c.normal ? '正常结束' : '未正常结束（可能仍在运行或被中断）'}${c.runtimeSec != null ? `，用时 ${fmtDur(c.runtimeSec)}` : ''}`];
    if (c.command) L.push(`命令：${c.command}`);
    if (c.qcg) L.push(`QCG 显式溶剂团簇：${c.qcg.grown ? `已加入 ${c.qcg.nsolv} 个溶剂分子（grow/cluster.xyz）` : '生长尚未完成'}${c.qcg.ensemble ? `；团簇系综采样完成${c.qcg.taken ? `，取 ${c.qcg.taken} 个团簇` : ''}${c.qcg.G != null ? `，Boltzmann 平均 G = ${c.qcg.G} Eh` : ''}（ensemble/crest_best.xyz）` : ''}`);
    if (c.mtd?.length) L.push(`元动力学：${c.mtd[1]} 段，共 ${c.mtd[0]} ps`);
    if (c.points != null) L.push(`优化后的结构 ${c.points} 个${c.doubles != null ? `，去除重复 ${c.doubles} 个` : ''}${c.ewin != null ? `，能量窗口 ${c.ewin} kcal/mol` : ''}`);
    if (c.nConformers != null) L.push(`唯一构象数：${c.nConformers}`);
    if (c.eLowest != null) L.push(`最低能量：${c.eLowest} Eh${c.temperature ? `（T = ${c.temperature} K）` : ''}`);
    if (c.popLowest != null) L.push(`最低构象的 Boltzmann 占比：${c.popLowest}%`);
    if (c.freeEnergy != null) L.push(`构象熵贡献 G_conf：${c.freeEnergy} kcal/mol；平均能量 ${c.avgE} kcal/mol；熵 ${c.entropy} J/(mol·K)`);
    if (c.groups.length) L.push('构象（相对能量 kcal/mol · 占比 · 简并）：' + c.groups.slice(0, 8).map(x => `#${x.conf} ${x.rel.toFixed(2)} · ${(x.pop * 100).toFixed(1)}% · ×${x.degen}`).join('；'));
    else if (c.energies.length) L.push(`能量窗口内前 5 个相对能量（kcal/mol）：${c.energies.slice(0, 5).map(e => e.rel.toFixed(2)).join(', ')}`);
    const issues = [];
    if (c.normal) issues.push({ level: 'ok', title: '正常结束', fix: '' });
    for (const e of c.errors.slice(0, 3)) issues.push({ level: 'error', title: e, fix: '检查电荷 / --uhf、起始结构是否合理；元动力学失败可减少 -T 或先用 xtb 优化起始结构' });
    if (c.popLowest != null && c.popLowest < 50 && c.groups.length > 1) issues.push({ level: 'info', title: `最低构象只占 ${c.popLowest}%，构象分布较分散`, fix: '后续 DFT 建议对占比较高的前几个构象都做优化，按 Boltzmann 权重处理' });
    if (c.nConformers === 1) issues.push({ level: 'info', title: '只找到 1 个唯一构象', fix: '分子较刚性，或可适当增大 --ewin' });
    if (!c.normal && !c.errors.length) issues.push({ level: 'warning', title: '没有找到 “CREST terminated normally”', fix: '作业可能仍在运行、超时或被取消；看看调度器输出' });
    if (c.normal && c.qcg) issues.push({ level: 'info', title: '下一步', fix: '打开团簇结构（grow/cluster.xyz，或系综里能量最低的 ensemble/crest_best.xyz），保留第一溶剂层，外层改用隐式溶剂（SMD / ALPB）做 DFT 优化' });
    else if (c.normal) issues.push({ level: 'info', title: '下一步', fix: '打开 crest_best.xyz（最低构象）或在“浏览构象”里挑选，用 DFT（如 B3LYP-D3/def2-SVP）重新优化 + 频率' });
    return { text: L.join('\n'), parsed: c, issues };
  }
  const d = diagnoseXtb(text);
  const p = d.parsed;
  const L = [];
  if (p.energy != null) L.push(`总能量：${p.energy.toFixed(8)} Eh`);
  if (p.gap != null) L.push(`HOMO-LUMO 能隙：${p.gap.toFixed(3)} eV`);
  if (p.converged != null) L.push(`优化：${p.converged ? `收敛（${p.nIter} 步）` : '未收敛'}`);
  if (p.freqs.length) L.push(`频率：${p.freqs.length} 个，虚频 ${p.nImag} 个`);
  if (p.gibbs != null) L.push(`总自由能：${p.gibbs.toFixed(8)} Eh`);
  for (const i of d.issues) L.push(`${i.level === 'ok' ? '✓' : i.level === 'error' ? '✕' : '⚠'} ${i.title}${i.fix ? '：' + i.fix : ''}`);
  return { text: L.join('\n'), parsed: p, issues: d.issues };
}
