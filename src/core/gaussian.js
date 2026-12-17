// Gaussian 16：输入生成、输入校验、日志解析、报错诊断
import { formula } from './structure.js';
import { defaultMultiplicity } from './spin.js';
import { toAscii } from './ascii.js';
import { normalizeRoute } from './gjf.js';
import { GAUSSIAN_METHODS, GAUSSIAN_BASIS, GAUSSIAN_SOLVENTS, methodInfo, methodBasisToken, dispersionFor } from './catalog.js';
// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');
// 输入检查在规则库里（src/core/rules/gaussian.js）；路由行 / 布局工具在 gjf.js。这里重新导出，保持原有的导入路径可用
export { validateGaussianInput } from './rules/gaussian.js';
export { gjfLayout, normalizeRoute, splitRoute, parseRoute } from './gjf.js';
export { defaultMultiplicity } from './spin.js';

export const JOB_TYPES = {
  opt: { label: '结构优化', en: 'opt', route: 'Opt' },
  freq: { label: '频率', en: 'freq', route: 'Freq' },
  optfreq: { label: '优化 + 频率', en: 'opt+freq', route: 'Opt Freq' },
  ts: { label: '过渡态搜索 + 频率', en: 'TS opt+freq', route: 'Opt=(TS,CalcFC,NoEigenTest) Freq' },
  irc: { label: 'IRC', en: 'IRC', route: 'IRC=(CalcFC,MaxPoints=30,StepSize=10)' },
  sp: { label: '单点能', en: 'single point', route: 'SP' },
  td: { label: '激发态（TD-DFT）', en: 'TD-DFT', route: 'TD=(NStates=10)' },
  opttd: { label: '激发态结构优化', en: 'TD opt', route: 'Opt TD=(NStates=10,Root=1)' },
  scan: { label: '柔性扫描', en: 'relaxed scan', route: 'Opt=ModRedundant' },
  nmr: { label: 'NMR', en: 'NMR', route: 'NMR=GIAO' },
};
// 完整选项（分组、说明）在 catalog.js；这里给出扁平的值列表，供 AI 工具说明等处使用
const values = (groups) => groups.flatMap(g => g.items.map(x => x.v));
export const METHODS = values(GAUSSIAN_METHODS);
export const BASIS_SETS = values(GAUSSIAN_BASIS);
export const SOLVENTS = values(GAUSSIAN_SOLVENTS);
export const COMMON_METHODS = ['B3LYP', 'PBE1PBE', 'M062X', 'wB97XD', 'CAM-B3LYP', 'TPSSh', 'BP86', 'PBEPBE', 'B2PLYP', 'HF', 'MP2', 'PM6', 'CBS-QB3'];

// 生成 Gaussian 输入文件
export function buildGaussianInput(structure, opts = {}) {
  const o = {
    method: 'B3LYP', basis: 'def2SVP', job: 'optfreq', charge: 0, multiplicity: null, solvent: '', solventModel: 'SMD',
    dispersion: 'GD3BJ', nproc: 16, mem: '16GB', chk: 'job.chk', title: '', extraRoute: '', extraSections: '',
    aiGenerated: false, source: '', ...opts,
  };
  if (!structure || !structure.atoms?.length) throw new Error('结构为空，无法生成 Gaussian 输入');
  const mult = o.multiplicity || defaultMultiplicity(structure, o.charge);
  const jt = JOB_TYPES[o.job] || { route: o.job };
  // 复合 / 半经验方法不写基组；经验色散只加给 Gaussian 有内置参数的方法
  const mi = methodInfo(o.method);
  const route = ['#p', methodBasisToken(o.method, o.basis), mi.composite ? '' : jt.route];
  const disp = dispersionFor(o.method, o.dispersion);
  if (disp !== 'none') route.push(`EmpiricalDispersion=${disp}`);
  if (o.solvent) route.push(`SCRF=(${o.solventModel || 'SMD'},Solvent=${o.solvent})`);
  if (o.extraRoute) route.push(o.extraRoute.trim());
  // 附加关键词里再写一次 Opt / Freq / SCRF… 时合并成一个，不会出现 “Opt=(TS,…) … Opt=(TS,…)”
  const routeLine = normalizeRoute(route.filter(Boolean).join(' ')).route;
  const L = [];
  if (o.aiGenerated) L.push(`! [AI-generated] ${o.source ? 'source: ' + toAscii(o.source, 'AI assistant') + ' - ' : ''}please review before submitting`);
  L.push(`%nprocshared=${o.nproc}`);
  L.push(`%mem=${o.mem}`);
  if (o.chk) L.push(`%chk=${o.chk}`);
  L.push(routeLine, '', defaultTitle(structure, o, jt), '', `${o.charge} ${mult}`);
  for (const a of structure.atoms) L.push(` ${a.el.padEnd(3)}${a.x.toFixed(8).padStart(16)}${a.y.toFixed(8).padStart(16)}${a.z.toFixed(8).padStart(16)}`);
  L.push('');
  if (o.extraSections && o.extraSections.trim()) { L.push(o.extraSections.trim(), ''); }
  L.push('', '');
  return L.join('\n');
}

// 标题行只用 ASCII（超算上的 Gaussian 与很多脚本不处理中文）
export function defaultTitle(structure, o = {}, jt = JOB_TYPES[o.job] || {}) {
  const t = o.title ? toAscii(o.title) : '';
  return t || `${formula(structure)} ${jt.en || o.job || 'job'} ${o.method || ''}/${o.basis || ''}`.replace(/\s+\/$|\s\/\s*$/, '').trim();
}

// ---------- 日志解析 ----------
export function parseGaussianLog(text) {
  text = toLF(text);
  const r = { normal: 0, error: null, scf: [], method: '', basis: '', optSteps: [], converged: false, freqs: [], nImag: 0,
    thermo: {}, excited: [], ir: [], route: '', charge: null, multiplicity: null, finalEnergy: null, warnings: [] };
  const rt = text.match(/\n\s*#([\s\S]*?)\n\s*-{5,}/);
  if (rt) r.route = ('#' + rt[1]).replace(/\n\s*/g, '').trim();
  const cm = text.match(/Charge\s*=\s*(-?\d+)\s+Multiplicity\s*=\s*(\d+)/);
  if (cm) { r.charge = +cm[1]; r.multiplicity = +cm[2]; }
  for (const m of text.matchAll(/SCF Done:\s+E\((\S+)\)\s*=\s*(-?\d+\.\d+)/g)) { r.scf.push(+m[2]); r.method = m[1]; }
  const stdb = text.match(/Standard basis:\s*(\S+)/);
  if (stdb) r.basis = stdb[1];
  for (const m of text.matchAll(/Maximum Force\s+([\d.]+)\s+([\d.]+)\s+(YES|NO)\s*\n\s*RMS\s+Force\s+([\d.]+)\s+([\d.]+)\s+(YES|NO)\s*\n\s*Maximum Displacement\s+([\d.]+)\s+([\d.]+)\s+(YES|NO)\s*\n\s*RMS\s+Displacement\s+([\d.]+)\s+([\d.]+)\s+(YES|NO)/g)) {
    r.optSteps.push({ maxF: +m[1], rmsF: +m[4], maxD: +m[7], rmsD: +m[10], conv: [m[3], m[6], m[9], m[12]].map(x => x === 'YES') });
  }
  r.converged = /Optimization completed\.|Stationary point found\./.test(text);
  for (const m of text.matchAll(/Frequencies --\s+(.*)/g)) r.freqs.push(...m[1].trim().split(/\s+/).map(Number));
  r.nImag = r.freqs.filter(v => v < 0).length;
  r.ir = [];
  for (const m of text.matchAll(/IR Inten\s+--\s+(.*)/g)) r.ir.push(...m[1].trim().split(/\s+/).map(Number));
  const th = (re) => { const m = text.match(re); return m ? +m[1] : null; };
  r.thermo = {
    zpe: th(/Zero-point correction=\s*(-?\d+\.\d+)/), gcorr: th(/Thermal correction to Gibbs Free Energy=\s*(-?\d+\.\d+)/),
    h: th(/Sum of electronic and thermal Enthalpies=\s*(-?\d+\.\d+)/), g: th(/Sum of electronic and thermal Free Energies=\s*(-?\d+\.\d+)/),
    e0zpe: th(/Sum of electronic and zero-point Energies=\s*(-?\d+\.\d+)/),
  };
  for (const m of text.matchAll(/Excited State\s+(\d+):\s+(\S+)\s+(-?[\d.]+)\s+eV\s+(-?[\d.]+)\s+nm\s+f=([\d.]+)/g))
    r.excited.push({ n: +m[1], sym: m[2], eV: +m[3], nm: +m[4], f: +m[5] });
  r.normal = (text.match(/Normal termination of Gaussian/g) || []).length;
  const em = text.match(/Error termination via Lnk1e in \S*?l(\d+)\.exe/);
  if (em) r.error = { link: 'l' + em[1] };
  else if (/Error termination/.test(text)) r.error = { link: '?' };
  r.scfEnergy = r.scf.length ? r.scf[r.scf.length - 1] : null;
  r.total = methodEnergy(text);
  r.finalEnergy = r.total?.value ?? r.scfEnergy;
  r.running = !r.normal && !r.error;
  return r;
}

// SCF 之后还有一步的方法（微扰、耦合簇、双杂化、TD-DFT、复合方法）：日志里最后一次出现的、该方法真正的总能量
// 返回 { label, value } 或 null（普通 DFT / HF，总能量就是 SCF 能量）
const N = '(-?\\d*\\.\\d+(?:[DE][+-]?\\d+)?)';
const METHOD_ENERGY = [                                        // 越靠前优先级越高
  ['', new RegExp(`^\\s*(CBS-QB3|CBS-APNO|G4MP2|G4|G3MP2|G3|G2) ?(?:\\(0 K\\)|\\(0 K\\) *)?= *${N}(?=\\s)`, 'gmi')],
  ['CCSD(T)', new RegExp(`\\bCCSD\\(T\\)= *${N}`, 'g')],
  ['QCISD(T)', new RegExp(`\\bQCISD\\(T\\)= *${N}`, 'g')],
  ['CCSD / QCISD / CISD', new RegExp(`E\\(Corr\\)= *${N}`, 'gi')],
  ['', new RegExp(`E2\\([^)]+\\) *= *-?[\\d.DE+-]+ +E\\(([^)]+)\\) *= *${N}`, 'g')],
  ['MP4', new RegExp(`UMP4\\(SDTQ\\)= *${N}`, 'g')],
  ['MP3', new RegExp(`EUMP3= *${N}`, 'g')],
  ['MP2', new RegExp(`EUMP2 *= *${N}`, 'g')],
  ['激发态', new RegExp(`E\\(TD-HF/TD-(?:DFT|KS)\\) *= *${N}`, 'g')],
];
function methodEnergy(text) {
  for (const [label, re] of METHOD_ENERGY) {
    const m = [...text.matchAll(re)].pop(); if (!m) continue;
    const value = +m[m.length - 1].replace(/D/i, 'E');
    if (Number.isFinite(value)) return { label: label || m[1].trim(), value };
  }
  return null;
}

// ---------- 报错诊断知识库 ----------
const GAUSSIAN_ERRORS = [
  { re: /Number of steps exceeded|optimization stopped\.\s*-- Number of steps exceeded/i, link: 'l9999', title: '优化步数超过上限',
    fix: '用最后结构续算：%oldchk 指向原 .chk，路由加 Geom=AllCheck Guess=Read Opt=(MaxCycles=200,CalcFC)；若反复振荡，检查结构或改用 Opt=GDIIS/CalcAll' },
  { re: /Convergence failure -- run terminated/i, link: 'l502', title: 'SCF 不收敛',
    fix: '依次尝试：SCF=XQC；SCF=(MaxCycle=512,VShift=500)；Guess=Read 读取相近计算的波函数；检查电荷与多重度；过渡金属可先用小基组收敛再读入' },
  { re: /Linear angle in (Bend|Tors)|FormBX had a problem/i, link: 'l103', title: '内坐标出现线性角',
    fix: '改用 Opt=Cartesian，或用 Geom=Check Opt=(CalcFC) 从当前结构续算；必要时加虚原子避免 180° 角' },
  { re: /The combination of multiplicity\s+\d+\s+and\s+\d+\s+electrons is impossible/i, link: 'l301', title: '电荷/多重度与电子数矛盾',
    fix: '检查电荷与多重度：偶数电子用奇数多重度（1,3,...），奇数电子用偶数多重度（2,4,...）' },
  { re: /Atomic number out of range for .* basis set|Basis set .* not defined|There are no basis functions defined for atom/i, link: 'l301', title: '基组不支持某些元素',
    fix: '改用 def2 系列，或使用 GenECP 为重元素单独指定基组和赝势' },
  { re: /Small interatomic distances encountered|Problem with the distance matrix/i, link: 'l202', title: '原子距离过近',
    fix: '检查结构（重复原子、单位错误把 Bohr 当 Å）；在结构视窗中查看并修正' },
  { re: /QPErr --- A syntax error was detected|Unrecognized\s+(keyword|option)/i, link: 'l1', title: '路由行语法错误',
    fix: '检查关键词拼写与括号；用输入编辑器的校验功能定位' },
  { re: /galloc:\s*could not allocate memory|Out-of-memory error|not enough memory/i, link: 'mem', title: '内存不足',
    fix: '提高 %mem（不超过节点内存的 80%），同时在作业脚本中申请相应内存' },
  { re: /Erroneous write|No space left on device|write error in NtrExt1/i, link: 'disk', title: '临时目录磁盘写满',
    fix: '把 GAUSS_SCRDIR 设到容量大的本地盘或 scratch 目录；减小 MaxDisk' },
  { re: /Convergence failure in GSVD|Inaccurate quadrature in CalDSu/i, link: 'l1002', title: '积分精度/收敛问题',
    fix: '加 Int=UltraFine（G16 默认）或 SCF=Tight；检查结构' },
  { re: /Problem with the distance matrix|Z-matrix optimization but no variables/i, link: 'l101', title: '输入几何定义问题', fix: '检查坐标段与空行' },
  { re: /Illegal ITpye or MSymb/i, link: 'l301', title: '基组段/赝势段格式错误', fix: '检查 GenECP 段落的格式与 **** 分隔符' },
];
export function diagnoseGaussianLog(text) {
  text = toLF(text);
  const p = parseGaussianLog(text);
  const out = [];
  for (const e of GAUSSIAN_ERRORS) if (e.re.test(text)) out.push({ level: 'error', title: `${e.title}（${e.link}）`, fix: e.fix });
  if (p.error && !out.length) out.push({ level: 'error', title: `异常结束于 ${p.error.link}`, fix: '查看日志末尾 20 行定位原因；把报错信息发给 AI 助手分析' });
  if (p.normal && p.freqs.length) {
    const isTS = /opt\s*=\s*\(?[^)\s]*ts/i.test(p.route);
    if (isTS && p.nImag !== 1) out.push({ level: 'warning', title: `过渡态频率中有 ${p.nImag} 个虚频（应恰好 1 个）`, fix: '沿虚频模式扰动结构后重新优化，或检查是否收敛到错误的驻点' });
    if (!isTS && p.nImag > 0) out.push({ level: 'warning', title: `极小点出现 ${p.nImag} 个虚频（最小 ${Math.min(...p.freqs).toFixed(1)} cm⁻¹）`, fix: '沿虚频方向扰动结构，用 Opt=(Tight,CalcFC) Int=UltraFine 重新优化' });
  }
  if (p.multiplicity > 1) {
    const s2 = [...text.matchAll(/S\*\*2 before annihilation\s+([\d.]+)/g)].map(m => +m[1]);
    if (s2.length) {
      const exact = ((p.multiplicity - 1) / 2) * ((p.multiplicity - 1) / 2 + 1);
      const last = s2[s2.length - 1];
      if (last - exact > 0.1 * Math.max(exact, 0.75)) out.push({ level: 'warning', title: `自旋污染：<S²>=${last.toFixed(3)}（理想值 ${exact.toFixed(3)}）`, fix: '检查多重度；考虑 ROB3LYP 或更合适的泛函，结果解释需谨慎' });
    }
  }
  if (p.normal && !out.length) out.push({ level: 'ok', title: '正常结束', fix: '' });
  return { parsed: p, issues: out };
}

export function summarizeGaussianLog(text) {
  const { parsed: p, issues } = diagnoseGaussianLog(text);
  const H2KCAL = 627.509474;
  const lines = [];
  lines.push(`状态：${p.normal ? '正常结束' + (p.normal > 1 ? `（${p.normal} 段）` : '') : p.error ? '出错 ' + p.error.link : '运行中或被中断'}`);
  if (p.route) lines.push(`路由：${p.route}`);
  if (p.total) lines.push(`${p.total.label} 总能量：${p.total.value.toFixed(8)} Hartree（比较能量用这个，不是 SCF 能量）`);
  if (p.scfEnergy != null) lines.push(`${p.total ? '其中 SCF 能量' : '最终 SCF 能量'}：${p.scfEnergy.toFixed(8)} Hartree（${p.scf.length} 次 SCF）`);
  if (p.optSteps.length) lines.push(`优化：${p.optSteps.length} 步，${p.converged ? '已收敛' : '未收敛'}`);
  if (p.freqs.length) lines.push(`频率：${p.freqs.length} 个，虚频 ${p.nImag} 个，最低 ${Math.min(...p.freqs).toFixed(1)} cm⁻¹`);
  if (p.thermo.g != null) lines.push(`吉布斯自由能 G：${p.thermo.g.toFixed(6)} Hartree；ZPE 校正 ${p.thermo.zpe?.toFixed(6)} Hartree（${(p.thermo.zpe * H2KCAL).toFixed(2)} kcal/mol）`);
  if (p.thermo.g != null && /scrf/i.test(p.route)) lines.push('溶液中的反应自由能：Gaussian 的 G 对应 1 atm 标准态，换成 1 mol/L 时每个分子加 1.89 kcal/mol（298.15 K）');
  if (p.excited.length) lines.push(`激发态：${p.excited.slice(0, 5).map(e => `S${e.n} ${e.eV.toFixed(2)} eV/${e.nm.toFixed(0)} nm f=${e.f.toFixed(3)}`).join('；')}`);
  for (const i of issues) lines.push(`${i.level === 'ok' ? '✓' : i.level === 'error' ? '✕' : '⚠'} ${i.title}${i.fix ? '：' + i.fix : ''}`);
  return { text: lines.join('\n'), parsed: p, issues };
}
