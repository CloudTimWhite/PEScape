// Gaussian 输入检查规则库。每条规则：id、级别、标题、检查函数，以及至少一个“应命中”(bad) 和“不应命中”(good) 的例子。
// 新增规则只需在 GAUSSIAN_RULES 里加一项；test/rules.test.js 会自动用例子检查每条规则，test/corpus 下的真实文件做整体回归。
// 级别：error 会导致作业失败或结果错误（保存 / 提交前拦截）；warning 很可能有问题；info 提示。
import { parseGJF, electronCount, closeContacts } from '../structure.js';
import { Z } from '../elements.js';
import { gjfLayout, parseRoute, normalizeRoute, editRouteKw, setRouteModel, splitSteps } from '../gjf.js';
import { uncoveredElements, isGenBasis, buildGenEcp, isLanthanide } from '../basis.js';
import { runRules } from './engine.js';
import { GAUSSIAN_SOLVENT_NAMES, dispersionFor, dispersionNote, methodInfo } from '../catalog.js';
import { guessSpin } from '../spin.js';

// ---------- 上下文：一次解析，所有规则共用 ----------
export function gaussianContext(text, opts = {}) {
  const c = { text: String(text), opts, step: opts.step || 1, last: opts.last !== false };
  c.lay = gjfLayout(c.text);
  c.L = c.lay.lines;
  c.ln = (i) => (i != null && i >= 0 ? i + 1 : undefined);
  try { c.g = parseGJF(c.text); } catch (e) { c.parseError = e.message; return c; }
  c.s = c.g.structure;
  c.route = c.g.route || '';
  c.rl = c.route.toLowerCase();
  c.R = parseRoute(c.route);
  c.model = c.R.model;
  c.basis = c.model?.basis || '';
  c.method = c.model?.method || '';
  c.link0 = c.g.link0;
  c.routeLine = c.ln(c.lay.route[0]);
  c.geomFromChk = /geom\s*=\s*\(?[^\s)]*check/i.test(c.route) || /geom\s*=\s*\([^)]*check/i.test(c.route);
  c.allCheck = /allcheck/i.test(c.route);
  c.elements = [...new Set(c.s.atoms.map(a => a.el))];
  c.cm = c.g.chargeMultLine;
  c.cmOk = c.cm.length >= 2 && Number.isFinite(c.cm[0]) && Number.isFinite(c.cm[1]);
  c.titleIsCm = !c.cmOk && /^\s*-?\d+[\s,]+\d+\s*$/.test(c.L[c.lay.title[0]] || '');   // 漏了标题行：电荷多重度和坐标都被当成了标题
  c.ne = c.cmOk && c.s.atoms.length ? electronCount(c.s, c.cm[0]) : null;
  c.sections = (c.g.extra || '').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
  c.opt = c.R.get('opt');
  c.optOpts = (c.opt?.opts || []).map(o => o.toLowerCase());
  c.isTS = c.optOpts.some(o => o === 'ts' || o === 'saddle=1') || /\bopt\s*=\s*ts\b/i.test(c.route);
  c.link = (re) => c.link0.find(l => re.test(l)) || null;
  // 改写路由行（多行路由合并为一行）
  c.routeEdit = (newRoute, label) => ({ line: c.routeLine, count: c.lay.route.length, text: newRoute, label });
  c.routeText = c.lay.route.map(i => c.L[i].trim()).join(' ');
  return c;
}

// ---------- 小工具 ----------
const WATER = 'O   0.000000   0.000000   0.117300\nH   0.000000   0.757200  -0.469200\nH   0.000000  -0.757200  -0.469200';
const CEO2 = 'Ce  0.000  0.000  0.000\nO   0.000  0.000  1.850\nO   0.000  0.000 -1.850';
const PTCO = 'Pt  0.000  0.000  0.000\nC   0.000  0.000  1.900\nO   0.000  0.000  3.050';
const OH = 'O   0.000  0.000  0.000\nH   0.000  0.000  0.970';
const CHAIN10 = Array.from({ length: 10 }, (_, k) => `C   ${(k * 1.52).toFixed(3)}  ${(k % 2 ? 0.9 : 0).toFixed(3)}  0.000`).join('\n');
// 组装一个完整的 .gjf 作为例子
export function gjf({ link0 = '%nprocshared=8\n%mem=8GB', route = '#p B3LYP/def2SVP Opt', title = 'example', cm = '0 1', atoms = WATER, extra = '' } = {}) {
  return `${link0 ? link0 + '\n' : ''}${route}\n\n${title}\n\n${cm}\n${atoms}\n\n${extra ? extra.trim() + '\n\n' : ''}`;
}
const memGB = (v) => { const m = String(v || '').match(/=\s*([\d.]+)\s*(gb|mb|gw|mw|kb|kw)?\s*$/i); if (!m) return null; const n = +m[1]; const u = (m[2] || 'w').toLowerCase(); return { n, u, gb: { gb: n, mb: n / 1024, kb: n / 1048576, gw: n * 8, mw: n * 8 / 1024, kw: n * 8 / 1048576, w: n * 8 / 1073741824 }[u] }; };
// 方法自带色散（不能再加 EmpiricalDispersion）
const DISP_BUILTIN = /^(u|r|ro)?(wb97xd|b97d3?|b2plypd3?|mpw2plypd|apfd|dsdpbep86|pw6b95d3)$/i;
const SEMI = /\b(pm6|pm7|pm3|am1|mndo|xtb|uff|dreiding|amber|external|oniom|zindo|huckel|cndo|indo)\b/i;
// Gaussian SCRF 支持的溶剂名（gaussian.com/scrf 的溶剂表，含常用别名），比较时忽略大小写
const SOLVENTS = GAUSSIAN_SOLVENT_NAMES;
const SOLV_LC = new Map(SOLVENTS.map(s => [s.toLowerCase(), s]));
const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
const closestSolvent = (x) => { const t = x.toLowerCase(); let best = null, bd = 1e9; for (const s of SOLVENTS) { const d = lev(t, s.toLowerCase()); if (d < bd) { bd = d; best = s; } } return bd <= Math.max(2, Math.round(t.length / 4)) ? best : null; };
// 基组段（Gen / GenECP）解析：找到含 **** 的段落，读取每个元素块的头行和名称行
function genSections(c) {
  const idx = c.sections.findIndex(s => /^\s*\*{4}\s*$/m.test(s));
  if (idx < 0) return null;
  const hdr = /^\s*((?:-?[A-Za-z]{1,2}\d*\s+)+)0\s*$/;
  const blocks = [];
  for (const part of c.sections[idx].split(/^\s*\*{4}\s*$/m)) {
    const lines = part.split('\n').map(x => x.trim()).filter(Boolean);
    const h = lines[0]?.match(hdr);
    if (h) blocks.push({ els: h[1].trim().split(/\s+/), name: lines.length === 2 && !/^(s|p|d|f|g|sp|l)\s+\d/i.test(lines[1]) ? lines[1] : null });
  }
  const ecpEls = new Set();
  for (const s of c.sections.slice(idx + 1)) for (const l of s.split('\n')) { const m = l.match(hdr); if (m) for (const e of m[1].trim().split(/\s+/)) ecpEls.add(e.replace(/^-/, '').toLowerCase()); }
  return { blocks, ecpEls, hasEcp: c.sections.length > idx + 1 && ecpEls.size > 0 };
}
// 这个基组名在 Gaussian 里是否带赝势（对该元素）
const namedHasEcp = (name, el) => { const n = String(name || '').toLowerCase().replace(/[\s-]/g, ''); const z = Z(el); return /^(mwb|mdf|mhf|shf|sdf|cep|crenb|stuttgart)/.test(n) || (/^(sdd|sddall)/.test(n) && z >= 19) || (/^lanl[12]/.test(n) && z >= 11) || (/^def2/.test(n) && z >= 37); };
const fmtEdit = (c, route, label) => c.routeEdit(route, label);
const needsSectionRe = /gen|extrabasis|pseudo|connect|modred|addred|readfreeze|readopt|readatoms|charge|field|scrf=[^ ]*read|\bread|nbo|output=wf|cube|readiso|massage|oniom|external|cards|vibrot|density=[^ ]*read|anharm|counterpoise/i;

// ---------- 规则表 ----------
export const GAUSSIAN_RULES = [
  // —— 文件结构 ——
  { id: 'G-PARSE', level: 'error', title: '输入无法解析',
    check: (c) => c.parseError && { msg: '无法解析输入：' + c.parseError },
    examples: { bad: [], good: [gjf()] }, noSelfTest: true },
  { id: 'G-ROUTE-HASH', level: 'error', title: '路由行必须以 # 开头', when: (c) => !c.parseError,
    check: (c) => (!c.route || !/^#/.test(c.route.trim())) && { msg: '路由行必须以 # 开头', fix: '例如：#p B3LYP/def2SVP Opt Freq', line: c.routeLine },
    examples: { bad: [gjf({ route: 'p B3LYP/def2SVP Opt' })], good: [gjf()] } },
  { id: 'G-TITLE', level: 'error', title: '缺少标题行', when: (c) => !c.parseError && !c.allCheck,
    check: (c) => {
      if (!c.g.title) return { msg: '缺少标题行（路由行与电荷多重度之间需要一行标题，前后各一个空行）', line: c.routeLine };
      if (c.titleIsCm) return { msg: '缺少标题行：“电荷 多重度”被当成了标题（路由行之后要先空一行写标题，再空一行写电荷多重度）', line: c.ln(c.lay.title[0]) };
      return null;
    },
    examples: { bad: ['%mem=8GB\n#p B3LYP/def2SVP Opt\n\n\n0 1\n' + WATER + '\n\n', '%mem=8GB\n#p B3LYP/def2SVP Opt\n\n0 1\n' + WATER + '\n\n'], good: [gjf()] } },
  { id: 'G-ZMATRIX', level: 'warning', title: 'Z-矩阵或无法识别的坐标行', when: (c) => !c.parseError,
    check: (c) => c.g.zmatrix && { msg: '检测到 Z-矩阵或无法识别的坐标行，结构视窗只显示了笛卡尔坐标部分' },
    examples: { bad: [gjf({ atoms: 'O\nH 1 0.96\nH 1 0.96 2 104.5' })], good: [gjf()] } },
  { id: 'G-NO-ATOMS', level: 'error', title: '没有原子坐标', when: (c) => !c.parseError && !c.geomFromChk && !c.titleIsCm,
    check: (c) => !c.s.atoms.length && !c.g.zmatrix && { msg: '没有读到原子坐标' },
    examples: { bad: [gjf({ atoms: '' })], good: [gjf()] } },
  { id: 'G-ELEMENT', level: 'error', title: '元素符号无法识别', when: (c) => !c.parseError,
    check: (c) => c.s.atoms.map((a, k) => !Z(a.el) && { msg: `第 ${k + 1} 个原子的元素符号“${a.el || '(空)'}”无法识别`, fix: '元素符号首字母大写，如 C、Cl、Fe', line: c.ln(c.lay.atoms[k]) }).filter(Boolean),
    examples: { bad: [gjf({ atoms: 'Qq 0 0 0\nH 0 0 1' })], good: [gjf()] } },
  { id: 'G-NONASCII', level: 'warning', title: '路由 / 标题 / Link0 含中文或全角字符', when: (c) => !c.parseError,
    check: (c) => {
      const idx = [...c.lay.link0, ...c.lay.route, ...c.lay.title].find(i => /[^\x00-\x7f]/.test(c.L[i] || ''));
      return idx != null && { msg: `第 ${idx + 1} 行含中文或全角字符（${(c.L[idx].match(/[^\x00-\x7f]+/) || [''])[0]}），超算上的 Gaussian 可能无法识别`, fix: '只用英文和半角符号（全角括号、逗号、等号要改成半角）', line: idx + 1 };
    },
    examples: { bad: [gjf({ title: '水分子优化' }), gjf({ route: '#p B3LYP/def2SVP Opt＝TS' })], good: [gjf()] } },
  // —— 电荷与多重度 ——
  { id: 'G-CM-FORMAT', level: 'error', title: '电荷多重度行格式错误', when: (c) => !c.parseError && !c.allCheck && !c.titleIsCm && (c.s.atoms.length || c.geomFromChk),
    check: (c) => !c.cmOk && { msg: '电荷与自旋多重度行格式错误，应为两个整数，如 "0 1"', line: c.ln(c.lay.cm) },
    examples: { bad: [gjf({ cm: '0' }), gjf({ cm: 'neutral singlet' })], good: [gjf()] } },
  { id: 'G-MULT-POSITIVE', level: 'error', title: '多重度必须 ≥ 1', when: (c) => c.cmOk,
    check: (c) => c.cm[1] < 1 && { msg: '自旋多重度必须 ≥ 1', line: c.ln(c.lay.cm) },
    examples: { bad: [gjf({ cm: '0 0' })], good: [gjf()] } },
  { id: 'G-PARITY', level: 'error', title: '电子数与多重度奇偶不匹配', when: (c) => c.cmOk && c.ne != null && c.cm[1] >= 1,
    check: (c) => {
      const [q, m] = c.cm;
      if ((c.ne % 2 === 0) === (m % 2 === 1)) return null;
      const fixM = guessSpin(c.s, q).multiplicity;
      return { msg: `电子数 ${c.ne} 与多重度 ${m} 不匹配（偶数电子应为奇数多重度，奇数电子应为偶数多重度）`, fix: `改为 ${q} ${fixM}`, line: c.ln(c.lay.cm), edit: { line: c.ln(c.lay.cm), count: 1, text: `${q} ${fixM}`, label: `电荷多重度改为 ${q} ${fixM}` } };
    },
    examples: { bad: [gjf({ cm: '0 2' }), gjf({ atoms: OH, cm: '0 1' })], good: [gjf(), gjf({ atoms: OH, cm: '0 2' }), gjf({ atoms: OH, cm: '-1 1' })] } },
  { id: 'G-SPIN-TOO-HIGH', level: 'error', title: '多重度超过电子数允许的上限', when: (c) => c.cmOk && c.ne != null,
    check: (c) => c.cm[1] - 1 > c.ne && { msg: `多重度 ${c.cm[1]} 需要 ${c.cm[1] - 1} 个未成对电子，但体系只有 ${c.ne} 个电子`, line: c.ln(c.lay.cm) },
    examples: { bad: [gjf({ cm: '0 13' })], good: [gjf({ cm: '0 3' })] } },
  { id: 'G-OPEN-SHELL', level: 'info', title: '开壳层体系提示', when: (c) => c.cmOk && c.cm[1] > 1,
    check: (c) => /(^|\s)(b3lyp|pbe1pbe|m062x|wb97xd|hf|cam-b3lyp)\//i.test(c.route) && !/\bu(b3lyp|pbe1pbe|m062x|wb97xd|hf)/i.test(c.route) && !/stable/i.test(c.route)
      && { msg: '开壳层体系：Gaussian 对多重度 > 1 默认使用非限制方法（U），可考虑加 Stable=Opt 检查波函数稳定性' },
    examples: { bad: [gjf({ atoms: OH, cm: '0 2' })], good: [gjf(), gjf({ atoms: OH, cm: '0 2', route: '#p UB3LYP/def2SVP Opt' })] } },
  // —— 路由行 ——
  { id: 'G-DUP-KEYWORD', level: 'error', title: '路由行关键词重复', when: (c) => !c.parseError && !!c.route,
    check: (c) => {
      const nr = normalizeRoute(c.route);
      if (!nr.merged.length && !nr.conflicts.length) return null;
      const e = fmtEdit(c, nr.route, '合并重复关键词');
      return { msg: `路由行有重复的关键词：${[...nr.merged.map(m => m + ' 写了不止一次'), ...nr.conflicts].join('；')}`, fix: `合并为：${nr.route}`, line: c.routeLine, edit: e, replaceRoute: { line: e.line, count: e.count, text: e.text } };
    },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt=(TS,CalcFC,NoEigenTest) Freq Opt=(TS,CalcFC,NoEigenTest)' }), gjf({ route: '#p B3LYP/def2SVP Opt EmpiricalDispersion=GD3 EmpiricalDispersion=GD3BJ' })],
      good: [gjf({ route: '#p B3LYP/def2SVP Opt=(TS,CalcFC,NoEigenTest) Freq' })] } },
  { id: 'G-NO-MODEL', level: 'warning', title: '没有“方法/基组”', when: (c) => !c.parseError && !!c.route && !c.allCheck,
    check: (c) => !c.model && !SEMI.test(c.route) && !/\bgeom\s*=\s*allcheck|\bchkbas/i.test(c.route) && { msg: '没有找到 "方法/基组" 写法，请确认方法和基组', line: c.routeLine },
    examples: { bad: [gjf({ route: '#p Opt Freq' })], good: [gjf(), gjf({ route: '#p PM7 Opt' })] } },
  { id: 'G-METHOD-D3', level: 'error', title: '方法名里写了 -D3（Gaussian 没有这种关键词）', when: (c) => !!c.model,
    check: (c) => {
      const m = c.method.match(/^(.+?)-?D3(\(?BJ\)?)?$/i);
      if (!m || /^(u|r)?(b97d3|b2plypd3|pw6b95d3)$/i.test(c.method)) return null;
      const disp = m[2] ? 'GD3BJ' : 'GD3';
      const nr = editRouteKw(setRouteModel(c.routeText, m[1], c.basis), 'empiricaldispersion', () => [disp], 'EmpiricalDispersion');
      return { msg: `Gaussian 没有 “${c.method}” 这个方法关键词：色散校正要写成 ${m[1]} + EmpiricalDispersion=${disp}`, fix: nr, line: c.routeLine, edit: fmtEdit(c, nr, `改为 ${m[1]} + EmpiricalDispersion=${disp}`) };
    },
    examples: { bad: [gjf({ route: '#p B3LYP-D3BJ/def2SVP Opt' }), gjf({ route: '#p PBE0-D3/def2SVP Opt' })], good: [gjf({ route: '#p B97D3/def2SVP Opt' }), gjf({ route: '#p B3LYP/def2SVP EmpiricalDispersion=GD3BJ Opt' })] } },
  { id: 'G-DISP-DOUBLE', level: 'warning', title: '方法已含色散，又加了 EmpiricalDispersion', when: (c) => !!c.model && c.R.has('empiricaldispersion'),
    check: (c) => DISP_BUILTIN.test(c.method) && { msg: `${c.method} 已含色散校正，再加 EmpiricalDispersion 会重复计入`, line: c.routeLine, edit: fmtEdit(c, editRouteKw(c.routeText, 'empiricaldispersion', () => null), '删除 EmpiricalDispersion') },
    examples: { bad: [gjf({ route: '#p wB97XD/def2SVP Opt EmpiricalDispersion=GD3BJ' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt EmpiricalDispersion=GD3BJ' }), gjf({ route: '#p wB97XD/def2SVP Opt' })] } },
  { id: 'G-NO-BJ', level: 'warning', title: '方法没有对应的 D3 参数', when: (c) => !!c.model && c.R.has('empiricaldispersion') && methodInfo(c.method).known && !methodInfo(c.method).builtinDisp,
    check: (c) => {
      const want = /gd3bj/i.test(c.R.get('empiricaldispersion').opts.join(',')) ? 'GD3BJ' : /^gd3$/i.test(c.R.get('empiricaldispersion').opts[0] || '') ? 'GD3' : null;
      if (!want || dispersionFor(c.method, want) !== 'none') return null;
      const zero = dispersionFor(c.method, 'GD3') === 'GD3';
      return { msg: `${c.method} 不能加 EmpiricalDispersion=${want}：${dispersionNote(c.method, want)}，作业会报错或结果没有依据`, fix: zero ? '改用零阻尼 D3（GD3）' : '删掉色散校正，或换用自带色散 / 有参数的泛函（如 wB97XD、B3LYP）', line: c.routeLine,
        edit: fmtEdit(c, editRouteKw(c.routeText, 'empiricaldispersion', () => (zero ? ['GD3'] : null)), zero ? '改为 EmpiricalDispersion=GD3' : '删除 EmpiricalDispersion') };
    },
    examples: { bad: [gjf({ route: '#p M062X/def2SVP Opt EmpiricalDispersion=GD3BJ' }), gjf({ route: '#p MN15/def2SVP Opt EmpiricalDispersion=GD3BJ' }), gjf({ route: '#p TPSSh/def2SVP Opt EmpiricalDispersion=GD3BJ' }), gjf({ route: '#p M11/def2SVP Opt EmpiricalDispersion=GD3' })],
      good: [gjf({ route: '#p M062X/def2SVP Opt EmpiricalDispersion=GD3' }), gjf({ route: '#p B3LYP/def2SVP Opt EmpiricalDispersion=GD3BJ' }), gjf({ route: '#p UB3LYP/def2SVP Opt EmpiricalDispersion=GD3BJ' }), gjf({ route: '#p APF/def2SVP Opt EmpiricalDispersion=PFD' })] } },
  { id: 'G-SP-OPT', level: 'warning', title: 'SP 与 Opt 同时出现', when: (c) => !c.parseError,
    check: (c) => c.R.has('sp') && c.R.has('opt') && { msg: '路由行同时写了 SP（单点）和 Opt（优化），两者互相矛盾', fix: '优化就删掉 SP；只算单点就删掉 Opt', line: c.routeLine, edit: fmtEdit(c, editRouteKw(c.routeText, 'sp', () => null), '删除 SP（保留优化）') },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP SP Opt' })], good: [gjf({ route: '#p B3LYP/def2SVP SP' }), gjf()] } },
  { id: 'G-SOLVENT-NO-SCRF', level: 'error', title: 'Solvent= 没有写在 SCRF 里', when: (c) => !c.parseError,
    check: (c) => { const t = c.R.kws.find(k => ['solvent', 'smd', 'pcm', 'cpcm', 'iefpcm'].includes(k.kw)); if (!t) return null; const solv = t.kw === 'solvent' ? t.opts[0] : (c.R.get('solvent')?.opts[0] || 'Water'); const model = t.kw === 'solvent' ? 'SMD' : t.name.toUpperCase();
      const clean = c.R.kws.filter(k => !['solvent', 'smd', 'pcm', 'cpcm', 'iefpcm'].includes(k.kw)).map(k => k.tok);
      const nr = [c.R.prefix || '#p', c.model?.tok, ...clean, `SCRF=(${model},Solvent=${solv})`].filter(Boolean).join(' ');
      return { msg: `“${t.tok}” 不是独立的关键词，溶剂要写在 SCRF 里：SCRF=(${model},Solvent=${solv})`, line: c.routeLine, edit: fmtEdit(c, nr, '改为 SCRF=(…)') }; },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt Solvent=Water' }), gjf({ route: '#p B3LYP/def2SVP Opt SMD Solvent=Water' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt SCRF=(SMD,Solvent=Water)' })] } },
  { id: 'G-SOLVENT-NAME', level: 'warning', title: 'SCRF 溶剂名不在 Gaussian 溶剂表中', when: (c) => c.R?.has('scrf'),
    check: (c) => {
      // 溶剂名本身可能含逗号（n,n-DiMethylFormamide）：取能匹配溶剂表的最长前缀
      const raw = (c.R.get('scrf').tok.match(/solvent\s*=\s*([^)\s]+)/i) || [])[1]; if (!raw) return null;
      const parts = raw.split(',');
      for (let j = parts.length; j >= 1; j--) if (SOLV_LC.has(parts.slice(0, j).join(',').toLowerCase())) return null;
      const name = parts[0], sug = closestSolvent(name);
      const tok = c.R.get('scrf').tok;
      return { msg: `Gaussian 的溶剂表里没有 “${name}”${sug ? `，是不是 ${sug}？` : ''}`, fix: sug ? `Solvent=${sug}` : '溶剂名见 gaussian.com/scrf 的溶剂表；表里没有的溶剂用 SCRF=(SMD,Read) 自定义介电常数等参数', line: c.routeLine,
        ...(sug ? { edit: fmtEdit(c, c.routeText.replace(tok, tok.replace(new RegExp('(solvent\\s*=\\s*)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), `$1${sug}`)), `改为 Solvent=${sug}`) } : {}) };
    },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt SCRF=(SMD,Solvent=Watre)' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt SCRF=(SMD,Solvent=Water)' }), gjf({ route: '#p B3LYP/def2SVP Opt SCRF=(PCM,Solvent=DMSO)' }), gjf({ route: '#p B3LYP/def2SVP Opt SCRF=(SMD,Solvent=n,n-DiMethylFormamide)' }), gjf({ route: '#p B3LYP/def2SVP Opt SCRF=(Solvent=Water,Read)' })] } },
  // —— 基组与赝势 ——
  { id: 'G-BASIS-COVERAGE', level: 'error', title: '基组不覆盖体系中的元素', when: (c) => !!c.model && c.s.atoms.length > 0 && !isGenBasis(c.basis),
    check: (c) => {
      const miss = uncoveredElements(c.basis, c.elements);
      if (!miss.length) return null;
      const lan = miss.filter(isLanthanide);
      const genecp = { heavy: miss, elements: c.elements, basis: c.basis, text: buildGenEcp({ elements: c.elements, lightBasis: c.basis, choice: 'sdd' }).text };
      if (lan.length && /^def2/i.test(c.basis.replace(/[-_]/g, ''))) return { msg: `Gaussian 内置的 ${c.basis} 不含镧系元素 ${lan.join('、')}（Gaussian 的 def2 只到 La，再从 Hf 开始）`, fix: `改为 GenECP：轻元素用 ${c.basis}，${lan.join('、')} 用 Stuttgart 赝势（SDD 小核、def2-ECP，或 4f 进核大核）`, line: c.routeLine, genecp };
      return { msg: `基组 ${c.basis} 不覆盖元素：${miss.join(', ')}`, fix: '改用覆盖这些元素的基组（如 def2 系列），或用 GenECP 为重元素单独指定赝势基组', line: c.routeLine, genecp };
    },
    examples: { bad: [gjf({ atoms: PTCO, route: '#p B3LYP/6-31G(d) Opt' }), gjf({ atoms: CEO2, route: '#p B3LYP/def2SVP Opt' }), gjf({ atoms: 'K 0 0 0\nF 0 0 2.2', route: '#p B3LYP/cc-pVTZ SP' })],
      good: [gjf(), gjf({ atoms: PTCO, route: '#p B3LYP/def2SVP Opt' })] } },
  { id: 'G-LANL2-LN', level: 'warning', title: 'LANL2 对镧系支持有限', when: (c) => !!c.model,
    check: (c) => { const lan = c.elements.filter(isLanthanide).filter(e => e !== 'La'); return /^lanl2/i.test(c.basis) && lan.length && { msg: `LANL2DZ / LANL2MB 不含镧系元素 ${lan.join('、')}`, fix: '镧系通常用 Stuttgart 赝势（SDD / MWB28，或 4f 进核大核）', line: c.routeLine }; },
    examples: { bad: [gjf({ atoms: CEO2, route: '#p B3LYP/LANL2DZ Opt' })], good: [gjf({ atoms: PTCO, route: '#p B3LYP/LANL2DZ Opt' })] } },
  { id: 'G-GEN-NO-SECTION', level: 'error', title: 'Gen / GenECP 缺少基组段', when: (c) => !!c.model && isGenBasis(c.basis),
    check: (c) => !genSections(c) && { msg: `使用 ${c.basis} 时必须在坐标后提供基组（和赝势）段落`, fix: '在坐标后空一行写基组段（元素 0 / 基组名 / ****），GenECP 再空一行写赝势段', line: c.routeLine },
    examples: { bad: [gjf({ route: '#p B3LYP/Gen Opt' })], good: [gjf({ route: '#p B3LYP/Gen Opt', extra: 'O H 0\ndef2SVP\n****' })] } },
  { id: 'G-GEN-MISSING-EL', level: 'error', title: 'Gen 基组段漏了元素', when: (c) => !!c.model && isGenBasis(c.basis) && c.s.atoms.length > 0,
    check: (c) => {
      const gs = genSections(c); if (!gs) return null;
      const listed = new Set(gs.blocks.flatMap(b => b.els).map(e => e.replace(/^-/, '').toLowerCase()));
      if ([...listed].some(e => /^\d+$/.test(e))) return null;   // 按原子序号指定时不检查
      const miss = c.elements.filter(e => !listed.has(e.toLowerCase()));
      return miss.length && { msg: `基组段里没有给出元素 ${miss.join('、')} 的基组（Gaussian 会报 “Atomic number out of range for … basis set” 之类的错误）`, fix: `在基组段里加上 ${miss.join(' ')} 0 / 基组名 / ****` };
    },
    examples: { bad: [gjf({ route: '#p B3LYP/Gen Opt', extra: 'O 0\ndef2SVP\n****' })], good: [gjf({ route: '#p B3LYP/Gen Opt', extra: 'O H 0\ndef2SVP\n****' })] } },
  { id: 'G-ECP-MISSING', level: 'error', title: '带赝势的基组没有在赝势段里给出赝势', when: (c) => !!c.model && isGenBasis(c.basis) && c.s.atoms.length > 0,
    check: (c) => {
      const gs = genSections(c); if (!gs) return null;
      const need = [];
      for (const b of gs.blocks) for (const e of b.els) { const el = c.elements.find(x => x.toLowerCase() === e.replace(/^-/, '').toLowerCase()); if (el && b.name && namedHasEcp(b.name, el) && !gs.ecpEls.has(el.toLowerCase())) need.push(`${el}（${b.name}）`); }
      if (!need.length) return null;
      return { msg: `${need.join('、')} 用的是带赝势的基组，但赝势段里没有它们：Gaussian 不会自动加上赝势，作业能跑完但结果是错的`, fix: /^gen$/i.test(c.basis) ? '路由行改为 GenECP，并在基组段后空一行写赝势段（元素 0 / 赝势名）' : '在赝势段里加上这些元素（元素 0 / 与基组同名的赝势名，如 SDD、LANL2DZ、def2SVP）' };
    },
    examples: { bad: [gjf({ atoms: CEO2 + '\nI 0 0 4', route: '#p B3LYP/GenECP Opt', cm: '0 2', extra: 'O 0\ndef2SVP\n****\nCe 0\nSDD\n****\nI 0\ndef2SVP\n****\n\nI 0\ndef2SVP' }), gjf({ atoms: PTCO, route: '#p B3LYP/Gen Opt', extra: 'C O 0\n6-31G(d)\n****\nPt 0\nLANL2DZ\n****' })],
      good: [gjf({ atoms: PTCO, route: '#p B3LYP/GenECP Opt', extra: 'C O 0\n6-31G(d)\n****\nPt 0\nLANL2DZ\n****\n\nPt 0\nLANL2DZ' })] } },
  { id: 'G-GENECP-NO-ECP', level: 'warning', title: 'GenECP 没有赝势段', when: (c) => !!c.model && /^genecp$/i.test(c.basis),
    check: (c) => { const gs = genSections(c); return gs && !gs.hasEcp && { msg: 'GenECP 需要在基组段后空一行给出赝势段；不需要赝势时路由行用 Gen', line: c.routeLine }; },
    examples: { bad: [gjf({ route: '#p B3LYP/GenECP Opt', extra: 'O H 0\ndef2SVP\n****' })], good: [gjf({ atoms: PTCO, route: '#p B3LYP/GenECP Opt', extra: 'C O 0\n6-31G(d)\n****\nPt 0\nLANL2DZ\n****\n\nPt 0\nLANL2DZ' })] } },
  { id: 'G-BIG-BASIS', level: 'warning', title: '四重 ζ 基组做优化 / 频率，计算量过大', when: (c) => !!c.model && c.s.atoms.length > 0,
    check: (c) => {
      const nHeavy = c.s.atoms.filter(a => a.el !== 'H').length;
      if (!(/qzv|cc-?pv[q5]z|aug-cc-pvtz/i.test(c.basis) && /\bopt|freq|irc/i.test(c.rl) && nHeavy > 8)) return null;
      return { msg: `${c.basis} 是很大的基组，${c.s.atoms.length} 个原子的${c.isTS ? '过渡态优化 + 频率' : '优化 / 频率'}会非常耗时（可能数天甚至内存不足）`, fix: '优化和频率用 def2-SVP / def2-TZVP，最后在优化好的结构上用大基组算单点（SP）', line: c.routeLine,
        edit: fmtEdit(c, setRouteModel(c.routeText, c.method, 'def2TZVP'), '改用 def2-TZVP') };
    },
    examples: { bad: [gjf({ atoms: CHAIN10, route: '#p B3LYP/def2QZVP Opt Freq' })], good: [gjf({ route: '#p B3LYP/def2QZVP Opt' }), gjf({ atoms: CHAIN10, route: '#p B3LYP/def2QZVP SP' })] } },
  { id: 'G-ULTRAFINE', level: 'info', title: 'Int=UltraFine 是 G16 默认值', when: (c) => !c.parseError,
    check: (c) => /\bint(egral)?\s*=\s*\(?ultrafine\)?(\s|$)/i.test(c.route) && { msg: 'Gaussian 16 默认积分格点就是 UltraFine，写不写效果一样' },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt Int=UltraFine' })], good: [gjf(), gjf({ route: '#p B3LYP/def2SVP Opt Int=SuperFine' })] } },
  // —— 任务类型 ——
  { id: 'G-TS-CALCFC', level: 'warning', title: '过渡态优化没有计算初始 Hessian', when: (c) => c.isTS,
    check: (c) => !/calcfc|calcall|readfc|rcfc|calchffc/i.test(c.rl) && { msg: '过渡态优化建议加 CalcFC（或 ReadFC）', fix: 'Opt=(TS,CalcFC,NoEigenTest)', line: c.routeLine,
      edit: fmtEdit(c, editRouteKw(c.routeText, 'opt', (o) => [...o, 'CalcFC']), '加上 CalcFC') },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt=TS Freq' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt=(TS,CalcFC,NoEigenTest) Freq' })] } },
  { id: 'G-TS-FREQ', level: 'warning', title: '过渡态优化后没有频率', when: (c) => c.isTS,
    check: (c) => !c.R.has('freq') && { msg: '过渡态优化后应做频率分析确认只有一个虚频', fix: '路由行加 Freq', line: c.routeLine, edit: fmtEdit(c, `${c.routeText} Freq`, '加上 Freq') },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt=(TS,CalcFC,NoEigenTest)' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt=(TS,CalcFC,NoEigenTest) Freq' })] } },
  { id: 'G-IRC-FC', level: 'warning', title: 'IRC 没有力常数', when: (c) => c.R?.has('irc'),
    check: (c) => !/calcfc|rcfc|calcall|readfc|readcartesianfc/i.test(c.R.get('irc').opts.join(',')) && { msg: 'IRC 需要初始力常数：加 CalcFC，或从 TS 频率计算的 chk 读取（RCFC）', fix: 'IRC=(CalcFC,MaxPoints=30)', line: c.routeLine,
      edit: fmtEdit(c, editRouteKw(c.routeText, 'irc', (o) => ['CalcFC', ...o]), '加上 CalcFC') },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP IRC=(MaxPoints=30)' })], good: [gjf({ route: '#p B3LYP/def2SVP IRC=(CalcFC,MaxPoints=30)' })] } },
  { id: 'G-MODRED-NO-SECTION', level: 'error', title: 'ModRedundant 缺少坐标定义段', when: (c) => !c.parseError,
    check: (c) => /modredundant|addredundant|addgic/i.test(c.rl) && !c.sections.length && { msg: 'Opt=ModRedundant 需要在坐标后给出扫描/冻结定义，如 "B 1 2 S 10 0.1"', line: c.routeLine },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt=ModRedundant' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt=ModRedundant', extra: 'B 1 2 S 10 0.05' })] } },
  { id: 'G-COUNTERPOISE', level: 'error', title: 'Counterpoise 的片段标记不完整', when: (c) => c.R?.has('counterpoise') && c.s.atoms.length > 0,
    check: (c) => {
      const n = +(c.R.get('counterpoise').opts[0] || 0);
      const lines = c.lay.atoms.map(i => c.L[i]);
      const frags = new Set(); let missing = 0;
      for (const l of lines) { const m = l.match(/fragment\s*=\s*(\d+)/i); if (m) frags.add(+m[1]); else missing++; }
      if (missing) return { msg: `Counterpoise=${n || '?'} 需要每个原子都标出所属片段，有 ${missing} 个原子没有写 (Fragment=k)`, fix: '坐标写成 O(Fragment=1) x y z；GaussView 里可用“片段”工具自动标' };
      if (n && frags.size !== n) return { msg: `Counterpoise=${n}，但坐标里标了 ${frags.size} 个片段` };
      return null;
    },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Counterpoise=2' })], good: [gjf({ route: '#p B3LYP/def2SVP Counterpoise=2', atoms: 'O(Fragment=1) 0 0 0.117\nH(Fragment=1) 0 0.757 -0.469\nH(Fragment=2) 0 -0.757 -0.469' })] } },
  { id: 'G-TD-ROOT', level: 'info', title: '激发态优化默认第 1 激发态', when: (c) => !c.parseError,
    check: (c) => /\btd\b|td\s*=/i.test(c.rl) && /\bopt\b/i.test(c.rl) && !/root/i.test(c.rl) && { msg: '激发态优化默认优化第 1 激发态；如需其他态请加 Root=n' },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt TD=(NStates=10)' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt TD=(NStates=10,Root=1)' })] } },
  { id: 'G-ANION-DIFFUSE', level: 'info', title: '阴离子没有用弥散函数', when: (c) => !!c.model && c.cmOk && c.cm[0] < 0 && c.s.atoms.length > 0 && !isGenBasis(c.basis) && !methodInfo(c.method).noBasis,
    check: (c) => !/\+|aug-|jul-|jun-|may-|svpd|zvpd|zvppd/i.test(c.basis) && { msg: `阴离子（电荷 ${c.cm[0]}）的外层电子分布弥散，${c.basis} 没有弥散函数，能量（尤其电子亲和能、反应能）误差较大`, fix: '单点能改用带弥散的基组，如 6-311+G(d,p)、aug-cc-pVTZ', line: c.routeLine },
    examples: { bad: [gjf({ atoms: OH, cm: '-1 1', route: '#p B3LYP/def2SVP Opt' })], good: [gjf({ atoms: OH, cm: '-1 1', route: '#p B3LYP/6-31+G(d,p) Opt' }), gjf()] } },
  { id: 'G-TD-CT', level: 'info', title: '电荷转移激发不宜用普通杂化泛函', when: (c) => !!c.model && /\btda?\b|\btda?=/i.test(c.rl),
    check: (c) => /^(u|ro|r)?(b3lyp|pbe1pbe|b3pw91|blyp|pbepbe|bp86|tpsstpss|tpssh)$/i.test(c.method) && { msg: `${c.method} 会明显低估电荷转移激发和里德堡激发的能量`, fix: '激发态有电荷转移特征时换用 CAM-B3LYP 或 wB97XD 对照；局域激发可以忽略这条', line: c.routeLine },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP TD=(NStates=10)' })], good: [gjf({ route: '#p CAM-B3LYP/def2SVP TD=(NStates=10)' }), gjf()] } },
  { id: 'G-NMR-BASIS', level: 'info', title: 'NMR 用双 ζ 基组偏小', when: (c) => !!c.model && c.R.has('nmr'),
    check: (c) => /^(def2sv|svp|6-31|3-21|sto|cc-pvdz|lanl2)/i.test(c.basis) && !/^6-311/i.test(c.basis) && { msg: `${c.basis} 算化学位移偏小，误差较大`, fix: '用三 ζ 以上基组，如 def2TZVP、6-311+G(2d,p)、pcSseg-2，并用同一水平计算参考物（TMS）', line: c.routeLine },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP NMR=GIAO' })], good: [gjf({ route: '#p B3LYP/def2TZVP NMR=GIAO' }), gjf({ route: '#p B3LYP/6-311+G(2d,p) NMR=GIAO' })] } },
  { id: 'G-EXTRA-UNUSED', level: 'info', title: '坐标后有附加段，但路由行没有读取它的关键词', when: (c) => !c.parseError && c.sections.length > 0,
    check: (c) => !needsSectionRe.test(c.route) && { msg: '坐标后还有内容，但路由行里没有需要读取附加段的关键词（如 ModRedundant、Gen、Connectivity）：多余的段落可能被误读或忽略', fix: '确认路由行是否漏写了 Opt=ModRedundant / Gen 等关键词，或删除多余内容' },
    examples: { bad: [gjf({ extra: 'B 1 2 S 10 0.05' })], good: [gjf({ route: '#p B3LYP/def2SVP Opt=ModRedundant', extra: 'B 1 2 S 10 0.05' }), gjf({ route: '#p B3LYP/def2SVP Opt Geom=Connectivity', extra: '1 2 1.0 3 1.0\n2\n3' })] } },
  // —— Link0：检查点、内存、核数 ——
  { id: 'G-CHK-NEEDED', level: 'error', title: '从 chk 读取几何但没有指定 chk', when: (c) => !c.parseError,
    check: (c) => /geom\s*=\s*\(?[^\s)]*check/i.test(c.rl) && !c.link(/^%(old)?chk/i) && { msg: 'Geom=Check 需要 %chk 或 %OldChk 指向已有的 .chk 文件', line: c.routeLine },
    examples: { bad: ['%mem=8GB\n#p B3LYP/def2SVP Freq Geom=Check\n\nfreq\n\n0 1\n\n'], good: ['%mem=8GB\n%oldchk=opt.chk\n#p B3LYP/def2SVP Freq Geom=Check\n\nfreq\n\n0 1\n\n'] } },
  { id: 'G-GUESS-READ', level: 'warning', title: 'Guess=Read 没有指定 chk', when: (c) => !c.parseError,
    check: (c) => /guess\s*=\s*\(?[^\s)]*read/i.test(c.rl) && !c.link(/^%(old)?chk/i) && { msg: 'Guess=Read 需要 %chk 或 %OldChk', line: c.routeLine },
    examples: { bad: [gjf({ route: '#p B3LYP/def2SVP Opt Guess=Read' })], good: [gjf({ link0: '%mem=8GB\n%chk=a.chk', route: '#p B3LYP/def2SVP Opt Guess=Read' })] } },
  { id: 'G-CHK-NAME', level: 'error', title: 'chk 文件名含空格或中文', when: (c) => !c.parseError,
    check: (c) => c.lay.link0.map(i => { const m = c.L[i].match(/^\s*%(old)?chk\s*=\s*(.*?)\s*$/i); return m && (/\s/.test(m[2]) || /[^\x00-\x7f]/.test(m[2])) && { msg: `检查点文件名 “${m[2]}” 含空格或中文，Gaussian 会读错文件名`, fix: '只用英文、数字、下划线，如 %chk=ts_opt.chk', line: i + 1 }; }).filter(Boolean),
    examples: { bad: [gjf({ link0: '%mem=8GB\n%chk=my job.chk' })], good: [gjf({ link0: '%mem=8GB\n%chk=my_job.chk' })] } },
  { id: 'G-OLDCHK-SAME', level: 'warning', title: '%OldChk 与 %Chk 是同一个文件', when: (c) => !c.parseError,
    check: (c) => { const a = c.link(/^%oldchk/i), b = c.link(/^%chk/i); const v = (l) => l?.split('=')[1]?.trim().toLowerCase(); return a && b && v(a) === v(b) && { msg: '%OldChk 和 %Chk 指向同一个文件：本步会覆盖要读取的检查点', fix: '给本步一个新的 %chk 名称' }; },
    examples: { bad: [gjf({ link0: '%mem=8GB\n%oldchk=a.chk\n%chk=a.chk' })], good: [gjf({ link0: '%mem=8GB\n%oldchk=a.chk\n%chk=b.chk' })] } },
  { id: 'G-MEM-MISSING', level: 'warning', title: '没有设置 %mem', when: (c) => !c.parseError && c.step === 1,
    check: (c) => !c.link(/^%mem/i) && { msg: '没有设置 %mem，Gaussian 默认内存很小，大体系可能失败', fix: '%mem=16GB', edit: { line: c.ln(c.lay.link0.length ? c.lay.link0[0] : c.lay.route[0]), count: 0, text: `%mem=${c.opts.nodeMemGB ? Math.max(2, Math.floor(c.opts.nodeMemGB * 0.75)) : 16}GB`, label: '加上 %mem' } },
    examples: { bad: [gjf({ link0: '%nprocshared=8' })], good: [gjf()] } },
  { id: 'G-MEM-UNIT', level: 'warning', title: '%mem 没写单位', when: (c) => !!c.link?.(/^%mem/i),
    check: (c) => { const i = c.lay.link0.find(k => /^\s*%mem/i.test(c.L[k])); const m = memGB(c.L[i]); return m && m.u === 'w' && m.gb < 0.5 && { msg: `%mem=${m.n} 没有单位，Gaussian 按“字”（8 字节）计算，只有 ${(m.gb * 1024).toFixed(1)} MB`, fix: `%mem=${m.n <= 512 ? m.n + 'GB' : m.n + 'MB'}`, line: i + 1, edit: { line: i + 1, count: 1, text: `%mem=${m.n <= 512 ? m.n + 'GB' : m.n + 'MB'}`, label: '补上单位' } }; },
    examples: { bad: [gjf({ link0: '%mem=16' })], good: [gjf({ link0: '%mem=16GB' }), gjf({ link0: '%mem=2000000000' })] } },
  { id: 'G-NPROC-MISSING', level: 'info', title: '没有设置并行核数', when: (c) => !c.parseError && c.step === 1,
    check: (c) => !c.link(/^%(nproc(shared)?|cpu)/i) && { msg: '没有设置 %nprocshared，将只用 1 个核' },
    examples: { bad: [gjf({ link0: '%mem=8GB' })], good: [gjf()] } },
  { id: 'G-MEM-TOO-BIG', level: 'error', title: '%mem 超过节点内存', when: (c) => !!c.opts.nodeMemGB && !!c.link?.(/^%mem/i),
    check: (c) => { const i = c.lay.link0.find(k => /^\s*%mem/i.test(c.L[k])); const m = memGB(c.L[i]); if (!m || m.gb <= c.opts.nodeMemGB * 0.9) return null; const v = Math.floor(c.opts.nodeMemGB * 0.8);
      return { msg: `%mem=${m.n}${m.u === 'w' ? '' : m.u.toUpperCase()} 超过节点可用内存的 90%（节点 ${c.opts.nodeMemGB} GB）`, fix: `改为 %mem=${v}GB`, line: i + 1, edit: { line: i + 1, count: 1, text: `%mem=${v}GB`, label: `改为 %mem=${v}GB` } }; },
    examples: { bad: [gjf({ link0: '%mem=200GB' })], good: [gjf({ link0: '%mem=32GB' })] } },
  { id: 'G-NPROC-TOO-MANY', level: 'error', title: '%nprocshared 超过单节点核数', when: (c) => !!c.opts.coresPerNode && !c.parseError,
    check: (c) => { const i = c.lay.link0.find(k => /^\s*%nproc(shared)?\s*=/i.test(c.L[k])); if (i == null) return null; const n = +(c.L[i].match(/=\s*(\d+)/) || [])[1]; return n > c.opts.coresPerNode && { msg: `%nprocshared=${n} 超过单节点核数 ${c.opts.coresPerNode}（Gaussian 共享内存并行只能用单节点）`, line: i + 1, edit: { line: i + 1, count: 1, text: `%nprocshared=${c.opts.coresPerNode}`, label: `改为 ${c.opts.coresPerNode} 核` } }; },
    examples: { bad: [gjf({ link0: '%nprocshared=128\n%mem=8GB' })], good: [gjf({ link0: '%nprocshared=16\n%mem=8GB' })] } },
  // —— 几何与文件末尾 ——
  { id: 'G-CLOSE-CONTACT', level: 'error', title: '原子距离过近', when: (c) => !c.parseError && c.s.atoms.length > 1,
    check: (c) => closeContacts(c.s).slice(0, 6).map(p => {
      const a = c.s.atoms[p.i], b = c.s.atoms[p.j];
      const what = p.d < 0.35 ? '两个原子几乎重合（多半是重复或放错的原子）' : '比正常化学键短得多';
      return { line: c.lay.atoms[p.j] != null ? c.lay.atoms[p.j] + 1 : null, lines: [c.lay.atoms[p.i], c.lay.atoms[p.j]].filter(x => x != null).map(x => x + 1), atoms: [p.i, p.j], kind: 'close-contact',
        msg: `原子 ${p.j + 1}（${b.el}）与原子 ${p.i + 1}（${a.el}）只相距 ${p.d.toFixed(2)} Å，${what}`,
        fix: `检查第 ${p.i + 1}、${p.j + 1} 个原子的坐标；如果是多余的原子可以删掉其中一个（结构面板里选中后点“删除”）` };
    }),
    examples: { bad: [gjf({ atoms: WATER + '\nH 0.000 0.757 -0.400' })], good: [gjf()] } },
  { id: 'G-TRAILING-BLANK', level: 'warning', title: '文件末尾缺少空行', when: (c) => c.last && !c.parseError,
    check: (c) => !/\n\s*\n\s*$/.test(c.text) && { msg: '文件末尾应有空行，否则 Gaussian 可能报错', fix: '在文件末尾加 1–2 个空行', edit: { append: '\n\n\n', label: '末尾补空行' } },
    examples: { bad: ['%mem=8GB\n#p B3LYP/def2SVP Opt\n\nt\n\n0 1\n' + WATER], good: [gjf()] } },
];

// ---------- 对外接口：校验整个文件（含 --Link1-- 多步作业） ----------
export function validateGaussianInput(text, opts = {}) {
  const steps = splitSteps(text);
  const out = [];
  steps.forEach((st, k) => {
    const ctx = gaussianContext(st.text, { ...opts, step: k + 1, last: k === steps.length - 1 });
    for (const i of runRules(GAUSSIAN_RULES, ctx)) {
      if (!st.offset && steps.length === 1) { out.push(i); continue; }
      const sh = (n) => (n == null ? n : n + st.offset);
      // 多步作业的“改为 GenECP”需要分别改每一步的基组段，不提供一键操作
      out.push({ ...i, genecp: undefined, msg: `第 ${k + 1} 步：${i.msg}`, line: sh(i.line), lines: i.lines?.map(sh), ...(i.edit && i.edit.line ? { edit: { ...i.edit, line: sh(i.edit.line) } } : {}), ...(i.replaceRoute ? { replaceRoute: { ...i.replaceRoute, line: sh(i.replaceRoute.line) } } : {}) });
    }
  });
  return out;
}
export const gaussianSelfTestCtx = (t) => gaussianContext(t, { nodeMemGB: 64, coresPerNode: 32 });
