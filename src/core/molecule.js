// 分子建模：SMILES → 3D（openchemlib 构象生成 + MMFF94s+ 力场优化）、常用分子名称库、结构编辑操作
// openchemlib 由调用方注入（界面里按需加载，测试里从 node_modules 加载），本模块不直接依赖它。
import { makeStructure, cloneStructure, centroid, formula, electronCount, closeContacts, add, sub, scale, norm, cross, dot, supercell, setVacuum, fixBottom, boxMolecule } from './structure.js';
import { normalizeSymbol, Z, isMetal } from './elements.js';
import { cleanClusters } from './complex.js';
import { dopeSurface, adsorbateAtoms, surfaceSites, autoAnchor } from './crystal.js';

// 常用分子：中文名 / 英文名 → SMILES（离线可用；更多分子可直接给 SMILES，或联网从 PubChem 获取）
export const COMMON = {
  水: 'O', water: 'O', H2O: 'O', NH3: 'N', CH4: 'C', C2H6: 'CC', C2H4: 'C=C', C2H2: 'C#C', C6H6: 'c1ccccc1', CH3OH: 'CO', C2H5OH: 'CCO', HCOOH: 'OC=O', CH3COOH: 'CC(=O)O', H2O2: 'OO', 过氧化氢: 'OO', 氨: 'N', ammonia: 'N', 甲烷: 'C', methane: 'C', 乙烷: 'CC', 丙烷: 'CCC', 丁烷: 'CCCC',
  乙烯: 'C=C', ethylene: 'C=C', 乙炔: 'C#C', acetylene: 'C#C', 丙烯: 'C=CC', '1,3-丁二烯': 'C=CC=C', 环己烷: 'C1CCCCC1', cyclohexane: 'C1CCCCC1',
  苯: 'c1ccccc1', benzene: 'c1ccccc1', 甲苯: 'Cc1ccccc1', toluene: 'Cc1ccccc1', 苯酚: 'Oc1ccccc1', phenol: 'Oc1ccccc1', 苯胺: 'Nc1ccccc1', aniline: 'Nc1ccccc1',
  萘: 'c1ccc2ccccc2c1', naphthalene: 'c1ccc2ccccc2c1', 蒽: 'c1ccc2cc3ccccc3cc2c1', 吡啶: 'c1ccncc1', pyridine: 'c1ccncc1', 吡咯: 'c1cc[nH]c1', 呋喃: 'c1ccoc1', 噻吩: 'c1ccsc1',
  咪唑: 'c1cnc[nH]1', 吲哚: 'c1ccc2[nH]ccc2c1', 卟吩: 'C1=CC2=NC1=CC3=CC=C(N3)C=C4C=CC(=N4)C=C5C=CC(=C2)N5',
  甲醇: 'CO', methanol: 'CO', 乙醇: 'CCO', ethanol: 'CCO', 丙酮: 'CC(C)=O', acetone: 'CC(C)=O', 甲醛: 'C=O', formaldehyde: 'C=O', 乙醛: 'CC=O',
  甲酸: 'OC=O', 'formic acid': 'OC=O', 乙酸: 'CC(=O)O', 醋酸: 'CC(=O)O', 'acetic acid': 'CC(=O)O', 乙酸乙酯: 'CCOC(C)=O', 乙醚: 'CCOCC', 四氢呋喃: 'C1CCOC1', THF: 'C1CCOC1',
  二甲基亚砜: 'CS(C)=O', DMSO: 'CS(C)=O', DMF: 'CN(C)C=O', 乙腈: 'CC#N', acetonitrile: 'CC#N', 二氯甲烷: 'ClCCl', 氯仿: 'ClC(Cl)Cl', 四氯化碳: 'ClC(Cl)(Cl)Cl',
  尿素: 'NC(N)=O', urea: 'NC(N)=O', 甘氨酸: 'NCC(=O)O', glycine: 'NCC(=O)O', 丙氨酸: 'C[C@H](N)C(=O)O', alanine: 'C[C@H](N)C(=O)O',
  葡萄糖: 'OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O', glucose: 'OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O', 咖啡因: 'Cn1cnc2c1c(=O)n(C)c(=O)n2C', caffeine: 'Cn1cnc2c1c(=O)n(C)c(=O)n2C',
  阿司匹林: 'CC(=O)Oc1ccccc1C(=O)O', aspirin: 'CC(=O)Oc1ccccc1C(=O)O', 布洛芬: 'CC(C)Cc1ccc(cc1)C(C)C(=O)O', ibuprofen: 'CC(C)Cc1ccc(cc1)C(C)C(=O)O',
  对乙酰氨基酚: 'CC(=O)Nc1ccc(O)cc1', paracetamol: 'CC(=O)Nc1ccc(O)cc1', 尼古丁: 'CN1CCC[C@H]1c1cccnc1',
  一氧化碳: '[C-]#[O+]', CO: '[C-]#[O+]', 二氧化碳: 'O=C=O', CO2: 'O=C=O', 氧气: 'O=O', O2: 'O=O', 氮气: 'N#N', N2: 'N#N', 氢气: '[H][H]', H2: '[H][H]',
  一氧化氮: '[N]=O', NO: '[N]=O', 二氧化氮: 'O=[N]=O', 二氧化硫: 'O=S=O', SO2: 'O=S=O', 硫化氢: 'S', H2S: 'S', 氯化氢: 'Cl', HCl: 'Cl', 氟化氢: 'F', HF: 'F',
  臭氧: 'O=[O+][O-]', 甲酸根: 'O=C[O-]', 氢氧根: '[OH-]', 铵根: '[NH4+]', 硝酸: 'O=[N+]([O-])O', 硫酸: 'OS(=O)(=O)O', 磷酸: 'OP(=O)(O)O',
  羟基自由基: '[OH]', 'OH自由基': '[OH]', '·OH': '[OH]', OH: '[OH]', 'OH radical': '[OH]', 'hydroxyl radical': '[OH]',
  苯酚自由基: '[O]c1ccccc1', 苯氧自由基: '[O]c1ccccc1', 苯氧基自由基: '[O]c1ccccc1', phenoxyl: '[O]c1ccccc1', 'phenoxy radical': '[O]c1ccccc1', 'phenoxyl radical': '[O]c1ccccc1',
  超氧自由基: '[O-][O]', 超氧根: '[O-][O]', 氢过氧自由基: 'O[O]', HO2: 'O[O]', 氢原子: '[H]', 氢自由基: '[H]', 氯自由基: '[Cl]', 硝酸根: '[O-][N+](=O)[O-]', 硫酸根: '[O-]S(=O)(=O)[O-]',
  乙醛酸: 'O=CC(=O)O', 'glyoxylic acid': 'O=CC(=O)O', 乙醛酸根: 'O=CC(=O)[O-]', 草酸: 'OC(=O)C(=O)O', 'oxalic acid': 'OC(=O)C(=O)O', 草酸根: '[O-]C(=O)C([O-])=O',
  乙醇酸: 'OCC(=O)O', 羟基乙酸: 'OCC(=O)O', 'glycolic acid': 'OCC(=O)O', 乳酸: 'CC(O)C(=O)O', 'lactic acid': 'CC(O)C(=O)O', 丙酮酸: 'CC(=O)C(=O)O', 'pyruvic acid': 'CC(=O)C(=O)O',
  丙二酸: 'OC(=O)CC(=O)O', 'malonic acid': 'OC(=O)CC(=O)O', 琥珀酸: 'OC(=O)CCC(=O)O', 丁二酸: 'OC(=O)CCC(=O)O', 马来酸: 'OC(=O)/C=C\\C(=O)O', 富马酸: 'OC(=O)/C=C/C(=O)O',
  柠檬酸: 'OC(=O)CC(O)(CC(=O)O)C(=O)O', 'citric acid': 'OC(=O)CC(O)(CC(=O)O)C(=O)O', 酒石酸: 'OC(C(O)C(=O)O)C(=O)O', 苹果酸: 'OC(CC(=O)O)C(=O)O', 甘醇酸: 'OCC(=O)O',
  乙二醛: 'O=CC=O', glyoxal: 'O=CC=O', 丙二醛: 'O=CCC=O', 甲醛水合物: 'OCO', 抗坏血酸: 'OC[C@H](O)[C@H]1OC(=O)C(O)=C1O', 维生素C: 'OC[C@H](O)[C@H]1OC(=O)C(O)=C1O',
  EDTA: 'OC(=O)CN(CCN(CC(=O)O)CC(=O)O)CC(=O)O', 乙二胺: 'NCCN', en: 'NCCN', 联吡啶: 'c1ccc(-c2ccccn2)nc1', bipy: 'c1ccc(-c2ccccn2)nc1', 邻菲罗啉: 'c1cnc2c(c1)ccc1cccnc12', phen: 'c1cnc2c(c1)ccc1cccnc12',
  乙酰丙酮: 'CC(=O)CC(C)=O', acac: 'CC(=O)CC(C)=O', '8-羟基喹啉': 'Oc1cccc2cccnc12', 硝基甲烷: 'C[N+](=O)[O-]', 甲酸甲酯: 'COC=O', 乙酸甲酯: 'COC(C)=O', 苯甲醇: 'OCc1ccccc1',
  'NH4+': '[NH4+]', 'OH-': '[OH-]', 'H3O+': '[OH3+]', 水合氢离子: '[OH3+]', 'NO3-': '[O-][N+](=O)[O-]', 'HCO3-': 'OC([O-])=O', 'CH3COO-': 'CC([O-])=O',
  碳酸根: '[O-]C([O-])=O', 碳酸氢根: 'OC([O-])=O', 醋酸根: 'CC([O-])=O', 乙酸根: 'CC([O-])=O', 氰根: '[C-]#N', 甲氧基自由基: 'C[O]', 叔丁醇: 'CC(C)(C)O', 异丙醇: 'CC(C)O', 正丁醇: 'CCCCO',
  对苯醌: 'O=C1C=CC(=O)C=C1', 苯醌: 'O=C1C=CC(=O)C=C1', 对苯二酚: 'Oc1ccc(O)cc1', 邻苯二酚: 'Oc1ccccc1O', 儿茶酚: 'Oc1ccccc1O', 双酚A: 'CC(C)(c1ccc(O)cc1)c1ccc(O)cc1', 'BPA': 'CC(C)(c1ccc(O)cc1)c1ccc(O)cc1',
  四环素: 'CN(C)[C@H]1[C@@H]2C[C@H]3C(=C(O)c4c(O)cccc4[C@@]3(C)O)C(=O)[C@]2(O)C(=O)C(C(N)=O)=C1O', 磺胺甲恶唑: 'Cc1cc(NS(=O)(=O)c2ccc(N)cc2)no1', 卡马西平: 'NC(=O)N1c2ccccc2C=Cc2ccccc21',
  环丙沙星: 'OC(=O)C1=CN(C2CC2)c2cc(N3CCNCC3)c(F)cc2C1=O', 双氯芬酸: 'OC(=O)Cc1ccccc1Nc1c(Cl)cccc1Cl', 甲基橙: 'CN(C)c1ccc(cc1)N=Nc1ccc(cc1)S(=O)(=O)[O-]', 亚甲基蓝: 'CN(C)c1ccc2nc3ccc(cc3[s+]c2c1)N(C)C',
  罗丹明B: 'CCN(CC)c1ccc2c(c1)[o+]c1cc(ccc1c2-c1ccccc1C(=O)O)N(CC)CC', 甲苯胺: 'Cc1ccccc1N', 硝基苯酚: 'Oc1ccc(cc1)[N+]([O-])=O', 对硝基苯酚: 'Oc1ccc(cc1)[N+]([O-])=O', 苯甲醛: 'O=Cc1ccccc1', 苄醇: 'OCc1ccccc1', 甲基自由基: '[CH3]', 乙二醇: 'OCCO', 甘油: 'OCC(O)CO', 苯甲酸: 'OC(=O)c1ccccc1', 硝基苯: 'O=[N+]([O-])c1ccccc1', 苯乙烯: 'C=Cc1ccccc1',
  富勒烯: 'c12c3c4c5c1c1c6c7c2c2c8c3c3c9c4c4c%10c5c5c1c1c6c6c%11c7c2c2c7c8c3c3c8c9c4c4c9c%10c5c5c1c1c6c6c%11c2c2c7c3c3c8c4c4c9c5c1c1c6c2c3c41',
};
export function lookupName(name) {
  let n = String(name || '').trim();
  if (!COMMON[n]) n = n.replace(/(分子|离子|的结构|结构)$/, '').trim() || n;
  if (COMMON[n]) return COMMON[n];
  const k = Object.keys(COMMON).find(x => x.toLowerCase() === n.toLowerCase());
  return k ? COMMON[k] : null;
}

let OCLready = null;
// SMILES → 3D 结构。返回 { structure, charge, multiplicity, warnings, energy }
export function moleculeFromSmiles(OCL, smiles, { seed = 7, optimize = true, title = null } = {}) {
  const warnings = [];
  let mol;
  try { mol = OCL.Molecule.fromSmiles(String(smiles).trim()); } catch (e) { throw new Error(`SMILES 无法解析：${smiles}（${e.message || e}）`); }
  if (mol.getAllAtoms() === 0) throw new Error('SMILES 为空');
  const gen = new OCL.ConformerGenerator(seed);
  let c = gen.getOneConformerAsMolecule(mol);
  if (!c) throw new Error('无法为该分子生成三维构象（可能含不常见的价态或金属配位），可以改用 XYZ 坐标');
  let energy = null;
  const n0 = c.getAllAtoms();
  const els = []; for (let i = 0; i < n0; i++) els.push(c.getAtomLabel(i));
  const hasMetal = els.some(e => isMetal(normalizeSymbol(e)));
  if (optimize) {
    try {
      const ff = new OCL.ForceFieldMMFF94(c, OCL.ForceFieldMMFF94.MMFF94SPLUS, {});
      ff.minimise({ maxIts: 4000, gradTol: 1e-4, funcTol: 1e-6 });
      energy = ff.getTotalEnergy();
    } catch (e) { warnings.push(hasMetal ? '含金属原子，MMFF94 力场不适用：几何只是粗略初猜，请先用 xTB（GFN2 或 GFN-FF）预优化' : '力场优化失败，几何为构象生成器的初始结构：' + (e.message || e)); }
  }
  const atoms = [];
  let charge = 0;
  for (let i = 0; i < c.getAllAtoms(); i++) {
    atoms.push({ el: normalizeSymbol(c.getAtomLabel(i)), x: c.getAtomX(i), y: c.getAtomY(i), z: c.getAtomZ(i) });
    charge += c.getAtomCharge(i);
  }
  let s = makeStructure(atoms, null, title || smiles);
  s = recenter(s);
  const ne = electronCount(s, charge);
  let mult = ne % 2 === 0 ? 1 : 2;
  // 自由基：openchemlib 的 radical 标记（32=双重态、48=三重态）
  let rad = 0; for (let i = 0; i < c.getAllAtoms(); i++) { const r = c.getAtomRadical?.(i) || 0; if (r === 32) rad += 1; if (r === 48 || r === 16) rad += 2; }
  if (rad) mult = rad + 1;
  if (/^O=O$|^\[O\]\[O\]$/.test(String(smiles).trim())) { mult = 3; warnings.push('O₂ 基态为三重态（多重度 3）'); }
  s.charge = charge; s.multiplicity = mult;
  if (closeContacts(s).length) warnings.push('存在过近的原子对，请检查结构');
  return { structure: s, charge, multiplicity: mult, warnings, energy, formula: formula(s), natoms: atoms.length };
}
export function recenter(s) {
  const c = centroid(s);
  const out = cloneStructure(s);
  out.atoms.forEach(a => { a.x -= c[0]; a.y -= c[1]; a.z -= c[2]; });
  return out;
}
export async function loadOCL(importer, registerUrl = null) {
  if (OCLready) return OCLready;
  OCLready = (async () => {
    const mod = await importer();
    const OCL = mod.default || mod;
    if (registerUrl) await OCL.Resources.registerFromUrl(registerUrl); else OCL.Resources.registerFromNodejs();
    return OCL;
  })();
  return OCLready;
}

// ---------- 结构编辑：AI 与界面共用 ----------
// 原子序号一律从 1 开始（与 GaussView / VESTA 显示一致）
// 也可写元素符号（"H" 全部氢）、范围 "3-8"、"adsorbate"（吸附分子）、"dopant"（掺杂原子）
const idx = (s, list) => {
  if (list === 'all' || list == null) return s.atoms.map((_, i) => i);
  if (list === 'adsorbate') { const a = adsorbateAtoms(s); if (!a.length) throw new Error('没有找到吸附分子（含 C / H 的分子片段）：请用原子序号指定'); return a; }
  if (list === 'dopant') { const d = s.meta?.dopants || []; if (!d.length) throw new Error('这个结构没有记录掺杂原子：请用原子序号或元素指定'); return [...d]; }
  const out = [];
  for (const v of [].concat(list)) {
    if (typeof v === 'string' && /^\d+-\d+$/.test(v)) { const [a, b] = v.split('-').map(Number); for (let k = a; k <= b; k++) out.push(k - 1); }
    else if (typeof v === 'string' && /^[A-Z][a-z]?$/.test(v)) s.atoms.forEach((a, i) => { if (a.el === v) out.push(i); });
    else out.push(Math.round(+v) - 1);
  }
  for (const i of out) if (!(i >= 0 && i < s.atoms.length)) throw new Error(`原子序号 ${i + 1} 超出范围（共 ${s.atoms.length} 个原子，序号从 1 开始）`);
  return [...new Set(out)];
};
// 编辑操作说明：AI 对话的 edit_structure 与“新建结构 → AI 修改”共用
export const EDIT_OPS_DOC = '操作 ops 是数组，每项如：{"op":"delete","atoms":[3,4]}、{"op":"replace","atoms":[1],"element":"N"}、'
  + '{"op":"dope","element":"Cu","host":"Co","count":1}（表面掺杂：顶层离中心最近的 host 换成 element，多个时彼此分散；host 不写时金属换金属、非金属换非金属）、'
  + '{"op":"place_on","atoms":"adsorbate","target":"dopant","height":2.0}（把吸附分子整体移到目标原子正上方，target 可写 "dopant"、元素符号如 "Cu" 或原子序号，保持分子取向）、'
  + '{"op":"add","element":"H","near":2,"distance":1.0,"direction":[0,0,1]}、{"op":"translate","atoms":"all","vector":[0,0,1]}、{"op":"rotate","atoms":[5,6],"axis":[0,0,1],"angle":90}、'
  + '{"op":"set_distance","atom1":1,"atom2":2,"distance":1.5}、{"op":"set_position","atom":3,"position":[0,0,1.2]}、{"op":"supercell","size":[2,2,1]}、{"op":"vacuum","value":15}、{"op":"fix_bottom","layers":2}、{"op":"box","size":15}、'
  + '{"op":"set_charge","value":-1}、{"op":"set_multiplicity","value":2}、{"op":"clean_clusters"}（多分子体系刚体整理：消除重叠、形成氢键）。'
  + 'atoms 也可写元素符号（如 "H" 表示全部氢）、"3-8"、"adsorbate"（吸附分子）或 "dopant"（掺杂原子）';
function rotate(p, axis, deg, center) {
  const k = scale(axis, 1 / norm(axis)), t = deg * Math.PI / 180, v = sub(p, center);
  const r = add(add(scale(v, Math.cos(t)), scale(cross(k, v), Math.sin(t))), scale(k, dot(k, v) * (1 - Math.cos(t))));
  return add(r, center);
}
export function applyEdits(structure, ops = []) {
  let s = cloneStructure(structure);
  const log = [];
  for (const op of ops) {
    const P = (a) => [a.x, a.y, a.z];
    const setP = (a, p) => { a.x = p[0]; a.y = p[1]; a.z = p[2]; };
    switch (op.op) {
      case 'delete': { const ids = new Set(idx(s, op.atoms)); s.atoms = s.atoms.filter((_, i) => !ids.has(i)); if (s.meta) { delete s.meta.adsorbate; delete s.meta.dopants; } log.push(`删除 ${ids.size} 个原子`); break; }
      case 'dope': {     // 表面掺杂：顶层宿主原子换成 element（不需要知道原子序号）
        if (!s.lattice) throw new Error('dope 只用于周期性表面结构；分子请用 replace');
        const r = dopeSurface(s, { element: op.element, host: op.host || null, count: op.count || 1, exclude: adsorbateAtoms(s) });
        s = r.structure;
        log.push(`顶层 ${r.candidates} 个 ${r.host} 中${r.atoms.length === 1 ? '离中心最近的 1 个' : `彼此分散的 ${r.atoms.length} 个`}换成 ${r.element}（原子 ${r.atoms.map(i => i + 1).join('、')}）`);
        if (r.warning) log.push('⚠ ' + r.warning);
        break;
      }
      case 'place_on': {     // 把一组原子（默认吸附分子）整体平移到目标原子正上方，锚点距目标 height Å，保持分子取向
        const grp = idx(s, op.atoms ?? 'adsorbate');
        const inG = new Set(grp);
        let t;
        if (op.target === 'dopant') t = (s.meta?.dopants || [])[0];
        else if (typeof op.target === 'string' && /^[A-Z][a-z]?$/.test(op.target)) t = surfaceSites(s, op.target, { exclude: grp })[0];
        else t = Math.round(+op.target) - 1;
        if (!(t >= 0 && t < s.atoms.length) || inG.has(t)) throw new Error(`place_on 的目标原子 ${op.target} 不存在（可写原子序号、元素符号或 "dopant"）`);
        const ai = op.anchor != null ? grp.indexOf(Math.round(+op.anchor) - 1) : autoAnchor({ atoms: grp.map(i => s.atoms[i]) }).i;
        if (ai < 0) throw new Error('anchor 必须是这组原子中的一个');
        const anc = s.atoms[grp[ai]], tg = s.atoms[t], hgt = +(op.height ?? 2.0);
        const v = [tg.x - anc.x, tg.y - anc.y, tg.z + hgt - anc.z];
        grp.forEach(i => setP(s.atoms[i], add(P(s.atoms[i]), v)));
        log.push(`${grp.length} 个原子移到 ${tg.el}${t + 1} 正上方（锚点 ${anc.el}${grp[ai] + 1}，高度 ${hgt.toFixed(2)} Å）`);
        break;
      }
      case 'replace': { const ids = idx(s, op.atoms); const el = normalizeSymbol(op.element); if (!Z(el)) throw new Error('未知元素 ' + op.element); ids.forEach(i => { s.atoms[i].el = el; }); log.push(`${ids.length} 个原子替换为 ${el}`); break; }
      case 'add': {
        const el = normalizeSymbol(op.element); if (!Z(el)) throw new Error('未知元素 ' + op.element);
        let p = op.position;
        if (!p && op.near != null) {
          const [i] = idx(s, [op.near]); const a = s.atoms[i];
          const dir = op.direction ? scale(op.direction, 1 / norm(op.direction)) : [0, 0, 1];
          p = add(P(a), scale(dir, +op.distance || 1.5));
        }
        if (!p) throw new Error('add 需要 position 或 near + distance');
        s.atoms.push({ el, x: +p[0], y: +p[1], z: +p[2], fix: s.lattice ? [false, false, false] : undefined }); log.push(`添加 ${el}`); break;
      }
      case 'translate': { const ids = idx(s, op.atoms); const v = op.vector.map(Number); ids.forEach(i => setP(s.atoms[i], add(P(s.atoms[i]), v))); log.push(`平移 ${ids.length} 个原子 (${v.join(', ')}) Å`); break; }
      case 'rotate': {
        const ids = idx(s, op.atoms); const center = op.center ? (Array.isArray(op.center) ? op.center : P(s.atoms[idx(s, [op.center])[0]])) : centroid({ atoms: ids.map(i => s.atoms[i]) });
        ids.forEach(i => setP(s.atoms[i], rotate(P(s.atoms[i]), op.axis || [0, 0, 1], +op.angle || 0, center))); log.push(`绕 (${(op.axis || [0, 0, 1]).join(',')}) 旋转 ${op.angle}°`); break;
      }
      case 'set_distance': {
        const [i, j] = idx(s, [op.atom1, op.atom2]);
        const move = op.move_group ? idx(s, op.move_group) : [j];
        const a = P(s.atoms[i]), b = P(s.atoms[j]); const d = norm(sub(b, a));
        const sh = scale(sub(b, a), (+op.distance - d) / d);
        move.forEach(k => setP(s.atoms[k], add(P(s.atoms[k]), sh))); log.push(`原子 ${op.atom1}-${op.atom2} 距离 ${d.toFixed(3)} → ${(+op.distance).toFixed(3)} Å`); break;
      }
      case 'center': { s = s.lattice ? s : recenter(s); log.push('居中'); break; }
      case 'box': { s = boxMolecule(s, +op.size || 15); log.push(`放入 ${op.size || 15} Å 盒子`); break; }
      case 'supercell': { const [a, b, c] = op.size || [2, 2, 1]; s = supercell(s, a, b, c); log.push(`扩胞 ${a}×${b}×${c}`); break; }
      case 'vacuum': { s = setVacuum(s, +op.value || 15); log.push(`真空层 ${op.value} Å`); break; }
      case 'fix_bottom': { s = fixBottom(s, { layers: +op.layers || 2 }).structure; log.push(`固定底部 ${op.layers} 层`); break; }
      case 'fix': { const ids = new Set(idx(s, op.atoms)); s.atoms.forEach((a, i) => { if (ids.has(i)) a.fix = [true, true, true]; else if (!a.fix) a.fix = [false, false, false]; }); log.push(`固定 ${ids.size} 个原子`); break; }
      case 'unfix': { const ids = op.atoms ? new Set(idx(s, op.atoms)) : null; s.atoms.forEach((a, i) => { if (!ids || ids.has(i)) a.fix = [false, false, false]; }); log.push(ids ? `取消固定 ${ids.size} 个原子` : '取消全部固定'); break; }
      case 'set_position': { const [i] = idx(s, op.atoms || [op.atom]); if (i == null) throw new Error('set_position 需要 atom'); setP(s.atoms[i], op.position.map(Number)); log.push(`原子 ${i + 1} 坐标改为 (${op.position.map(v => (+v).toFixed(4)).join(', ')})`); break; }
      case 'clean_clusters': { const q = s.charge, mu = s.multiplicity; const r = cleanClusters(s, { iters: +op.iters || 6000 }); s = r.structure; s.charge = q; s.multiplicity = mu; log.push(r.fragments > 1 ? `整理多分子体系（${r.fragments} 个分子，刚体移动，消除重叠、形成氢键）` : '⚠ 只有一个分子，不需要整理'); break; }
      case 'set_charge': { s.charge = +op.value; log.push(`电荷 ${op.value}`); break; }
      case 'set_multiplicity': { s.multiplicity = +op.value; log.push(`多重度 ${op.value}`); break; }
      case 'set_title': { s.title = String(op.value || ''); break; }
      default: throw new Error(`未知编辑操作 ${op.op}（可用：delete, replace, dope, place_on, add, translate, rotate, set_distance, set_position, center, box, supercell, vacuum, fix_bottom, fix, unfix, set_charge, set_multiplicity）`);
    }
  }
  const cc = closeContacts(s);
  if (cc.length) log.push(`⚠ 有 ${cc.length} 对原子距离过近（如 ${cc[0].i + 1}-${cc[0].j + 1}: ${cc[0].d.toFixed(2)} Å）`);
  return { structure: s, log };
}
