// VASP：INCAR/KPOINTS/POSCAR 生成、POTCAR 拼接方案、输入校验、OSZICAR/OUTCAR/DOSCAR 解析、报错诊断
// 注意：本模块永远不读取或输出任何 POTCAR 内容，只处理元素名与（由远端 grep 得到的）ENMAX 数值。
import { writePOSCAR, parsePOSCAR, reciprocal, norm, fixBottom, closeContacts, elementCounts, latticeParams, formula, cloneStructure } from './structure.js';
import { VASP_FUNCTIONALS, vaspFunctionalOf } from './catalog.js';
import { VASP_RECOMMENDED_POTCAR, isTransitionMetal, isLanthanide, isMetal, Z } from './elements.js';
import { toAscii } from './ascii.js';
import { systemOf, systemLabel, defaultKspacing, defaultSmearing, nonmetalFragments } from './system.js';
import { initialMagnetism, afmPattern, frozen4f } from './spin.js';
import { irreducibleMesh, latticeType, primitiveCell } from './symmetry.js';
import { shellPath, TOKEN } from './shell.js';
// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');

export const TASKS = {
  relax: { label: '结构弛豫（含晶胞）' },
  'relax-fixcell': { label: '结构弛豫（固定晶胞，表面/吸附）' },
  static: { label: '静态自洽（单点）' },
  dos: { label: '态密度 DOS' },
  band: { label: '能带' },
  aimd: { label: '从头算分子动力学 AIMD（NVT）' },
  freq: { label: '振动频率（有限差分）' },
};

// 已知 INCAR 标签（用于拼写检查）
const KNOWN_TAGS = new Set(('SYSTEM ISTART ICHARG ENCUT ENAUG PREC ALGO NELM NELMIN NELMDL EDIFF EDIFFG NSW IBRION ISIF POTIM ' +
  'ISMEAR SIGMA ISPIN MAGMOM LORBIT NEDOS EMIN EMAX LWAVE LCHARG LVTOT LVHAR LAECHG LELF LREAL NCORE NPAR KPAR LPLANE ' +
  'GGA METAGGA IVDW VDW_S6 VDW_SR LDAU LDAUTYPE LDAUL LDAUU LDAUJ LDAUPRINT LMAXMIX LASPH ADDGRID SYMPREC ISYM ' +
  'NBANDS NELECT LDIPOL IDIPOL DIPOL EFIELD LSORBIT SAXIS LNONCOLLINEAR NUPDOWN AMIX BMIX AMIX_MAG BMIX_MAG AMIN ' +
  'IMIX MAXMIX WEIMIN TEBEG TEEND SMASS MDALGO ANDERSEN_PROB LANGEVIN_GAMMA LANGEVIN_GAMMA_L PMASS NBLOCK KBLOCK ' +
  'NFREE IALGO LHFCALC HFSCREEN AEXX AGGAX AGGAC ALDAC TIME LMAXPAW LMAXTAU LMIXTAU KSPACING KGAMMA ISTART ' +
  'IMAGES SPRING LCLIMB ICHAIN IOPT LOPTICS CSHIFT LEPSILON LRPA LCALCEPS LPEAD NOMEGA ALGO LSUBROT NWRITE ' +
  'LVDW LUSE_VDW BPARAM CPARAM PRECFOCK NKRED AGGAC PARAM1 PARAM2 ZAB_VDW LORBMOM LMAXMP2 ENCUTGW NBANDSGW LSCALU NSIM LSCALAPACK ' +
  'ML_LMLFF ML_MODE ML_ISTART LSOL EB_K TAU LAMBDA_D_K NC_K SIGMA_K LREAL_COMPAT IWAVPR ROPT GGA_COMPAT ' +
  'LMONO LDIPOL LKPOINTS_OPT VOSKOWN APACO NPACO LBLUEOUT NGX NGY NGZ NGXF NGYF NGZF RWIGS POMASS ZVAL ' +
  'MAGMOM M_CONSTR LAMBDA I_CONSTRAINED_M IBRION ISTART INIWAV').split(/\s+/));

export const AIMD_DEFAULTS = { temperature: 300, steps: 5000, ps: null, potim: null, thermostat: 'nose' };
// AIMD 的步长、步数与总时长：步长不填时含 H 取 0.5 fs、否则 1 fs；给了总时长（ps）就按最终的步长换算步数
export function aimdPlan(structure, aimd = {}) {
  const potim = +aimd.potim || (structure?.atoms.some(a => a.el === 'H') ? 0.5 : 1), steps = +aimd.ps ? Math.ceil(+aimd.ps * 1000 / potim) : +aimd.steps || AIMD_DEFAULTS.steps;
  return { potim, steps, ps: +(steps * potim / 1000).toPrecision(6) };
}

function fmtNum(v) { return typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(+v.toPrecision(8))) : String(v); }

// MAGMOM 紧凑写法 "4*4.0 12*0.6"
export function compactList(values) {
  const out = []; let i = 0;
  while (i < values.length) {
    let j = i; while (j + 1 < values.length && values[j + 1] === values[i]) j++;
    const n = j - i + 1; out.push(n > 1 ? `${n}*${fmtNum(values[i])}` : fmtNum(values[i])); i = j + 1;
  }
  return out.join(' ');
}
export function expandList(str) {
  const out = [];
  for (const t of String(str).trim().split(/\s+/)) {
    const m = t.match(/^(\d+)\*(.+)$/);
    if (m) for (let k = 0; k < +m[1]; k++) out.push(+m[2]); else if (t) out.push(+t);
  }
  return out;
}

// KPOINTS：按 k 间距（Å⁻¹，含 2π）自动生成 Gamma 中心网格；有真空的方向只取 1 个 k 点
export function autoKmesh(lattice, kspacing = 0.25, { vacuum = [], gammaOnly = false } = {}) {
  if (gammaOnly) return [1, 1, 1];
  return reciprocal(lattice).map((v, i) => (vacuum[i] ? 1 : Math.max(1, Math.ceil(norm(v) / kspacing - 1e-6))));
}
export function buildKPOINTS(mesh, { comment = 'Automatic mesh', gamma = true } = {}) {
  return `${comment}\n0\n${gamma ? 'Gamma' : 'Monkhorst-Pack'}\n  ${mesh.join('  ')}\n  0  0  0\n`;
}
// 能带路径：常见晶系的简化高对称路径（复杂晶系请用 seekpath/VASPKIT 生成）
export const BAND_PATHS = {
  fcc: [['Γ', [0, 0, 0]], ['X', [0.5, 0, 0.5]], ['W', [0.5, 0.25, 0.75]], ['K', [0.375, 0.375, 0.75]], ['Γ', [0, 0, 0]], ['L', [0.5, 0.5, 0.5]]],
  bcc: [['Γ', [0, 0, 0]], ['H', [0.5, -0.5, 0.5]], ['N', [0, 0, 0.5]], ['Γ', [0, 0, 0]], ['P', [0.25, 0.25, 0.25]]],
  sc: [['Γ', [0, 0, 0]], ['X', [0, 0.5, 0]], ['M', [0.5, 0.5, 0]], ['Γ', [0, 0, 0]], ['R', [0.5, 0.5, 0.5]]],
  hex: [['Γ', [0, 0, 0]], ['M', [0.5, 0, 0]], ['K', [1 / 3, 1 / 3, 0]], ['Γ', [0, 0, 0]], ['A', [0, 0, 0.5]]],
  hex2d: [['Γ', [0, 0, 0]], ['M', [0.5, 0, 0]], ['K', [1 / 3, 1 / 3, 0]], ['Γ', [0, 0, 0]]],
};
export function buildBandKPOINTS(pathKey = 'fcc', npts = 40) {
  const p = BAND_PATHS[pathKey] || BAND_PATHS.fcc;
  const L = [`Band path (${pathKey}) - check the high-symmetry points for your cell`, String(npts), 'Line-mode', 'Reciprocal'];
  for (let i = 0; i < p.length - 1; i++) {
    const [a, ka] = p[i], [b, kb] = p[i + 1];
    L.push(`  ${ka.map(v => v.toFixed(6)).join('  ')}  ! ${a === 'Γ' ? 'GAMMA' : a}`, `  ${kb.map(v => v.toFixed(6)).join('  ')}  ! ${b === 'Γ' ? 'GAMMA' : b}`, '');
  }
  return L.join('\n');
}
// 杂化 / meta-GGA 能带：不能读 CHGCAR 非自洽计算，要在自洽网格（带权重）后面附上权重为 0 的路径点（VASP 5 / 6 都支持）
export function buildZeroWeightKPOINTS(structure, mesh, pathKey, { npts = 20, tags = null } = {}) {
  const grid = irreducibleMesh(structure, mesh, { tags }), p = BAND_PATHS[pathKey] || BAND_PATHS.fcc, path = [];
  for (let i = 0; i < p.length - 1; i++) for (let j = i ? 1 : 0; j < npts; j++) {
    const t = j / (npts - 1), [a, ka] = p[i], [b, kb] = p[i + 1], name = j === 0 ? a : j === npts - 1 ? b : '';
    path.push({ k: ka.map((v, x) => v + t * (kb[x] - v)), name: name === 'Γ' ? 'GAMMA' : name });
  }
  const row = (k, w, c = '') => `  ${k.map(v => v.toFixed(8).padStart(12)).join('')}  ${String(w).padStart(4)}${c ? '  ! ' + c : ''}`;
  return [`SCF mesh ${mesh.join('x')} (${grid.length} k-points) + band path (${pathKey}) with zero weight`, String(grid.length + path.length), 'Reciprocal',
    ...grid.map(g => row(g.k, g.w)), ...path.map(g => row(g.k, 0, g.name))].join('\n') + '\n';
}
// 这个晶胞该用哪条内置路径；没有合适的返回 null
export function bandPathFor(structure, sys = systemOf(structure)) {
  const t = latticeType(structure.lattice);
  if (t === 'hex') return sys.vacuum[2] ? 'hex2d' : 'hex';
  return t && !sys.vacuum.some(Boolean) ? t : null;
}

// 这个泛函算 DOS / 能带时要不要自洽计算（不能 ICHARG = 11）
const needsScf = (gga) => !!VASP_FUNCTIONALS[gga]?.scf;
// D3 是否有依据：泛函有 VASP 内置阻尼参数，或用户自己写了参数
const hasD3 = (gga, extra = {}) => !VASP_FUNCTIONALS[gga] || VASP_FUNCTIONALS[gga].d3 || ['VDW_S8', 'VDW_A1', 'VDW_SR'].some(k => k in extra);

// 生成 INCAR（返回对象 + 文本）
export function buildINCAR(structure, opts = {}) {
  const o = {
    task: 'relax', encut: null, enmaxMax: null, prec: 'Accurate', ediff: 1e-5, ediffg: -0.02, ispin: 'auto', magmom: null,
    ivdw: 0, gga: 'PE', ldau: null, ncore: null, kpar: null, dipole: 'auto', smearing: 'auto', sigma: null, lreal: 'auto',
    aimd: { ...AIMD_DEFAULTS }, nsw: null, aiGenerated: false, source: '', title: '', system: null, potcarMap: null, extra: {}, ...opts,
  };
  const { order, cnt } = elementCounts(structure);
  const sys = o.system || systemOf(structure);
  const potcar = Object.fromEntries(order.map(e => [e, o.potcarMap?.[e] || VASP_RECOMMENDED_POTCAR[e] || e]));
  const hasTM = order.some(e => isTransitionMetal(e) || isLanthanide(e));
  const tags = {};
  const comments = {};
  const notes = [];
  tags.SYSTEM = o.title || order.map(e => e + cnt[e]).join('');
  tags.PREC = o.prec;
  // ENCUT：显式 > 1.3×ENMAX（变胞）> max(ENMAX) > 默认 520（所有任务统一：截断能不同的总能量不能相减）
  if (o.encut) tags.ENCUT = o.encut;
  else if (o.enmaxMax) tags.ENCUT = Math.ceil((o.task === 'relax' ? 1.3 : 1.0) * o.enmaxMax / 10) * 10;
  else { tags.ENCUT = 520; comments.ENCUT = 'ENMAX unknown here; checked against POTCAR on the cluster before submission'; }
  tags.EDIFF = o.ediff;
  tags.ALGO = o.task === 'aimd' ? 'Fast' : 'Normal';
  tags.NELM = 120;
  // 泛函：GGA / meta-GGA / 杂化 / 非局域 vdW 各写自己的一组标签（catalog.js 的 VASP_FUNCTIONALS）；不认识的值原样写进 GGA
  const fn = VASP_FUNCTIONALS[o.gga];
  if (fn) { for (const [k, v] of Object.entries(fn.tags)) if (v != null) tags[k] = v; if (fn.note) comments[fn.tags.METAGGA ? 'METAGGA' : fn.tags.LHFCALC ? 'LHFCALC' : 'GGA'] = fn.note; }
  else tags.GGA = o.gga;
  if (fn?.hybrid && o.task === 'aimd') comments.LHFCALC = 'hybrid AIMD is extremely expensive';
  // 展宽
  const isMD = o.task === 'aimd';
  const scf = needsScf(o.gga);
  if (o.smearing === 'auto') {
    if (o.task === 'dos' && !scf && !sys.molecule) tags.ISMEAR = -5;
    else {
      const d = scf && ['dos', 'band'].includes(o.task) ? { ISMEAR: 0, SIGMA: 0.05 } : defaultSmearing(sys);
      tags.ISMEAR = d.ISMEAR; tags.SIGMA = o.sigma ?? d.SIGMA;
      if (d.ISMEAR > 0) comments.ISMEAR = 'metallic system: Methfessel-Paxton';
    }
  } else { tags.ISMEAR = +o.smearing; if (tags.ISMEAR !== -5) tags.SIGMA = o.sigma ?? 0.05; }
  // 自旋：3d 金属、有未配对 4f / 5f 电子的元素、开壳层分子与自由基自动打开；Pt、Pd、Au 等 4d/5d 金属默认不开
  const mag = initialMagnetism(structure, sys, potcar);
  const ispin = o.ispin === 'auto' ? (mag.needed ? 2 : 1) : +o.ispin;
  if (o.ispin === 'auto' && mag.needed) comments.ISPIN = `${mag.why}: spin-polarized; MAGMOM is an initial guess`;
  tags.ISPIN = ispin;
  if (ispin === 2) {
    let m = o.magmom ? (Array.isArray(o.magmom) ? o.magmom : expandList(o.magmom)) : null;
    if (!m) {
      m = mag.magmom;
      const afm = isMD ? null : afmPattern(structure);
      if (afm?.signs) {
        m = m.map((v, i) => (afm.signs[i] ? v * afm.signs[i] : 0));
        notes.push({ level: 'info', file: 'INCAR', msg: `${afm.name} 的基态是反铁磁：MAGMOM 已按反铁磁排列写好（${afm.el} 的磁矩一半向上、一半向下）` });
      } else if (afm) {
        notes.push({ level: 'warning', file: 'INCAR', msg: `${afm.name} 的基态是反铁磁，现在的 MAGMOM 是铁磁排列，能量会偏高`, fix: afm.manual ? '查文献确认磁结构，手动修改 MAGMOM 的正负号，再比较能量' : '这个晶胞放不下反铁磁排列：先扩胞（通常 2×2×2），软件会自动写好反铁磁的 MAGMOM' });
      }
      m = sortByElement(structure, m);
    }
    tags.MAGMOM = compactList(m);
  }
  // 任务
  switch (o.task) {
    case 'relax': Object.assign(tags, { IBRION: 2, ISIF: 3, NSW: o.nsw ?? 300, EDIFFG: o.ediffg }); break;
    case 'relax-fixcell': Object.assign(tags, { IBRION: 2, ISIF: 2, NSW: o.nsw ?? 300, EDIFFG: o.ediffg }); break;
    // 静态自洽留下 CHGCAR（给 DOS / 能带）和 WAVECAR（给杂化泛函续算）
    case 'static': Object.assign(tags, { IBRION: -1, NSW: 0, LCHARG: '.TRUE.', LWAVE: '.TRUE.' }); break;
    case 'dos': Object.assign(tags, { IBRION: -1, NSW: 0, ...(scf ? {} : { ICHARG: 11 }), LORBIT: 11, NEDOS: 3001, LCHARG: '.FALSE.' }); break;
    case 'band': Object.assign(tags, { IBRION: -1, NSW: 0, ...(scf ? {} : { ICHARG: 11 }), LORBIT: 11, ISMEAR: 0, SIGMA: 0.05, LCHARG: '.FALSE.' }); break;
    case 'freq': Object.assign(tags, { IBRION: 5, NFREE: 2, POTIM: 0.015, NSW: 1, EDIFF: 1e-8, ISYM: 0 }); break;
    case 'aimd': {
      const a = { ...AIMD_DEFAULTS, ...(o.aimd || {}) };
      const { potim, steps, ps } = aimdPlan(structure, a);
      notes.push({ level: 'info', file: 'INCAR', msg: `AIMD：${steps} 步 × ${potim} fs = ${ps} ps` });
      Object.assign(tags, { IBRION: 0, NSW: steps, POTIM: potim, TEBEG: a.temperature, TEEND: a.temperature, ISYM: 0, NBLOCK: 1, KBLOCK: 50,
        MDALGO: a.thermostat === 'andersen' ? 1 : a.thermostat === 'langevin' ? 3 : 2, PREC: 'Normal', EDIFF: 1e-5, LCHARG: '.FALSE.' });
      if (a.thermostat === 'nose' || !a.thermostat) tags.SMASS = 0;
      if (a.thermostat === 'andersen') tags.ANDERSEN_PROB = 0.1;
      if (a.thermostat === 'langevin') tags.LANGEVIN_GAMMA = order.map(() => 10).join(' ');
      if (order.includes('H') && potim > 0.5) comments.POTIM = 'H present: POTIM <= 0.5 fs recommended';
      break;
    }
  }
  if (!('LWAVE' in tags)) tags.LWAVE = '.FALSE.';
  if (!('LCHARG' in tags)) tags.LCHARG = o.task === 'static' ? '.TRUE.' : '.FALSE.';
  tags.LREAL = o.lreal === 'auto' ? (structure.atoms.length > 30 && o.task !== 'freq' ? 'Auto' : '.FALSE.') : o.lreal;
  if (hasTM) { tags.LASPH = '.TRUE.'; }
  // 非局域 vdW 泛函（optB86b-vdW、SCAN+rVV10…）已含色散，不再加 IVDW
  const d3 = [11, 12].includes(+o.ivdw);
  if (d3 && !fn?.vdw && !hasD3(o.gga, o.extra)) notes.push({ level: 'info', file: 'INCAR', msg: `没有加色散修正：VASP 没有 ${fn.label} 的 D3 参数`, fix: '需要色散时换用 PBE / RPBE / PBEsol / SCAN + D3，或在“其他标签”里给出有文献依据的 VDW_S8、VDW_A1、VDW_A2' });
  else if (o.ivdw && !fn?.vdw) { tags.IVDW = +o.ivdw; comments.IVDW = ({ 1: 'DFT-D2', 11: 'DFT-D3(zero)', 12: 'DFT-D3(BJ)', 13: 'DFT-D4', 20: 'TS', 21: 'TS + iterative Hirshfeld', 202: 'MBD', 4: 'dDsC' })[+o.ivdw] || ''; }
  if ((o.dipole === 'auto' && sys.slab && sys.vacuum[2] && !isMD) || o.dipole === true) { tags.LDIPOL = '.TRUE.'; tags.IDIPOL = 3; comments.LDIPOL = 'dipole correction along c for slabs'; }
  if (o.ldau && o.ldau.enabled) {
    Object.assign(tags, ldauTags(order, o.ldau.U));
    for (const e of Object.keys(o.ldau.U || {})) if (!order.includes(e)) notes.push({ level: 'error', file: 'INCAR', msg: `给 ${e} 设置了 U 值，但结构里没有 ${e}（有 ${order.join('、')}），这个设置不会起作用`, fix: '检查 DFT+U 里的元素符号' });
  } else if (order.includes('O') && !fn?.hybrid) {
    const u = order.filter(e => HUBBARD.has(e));
    if (u.length) notes.push({ level: 'info', file: 'INCAR', msg: `含 ${u.join('、')} 的氧化物：普通 GGA 常低估带隙和局域磁矩，考虑是否需要 DFT+U`, fix: 'U 值与性质有关，请查文献后填在“DFT+U”，同一项目保持一致' });
  }
  if (o.ncore) tags.NCORE = o.ncore;
  if (o.kpar) tags.KPAR = o.kpar;
  Object.assign(tags, o.extra || {});
  if ('LDAUL' in tags) notes.push(...frozenIssues(tags, order, order.map(e => potcar[e])));
  return { tags, comments, notes, system: sys, text: incarText(tags, comments, o) };
}
// DFT+U（Dudarev）：species 为 POSCAR 的元素分段，U = { 元素: eV }
export function ldauTags(species, U = {}) {
  const f = (e) => isLanthanide(e) || Z(e) >= 89;
  return { LDAU: '.TRUE.', LDAUTYPE: 2, LDAUL: species.map(e => (U[e] ? (f(e) ? 3 : isMetal(e) ? 2 : 1) : -1)).join(' '), LDAUU: species.map(e => U[e] ?? 0).join(' '),
    LDAUJ: species.map(() => 0).join(' '), LMAXMIX: species.some(f) ? 6 : 4 };
}
// 氧化物里常需要 +U 的元素
const HUBBARD = new Set(['V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Ce', 'Pr', 'Nd', 'Sm', 'Eu', 'Tb', 'U']);
// 写 POSCAR 时同种元素排在一起：每个原子的数值按同样的顺序重排
function sortByElement(structure, values) {
  const { order } = elementCounts(structure);
  return order.flatMap(e => values.filter((_, i) => structure.atoms[i].el === e));
}
// 4f 冻结在芯里的赝势不能给 4f 加 U。order、names：POTCAR 逐段的元素与赝势名
export function frozenIssues(tags, order, names) {
  const L = String(tags.LDAUL || '').trim().split(/\s+/);
  return order.flatMap((e, i) => (L[i] === '3' && frozen4f(e, names[i]) ? [{ level: 'error', file: 'INCAR', msg: `${e} 用的赝势 ${names[i]} 把 4f 电子冻结在芯里，不能再给 4f 加 U（LDAUL = 3）`, fix: `在“设置 → VASP POTCAR”里把 ${e} 改成含 4f 价电子的 ${e}，或去掉 ${e} 的 U` }] : []));
}
export function incarText(tags, comments = {}, o = {}) {
  const L = [];
  if (o.aiGenerated) L.push(`# [AI-generated] ${o.source ? 'source: ' + toAscii(o.source, 'AI assistant') + ' - ' : ''}please review before submitting`);
  const groups = [
    ['# Basic', ['SYSTEM', 'PREC', 'ENCUT', 'EDIFF', 'ALGO', 'NELM', 'GGA', 'METAGGA', 'LREAL', 'LASPH']],
    ['# Hybrid functional', ['LHFCALC', 'HFSCREEN', 'TIME', 'PRECFOCK']],
    ['# Nonlocal vdW functional', ['LUSE_VDW', 'BPARAM', 'PARAM1', 'PARAM2', 'ZAB_VDW', 'AGGAC']],
    ['# Electronic structure and smearing', ['ISMEAR', 'SIGMA', 'ISPIN', 'MAGMOM', 'ICHARG', 'LORBIT', 'NEDOS']],
    ['# Ionic relaxation', ['IBRION', 'ISIF', 'NSW', 'EDIFFG', 'POTIM', 'NFREE', 'ISYM']],
    ['# Molecular dynamics', ['MDALGO', 'TEBEG', 'TEEND', 'SMASS', 'ANDERSEN_PROB', 'LANGEVIN_GAMMA', 'NBLOCK', 'KBLOCK']],
    ['# Corrections', ['IVDW', 'LDIPOL', 'IDIPOL', 'LDAU', 'LDAUTYPE', 'LDAUL', 'LDAUU', 'LDAUJ', 'LMAXMIX']],
    ['# Output and parallelization', ['LWAVE', 'LCHARG', 'NCORE', 'KPAR']],
  ];
  const used = new Set();
  for (const [h, keys] of groups) {
    const present = keys.filter(k => k in tags);
    if (!present.length) continue;
    L.push(h);
    for (const k of present) { used.add(k); L.push(line(k, tags[k], comments[k])); }
  }
  const rest = Object.keys(tags).filter(k => !used.has(k));
  if (rest.length) { L.push('# Other'); for (const k of rest) L.push(line(k, tags[k], comments[k])); }
  return L.join('\n') + '\n';
}
function line(k, v, c) {
  let val = typeof v === 'number' && !Number.isInteger(v) && Math.abs(v) < 1e-3 ? v.toExponential(0).replace('e', 'E') : fmtNum(v);
  return `${k.padEnd(9)} = ${val}${c ? '    ! ' + c : ''}`;
}

export function parseINCAR(text) {
  text = toLF(text);
  const tags = {}; const lines = {};
  text.replace(/\r/g, '').split('\n').forEach((raw, idx) => {
    const body = raw.replace(/[#!].*$/, '');
    for (const part of body.split(';')) {
      const m = part.match(/^\s*([A-Za-z_0-9]+)\s*=\s*(.*?)\s*$/);
      if (m) { tags[m[1].toUpperCase()] = m[2]; lines[m[1].toUpperCase()] = idx + 1; }
    }
  });
  return { tags, lines };
}

// POTCAR 拼接方案：只生成远端命令，不接触内容。species 为 POSCAR 的元素分段（同种元素分成两段时，POTCAR 也要两段）
export function potcarPlan(species, { root = '$HOME/potpaw_PBE', map = {} } = {}) {
  const names = species.map(e => map?.[e] || VASP_RECOMMENDED_POTCAR[e] || e);
  const bad = [...species.filter(e => !Z(e)), ...names.filter(n => !TOKEN.test(n))];
  if (bad.length) throw new Error(`POTCAR 名称“${bad[0]}”不合法：元素要用元素符号，赝势名只能用字母、数字、. _ -`);
  const lib = shellPath(String(root || '').trim() || '$HOME/potpaw_PBE', 'POTCAR 库路径');
  const files = names.map(n => `${lib}/${n}/POTCAR`);
  // 先写临时文件、全部成功再替换：某个元素找不到时不会留下空的或缺元素的 POTCAR
  const cmd = `{ cat ${files.join(' ')} > POTCAR.qf.tmp && mv -f POTCAR.qf.tmp POTCAR; } || { rm -f POTCAR.qf.tmp; false; }`;
  const check = `grep -h -E "TITEL|ENMAX|ZVAL" POTCAR`;
  return { names, files, command: cmd, checkCommand: check };
}
// 解析 checkCommand 的输出（只取名称与数值，不保存其他内容）
export function parseEnmaxGrep(text) {
  text = toLF(text);
  const enmax = [...text.matchAll(/ENMAX\s*=\s*([\d.]+)/g)].map(m => +m[1]);
  const titles = [...text.matchAll(/TITEL\s*=\s*(.+)/g)].map(m => m[1].trim());
  const zval = [...text.matchAll(/ZVAL\s*=\s*([\d.]+)/g)].map(m => +m[1]);
  return { enmax, titles, zval, max: enmax.length ? Math.max(...enmax) : null };
}
// TITEL（如 “PAW_PBE Fe_pv 02Aug2007”）里的元素是否与 POSCAR 逐段一致；不一致时返回说明
export function potcarMismatch(titles, species) {
  const got = titles.map(x => (x.split(/\s+/)[1] || '').replace(/[_.\d].*$/, ''));
  return got.join(' ') === species.join(' ') ? null : `POTCAR 的元素是 ${got.join(' ') || '（空）'}，POSCAR 是 ${species.join(' ')}`;
}
// 带电体系的总价电子数：Σ(每段原子数 × 价电子数) − 电荷
export function totalElectrons(counts, zval, charge = 0) { return +(counts.reduce((n, c, i) => n + c * zval[i], 0) - charge).toFixed(6); }

// 一次生成整套输入
export function buildVaspInputs(structure, opts = {}) {
  const o = { task: 'relax', kspacing: null, fixLayers: 0, bandPath: 'auto', ...opts };
  if (!structure.lattice) throw new Error('VASP 需要周期性晶胞。分子请先放进盒子（向导中可一键加 15 Å 盒子）');
  let s = structure;
  const sys = systemOf(s), notes = [], scf = needsScf(o.gga);
  let fixInfo = null;
  if (o.fixLayers > 0) { const r = fixBottom(s, { layers: o.fixLayers }); s = r.structure; fixInfo = r; }
  if (o.task === 'freq') { const r = vibratingAtoms(s, sys, { keepFixed: o.keepFixed || o.fixLayers > 0 }); s = r.structure; notes.push(r.note); }
  if (sys.molecule && o.task === 'relax') notes.push({ level: 'error', file: 'INCAR', msg: '盒子里的分子不能做变胞弛豫：晶胞只是真空盒子，会被压缩', fix: '任务改为“结构弛豫（固定晶胞）”' });
  const poscar = writePOSCAR(s, { title: toAscii(o.title || s.title, formula(s)) });
  const incar = buildINCAR(s, { ...o, system: sys, title: o.title ? toAscii(o.title) : '' });
  const ks = +o.kspacing || defaultKspacing(sys, o.task);
  const mesh = autoKmesh(s.lattice, ks, { vacuum: sys.vacuum, gammaOnly: o.gammaOnly || (o.task === 'aimd' && s.atoms.length > 60) });
  const vacNote = sys.vacuum.some(Boolean) ? ` (vacuum along ${['a', 'b', 'c'].filter((_, i) => sys.vacuum[i]).join(', ')})` : '';
  let kpoints = buildKPOINTS(mesh, { comment: `k-spacing ${ks} 1/A${vacNote}` }), bandPath = null;
  if (o.task === 'band') {
    const auto = bandPathFor(s, sys);
    bandPath = o.bandPath && o.bandPath !== 'auto' ? o.bandPath : auto;
    if (!auto || (bandPath !== auto && !(auto.startsWith('hex') && bandPath.startsWith('hex')))) notes.push({ level: 'error', file: 'KPOINTS', msg: auto ? `能带路径 ${bandPath} 与晶胞不匹配（这个晶胞应该用 ${auto}）` : `内置的能带路径不适用于这个晶胞（a=${latticeParams(s.lattice).a.toFixed(2)}、α=${latticeParams(s.lattice).alpha.toFixed(0)}° …）`, fix: auto ? `高对称路径选“自动”或 ${auto}` : '用 VASPKIT（303 功能）或 SeeK-path 生成 KPOINTS 后替换' });
    const prim = s.atoms.length <= 400 && !sys.vacuum.some(Boolean) ? primitiveCell(s) : null;
    if (prim) notes.push({ level: 'error', kind: 'primitive', file: 'KPOINTS', msg: `当前晶胞是原胞的 ${prim.times} 倍，能带会折叠在一起，无法与文献对照`, fix: '换成原胞，并用原胞重新做一次静态自洽，再算能带' });
    bandPath ||= 'fcc';
    // 反铁磁等不同初始磁矩的同种原子不等价
    const mags = incar.tags.MAGMOM ? expandList(incar.tags.MAGMOM) : null;
    const sorted = { ...s, atoms: poscar.atoms };
    kpoints = scf ? buildZeroWeightKPOINTS(sorted, mesh, bandPath, { npts: o.bandPoints || 20, tags: mags }) : buildBandKPOINTS(bandPath, o.bandPoints || 40);
  }
  if (scf && ['dos', 'band'].includes(o.task)) notes.push({ level: 'info', file: 'INCAR', msg: `${VASP_FUNCTIONALS[o.gga].label} 不能读 CHGCAR 做非自洽计算：已改为一次自洽算出${o.task === 'dos' ? ' DOS' : '能带（自洽网格 + 权重为 0 的路径点；画图时去掉前面带权重的点）'}` });
  // 四面体方法至少要 4 个 k 点
  if (incar.tags.ISMEAR === -5 && o.task !== 'band' && mesh.reduce((a, b) => a * b, 1) < 4) { Object.assign(incar.tags, { ISMEAR: 0, SIGMA: 0.05 }); incar.text = incarText(incar.tags, incar.comments, o); }
  const q = +(s.charge || 0);
  if (q && !('NELECT' in incar.tags)) {
    notes.push({ level: 'info', file: 'INCAR', msg: `体系带电荷 ${q > 0 ? '+' : ''}${q}：提交时会按 POTCAR 的价电子数自动写入 NELECT` });
    if (sys.molecule) notes.push({ level: 'info', file: 'INCAR', msg: '带电分子的总能量含有盒子大小带来的误差', fix: '要比较能量时加单极校正（LMONO = .TRUE.、IDIPOL = 4），并检查盒子大小的影响' });
    else notes.push({ level: 'warning', file: 'INCAR', msg: '带电的周期性体系：总能量不能直接和中性体系比较，带电表面的能量无法可靠校正', fix: '优先改用中性模型（例如加反离子、H 或缺陷）' });
  }
  if (o.task === 'band' && poscar.order.some(e => Z(e) >= 72 && Z(e) <= 92)) notes.push({ level: 'info', file: 'INCAR', msg: `含重元素 ${poscar.order.filter(e => Z(e) >= 72 && Z(e) <= 92).join('、')}：自旋轨道耦合可能明显改变能带（需要 vasp_ncl 与 LSORBIT = .TRUE.）` });
  if (incar.tags.LDIPOL && sys.kind === 'compound' && latticeParams(s.lattice).c - sys.gaps[2] > 3) notes.push({ level: 'info', file: 'INCAR', msg: '要比较不同终止面的能量时，给每个模型都设置 DIPOL（板层质心的分数坐标），收敛更稳定' });
  const potcar = potcarPlan(poscar.order, { root: o.potcarRoot, map: o.potcarMap });
  const gammaOnlyExe = o.task !== 'band' && mesh.every(v => v === 1);
  return {
    files: { INCAR: incar.text, KPOINTS: kpoints, POSCAR: poscar.text },
    incar, mesh: o.task === 'band' && !scf ? null : mesh, kspacing: ks, system: sys, label: systemLabel(sys), bandPath, potcar, fixInfo, notes: [...incar.notes, ...notes], order: poscar.order, counts: poscar.counts, charge: q,
    executable: gammaOnlyExe ? 'vasp_gam' : 'vasp_std',
  };
}
// 频率计算要振动哪些原子：金属表面上有吸附物时只振动吸附物（keepFixed：用户已经指定固定哪些原子，照用）
function vibratingAtoms(s, sys, { keepFixed = false } = {}) {
  let out = s, what = '';
  const ads = !keepFixed && sys.slab && sys.metal ? nonmetalFragments(s).flat() : [];
  if (ads.length) {
    const set = new Set(ads);
    out = cloneStructure(s); out.charge = s.charge;
    out.atoms.forEach((a, i) => { a.fix = set.has(i) ? [false, false, false] : [true, true, true]; });
    what = `只振动吸附物（${ads.length} 个原子），表面原子固定`;
  }
  const n = out.atoms.reduce((t, a) => t + 3 - (a.fix || []).filter(Boolean).length, 0);
  return { structure: out, note: { level: !what && n > 60 ? 'warning' : 'info', file: 'POSCAR', msg: `${what || `${Math.ceil(n / 3)} 个原子参与振动`}：约 ${2 * n} 次位移，每次一个自洽计算`, fix: what ? '要让表面原子也参与振动，在“固定底层”里填要固定的层数' : n > 60 ? '计算量很大：固定不关心的原子（Selective dynamics）后再算' : null } };
}

// 校验（整套或单个文件）：files = {INCAR, KPOINTS, POSCAR}，enmax 可选
// potcarNames：将要使用的赝势名（与 POSCAR 元素逐段对应，可选）
export function validateVaspInputs(files, { enmaxMax = null, cores = null, potcarNames = null } = {}) {
  const out = [];
  const push = (level, msg, fix, file, line) => out.push({ level, msg, fix, file, line });
  let tags = {}, lines = {};
  if (files.INCAR != null) {
    ({ tags, lines } = parseINCAR(files.INCAR));
    for (const k of Object.keys(tags)) if (!KNOWN_TAGS.has(k)) push('warning', `未识别的 INCAR 标签 ${k}（可能拼写错误）`, null, 'INCAR', lines[k]);
    const num = (k) => (k in tags ? parseFloat(tags[k]) : null);
    const encut = num('ENCUT');
    if (encut == null && !('PREC' in tags)) push('warning', '未设置 ENCUT，将使用 POTCAR 默认 ENMAX', '显式设置 ENCUT', 'INCAR');
    if (encut != null && enmaxMax != null) {
      if (encut < enmaxMax) push('error', `ENCUT=${encut} 低于 POTCAR 最大 ENMAX=${enmaxMax}`, `ENCUT ≥ ${Math.ceil(enmaxMax)}`, 'INCAR', lines.ENCUT);
      else if (num('ISIF') >= 3 && encut < 1.3 * enmaxMax) push('warning', `变胞优化（ISIF≥3）建议 ENCUT ≥ 1.3×ENMAX = ${Math.ceil(1.3 * enmaxMax)} eV，以减小 Pulay 应力`, null, 'INCAR', lines.ENCUT);
    }
    const ibrion = num('IBRION'), nsw = num('NSW');
    if (ibrion != null && ibrion >= 0 && ibrion <= 3 && (nsw == null || nsw === 0)) push('warning', `IBRION=${ibrion} 但 NSW=0，离子不会移动`, '设置 NSW（如 300）', 'INCAR', lines.IBRION);
    if (ibrion === 0) {
      for (const k of ['POTIM', 'TEBEG']) if (!(k in tags)) push('error', `AIMD（IBRION=0）缺少 ${k}`, null, 'INCAR');
      if (!('MDALGO' in tags) && !('SMASS' in tags)) push('warning', 'AIMD 未设置 MDALGO/SMASS，默认为微正则（NVE）', 'NVT 推荐 MDALGO=2, SMASS=0', 'INCAR');
      if (num('ISYM') !== 0) push('warning', 'AIMD 建议 ISYM=0', null, 'INCAR');
    }
    const ispin = num('ISPIN');
    if ('MAGMOM' in tags && ispin !== 2 && !('LNONCOLLINEAR' in tags)) push('warning', '设置了 MAGMOM 但 ISPIN≠2，MAGMOM 不起作用', 'ISPIN = 2', 'INCAR', lines.MAGMOM);
    if (num('ICHARG') === 11) push('info', 'ICHARG = 11：要先做“静态自洽”，并把它的 CHGCAR 放到本目录（新建计算时填“前一步目录”会自动复制）', null, 'INCAR', lines.ICHARG);
    if (/^\.?t/i.test(tags.LDIPOL || '') && !('IDIPOL' in tags)) push('error', 'LDIPOL=.TRUE. 需要 IDIPOL', null, 'INCAR');
    const ediffg = num('EDIFFG');
    if (ediffg != null && ediffg > 0 && ibrion >= 1 && ibrion <= 3) push('info', `EDIFFG=${ediffg} 为能量判据；常用负值力判据如 -0.02 eV/Å`, null, 'INCAR', lines.EDIFFG);
    const ncore = num('NCORE');
    if (ncore && cores && cores % ncore !== 0) push('warning', `NCORE=${ncore} 不能整除总核数 ${cores}`, null, 'INCAR', lines.NCORE);
    // 泛函与任务、色散是否相容
    const gga = vaspFunctionalOf(tags), fn = VASP_FUNCTIONALS[gga];
    if (fn?.scf && num('ICHARG') === 11) push('error', `${fn.label} 不能用 ICHARG = 11：它的势不能只由电荷密度重建，DOS / 能带会算错`, '删除 ICHARG，改为自洽计算；能带用“带权重网格 + 权重为 0 的路径点”的 KPOINTS（向导会自动生成）', 'INCAR', lines.ICHARG);
    if ([11, 12].includes(num('IVDW')) && fn && !fn.vdw && !hasD3(gga, tags)) push('warning', `VASP 没有 ${fn.label} 的 D3 参数（IVDW = ${num('IVDW')}），色散能没有依据或直接报错`, '去掉 IVDW，或给出有文献依据的 VDW_S8、VDW_A1、VDW_A2', 'INCAR', lines.IVDW);
    if (ibrion >= 5 && ibrion <= 8 && /^\.?[ta1o]/i.test(tags.LREAL || '')) push('warning', `频率计算用了 LREAL = ${tags.LREAL}，力的误差可能产生虚频`, 'LREAL = .FALSE.', 'INCAR', lines.LREAL);
  }
  let s = null;
  if (files.POSCAR != null) {
    try { s = parsePOSCAR(files.POSCAR); } catch (e) { push('error', 'POSCAR 解析失败：' + e.message, null, 'POSCAR'); }
    if (s) {
      for (const c of closeContacts(s).slice(0, 5)) push('error', `POSCAR 中原子 ${c.i + 1}(${s.atoms[c.i].el}) 与 ${c.j + 1}(${s.atoms[c.j].el}) 距离仅 ${c.d.toFixed(2)} Å`, null, 'POSCAR');
      const species = s.species;                              // 元素分段：POTCAR、LDAU* 与它逐段对应
      if (!species.length || species.some(e => !Z(e))) push('error', 'POSCAR 元素行无法识别（VASP4 格式请补充元素行）', null, 'POSCAR');
      if (files.INCAR != null) {
        const sys = systemOf(s);
        if ('MAGMOM' in tags && !('LNONCOLLINEAR' in tags) && !('LSORBIT' in tags)) {
          const n = expandList(tags.MAGMOM).length;
          if (n !== s.atoms.length) push('error', `MAGMOM 有 ${n} 个值，但 POSCAR 有 ${s.atoms.length} 个原子`, null, 'INCAR', lines.MAGMOM);
        }
        for (const k of ['LDAUL', 'LDAUU', 'LDAUJ']) if (k in tags && tags[k].trim().split(/\s+/).length !== species.length)
          push('error', `${k} 的个数应等于元素段数 ${species.length}（${species.join(' ')}）`, null, 'INCAR', lines[k]);
        if (potcarNames) out.push(...frozenIssues(tags, species, potcarNames));
        if (parseFloat(tags.ISMEAR) > 0 && !sys.metal) push('warning', `${sys.molecule ? '盒子里的分子' : '体系含非金属元素'}，ISMEAR = ${tags.ISMEAR} 只适合金属：半导体 / 绝缘体会出现非物理占据，能量和受力都不准`, 'ISMEAR = 0、SIGMA = 0.05（确认是导体可以忽略）', 'INCAR', lines.ISMEAR);
        if (+tags.ISPIN !== 2 && !('LNONCOLLINEAR' in tags)) {
          const m = initialMagnetism(s, sys);
          if (m.needed && /radical/.test(m.why)) push('warning', '结构里有未成对电子（自由基、O₂ 或奇数电子），但没有开自旋：能量会明显偏高', 'ISPIN = 2，并给开壳层原子写初始磁矩', 'INCAR', lines.ISPIN);
        }
        if (sys.slab && sys.vacuum[2] && !('LDIPOL' in tags)) push('info', `检测到表面体系（真空约 ${sys.gaps[2].toFixed(1)} Å），不对称 slab 建议加偶极校正 LDIPOL/IDIPOL=3`, null, 'INCAR');
        if (sys.slab && !sys.vacuum[2]) push('info', `真空层在 ${['a', 'b'][sys.vacuum.indexOf(true)]} 方向：偶极修正等设置通常假定真空沿 c 方向`, '建议把晶胞转成真空沿 c 方向', 'POSCAR');
        if (sys.vacuum.some(Boolean) && parseFloat(tags.ISIF) >= 3) push('error', `${sys.molecule ? '盒子里的分子' : '表面体系'}不应变胞优化（ISIF≥3 会压缩真空层）`, 'ISIF = 2', 'INCAR', lines.ISIF);
      }
      const lp = latticeParams(s.lattice);
      if (lp.volume < 1) push('error', '晶胞体积异常', null, 'POSCAR');
    }
  }
  if (files.KPOINTS != null && s) {
    const kl = files.KPOINTS.replace(/\r/g, '').split('\n');
    if (+kl[1] === 0 && /^[gGmM]/.test(kl[2] || '')) {
      const mesh = (kl[3] || '').trim().split(/\s+/).map(Number);
      const vac = systemOf(s).vacuum;
      const extra = [0, 1, 2].filter(i => vac[i] && mesh[i] > 1);
      if (extra.length) push('warning', `${extra.map(i => 'abc'[i]).join('、')} 方向是真空，k 点应为 1（当前 ${mesh.join('×')}），多出来的只会增加计算量`, null, 'KPOINTS', 4);
      if (parseFloat(tags.ISMEAR) === -5 && mesh.reduce((a, b) => a * b, 1) < 4) push('error', 'ISMEAR=-5（四面体法）至少需要 4 个 k 点', 'ISMEAR = 0', 'INCAR');
      if (mesh.some(v => !Number.isFinite(v) || v < 1)) push('error', 'KPOINTS 网格格式错误', null, 'KPOINTS', 4);
    }
  }
  return out;
}

// ---------- 结果解析 ----------
export function parseOSZICAR(text) {
  text = toLF(text);
  const steps = [], md = [], elec = [];
  let cur = 0;
  for (const line of text.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^\s*(\d+)\s+T=\s*([\d.]+)\s+E=\s*(\S+)\s+F=\s*(\S+)\s+E0=\s*(\S+)\s+EK=\s*(\S+)/))) {
      md.push({ step: +m[1], T: +m[2], E: +m[3], F: +m[4], E0: +m[5], EK: +m[6] });
    } else if ((m = line.match(/^\s*(\d+)\s+F=\s*(\S+)\s+E0=\s*(\S+)\s+d E\s*=\s*(\S+)(?:\s+mag=\s*(\S+))?/))) {
      steps.push({ step: +m[1], F: +m[2], E0: +m[3], dE: +m[4], mag: m[5] != null ? +m[5] : null, nelm: cur }); cur = 0;
    } else if (/^\s*(DAV|RMM|CG|SDA):/.test(line)) cur++;
  }
  return { steps, md };
}
// fixed：每个原子三个方向是否固定（来自 POSCAR）；固定方向上的受力不参与收敛判断
export function parseOUTCAR(text, { fixed = null } = {}) {
  text = toLF(text);
  const r = { toten: [], converged: /reached required accuracy/.test(text), finished: /General timing and accounting/.test(text),
    efermi: null, nkpts: null, nions: null, version: null, cores: null, maxForce: [] };
  for (const m of text.matchAll(/free\s+energy\s+TOTEN\s*=\s*(-?[\d.]+)/g)) r.toten.push(+m[1]);
  const ef = [...text.matchAll(/E-fermi\s*:\s*(-?[\d.]+)/g)]; if (ef.length) r.efermi = +ef[ef.length - 1][1];
  const nk = text.match(/NKPTS\s*=\s*(\d+)/); if (nk) r.nkpts = +nk[1];
  const ni = text.match(/NIONS\s*=\s*(\d+)/); if (ni) r.nions = +ni[1];
  const v = text.match(/vasp\.(\d+\.\d+\.\d+)/); if (v) r.version = v[1];
  const c = text.match(/running on\s+(\d+)\s+total cores|running\s+(\d+)\s+mpi-ranks/); if (c) r.cores = +(c[1] || c[2]);
  // 每步最大力
  for (const blk of text.matchAll(/TOTAL-FORCE \(eV\/Angst\)\s*\n\s*-+\n([\s\S]*?)\n\s*-+/g)) {
    const F = blk[1].split('\n').map(ln => ln.trim().split(/\s+/).map(Number)).filter(p => p.length >= 6).map(p => p.slice(3, 6));
    const use = fixed?.length === F.length ? fixed : null;
    r.maxForce.push(Math.max(0, ...F.map((f, i) => Math.hypot(...f.map((v, k) => (use?.[i]?.[k] ? 0 : v))))));
    if (use) r.maxForceFixed = Math.max(0, ...F.map((f, i) => Math.hypot(...f.map((v, k) => (use[i]?.[k] ? v : 0)))));
  }
  r.finalEnergy = r.toten.length ? r.toten[r.toten.length - 1] : null;
  // 外推到 σ → 0 的能量（OSZICAR 的 E0）：比较不同体系的能量用它
  const e0 = [...text.matchAll(/energy\(sigma->0\)\s*=\s*(-?[\d.]+)/g)]; if (e0.length) r.energy0 = +e0[e0.length - 1][1];
  const vib = parseVibrations(text); if (vib) r.vib = vib;
  return r;
}
// 有限差分 / DFPT 频率（cm⁻¹）。虚频写成负数；零点能、热校正只计实频（谐振近似，298.15 K）
export function parseVibrations(text) {
  const seen = new Map();
  for (const m of String(text).matchAll(/^\s*(\d+)\s+f(\/i)?\s*=.*?([\d.]+)\s+cm-1/gm)) seen.set(+m[1], (m[2] ? -1 : 1) * +m[3]);   // 力常数矩阵可能打印两遍：同序号取最后一次
  if (!seen.size) return null;
  const freqs = [...seen.values()], real = freqs.filter(v => v > 0), CM = 1.239841984e-4, kT = 8.617333262e-5 * 298.15;
  const sum = (f) => real.reduce((t, v) => t + f(v * CM), 0);
  const zpe = sum(e => e / 2), u = sum(e => e / (Math.exp(e / kT) - 1)), ts = sum(e => { const x = e / kT; return kT * (x / (Math.exp(x) - 1) - Math.log(1 - Math.exp(-x))); });
  return { freqs, nImag: freqs.length - real.length, zpe, u, ts, gcorr: zpe + u - ts, low: real.filter(v => v < 50).length };
}
// POSCAR / CONTCAR 里的固定标记 → parseOUTCAR 的 fixed
export function fixedFlags(poscarText) {
  try { const s = parsePOSCAR(poscarText); return s.selective ? s.atoms.map(a => a.fix || [false, false, false]) : null; } catch { return null; }
}
export function parseDOSCAR(text) {
  text = toLF(text);
  const L = text.replace(/\r/g, '').split('\n');
  const hdr = (L[5] || '').trim().split(/\s+/).map(Number);
  const nedos = hdr[2], efermi = hdr[3];
  const E = [], up = [], dn = [];
  for (let i = 0; i < nedos; i++) {
    const p = (L[6 + i] || '').trim().split(/\s+/).map(Number);
    if (p.length < 3) break;
    E.push(p[0] - efermi); up.push(p[1]); if (p.length >= 5) dn.push(-p[2]);
  }
  return { efermi, energy: E, dosUp: up, dosDown: dn.length ? dn : null };
}

const VASP_ERRORS = [
  { re: /ZBRENT: fatal error in bracketing|ZBRENT: fatal error: bracketing interval incorrect/i, title: 'ZBRENT 线搜索失败',
    fix: '把 CONTCAR 复制为 POSCAR 续算；改用 IBRION=1（准牛顿）或减小 POTIM；适当减小 EDIFF（如 1E-6）' },
  { re: /Error EDDDAV: Call to ZHEGV failed|EDDDAV/i, title: 'Davidson 对角化失败（EDDDAV）',
    fix: '改 ALGO=Normal 或 ALGO=All；检查结构是否合理（原子过近）；从 CONTCAR 续算' },
  { re: /Sub-Space-Matrix is not hermitian in DAV/i, title: '子空间矩阵非厄米（DAV）', fix: 'ALGO=Normal 或 ALGO=VeryFast→Normal；检查结构' },
  { re: /VERY BAD NEWS! internal error in subroutine SGRCON/i, title: '对称性识别出错（SGRCON）', fix: 'ISYM=0 或 SYMPREC=1E-4；对称化结构' },
  { re: /POSMAP internal error: symmetry equivalent atom not found/i, title: '对称等价原子找不到（POSMAP）', fix: 'SYMPREC=1E-4（或更小）/ ISYM=0' },
  { re: /inverse of rotation matrix was not found/i, title: '旋转矩阵求逆失败', fix: '减小 SYMPREC 或 ISYM=0；检查晶格' },
  { re: /BRIONS problems: POTIM should be increased/i, title: 'BRIONS：POTIM 太小', fix: '增大 POTIM 或改 IBRION=1' },
  { re: /The distance between some ions is very small/i, title: '离子间距过小', fix: '检查 POSCAR（重复原子/坐标单位）' },
  { re: /Error reading item 'MAGMOM'|MAGMOM.*(wrong|error)/i, title: 'MAGMOM 格式或个数错误', fix: 'MAGMOM 个数需等于原子数，可写成 4*4.0 12*0.6' },
  { re: /TOO FEW BANDS|Your highest band is occupied/i, title: '能带数不够', fix: '增大 NBANDS（约为默认值的 1.2–1.5 倍）' },
  { re: /RSPHER: running out of buffer/i, title: 'RSPHER 缓冲区不足', fix: 'LREAL=.FALSE. 或 LREAL=Auto 并 PREC=Accurate' },
  { re: /I REFUSE TO CONTINUE WITH THIS SICK JOB/i, title: 'VASP 拒绝继续（输入严重错误）', fix: '查看 OUTCAR/stdout 中该句前面的提示（多为 k 点或对称性问题）' },
  { re: /PRICEL: found a more primitive cell/i, title: '发现更小原胞（提示）', fix: '一般可忽略；若用于缺陷/表面超胞可设 ISYM=0', level: 'info' },
  { re: /Fatal error: Could not open file 'POTCAR'|could not find .*POTCAR|ERROR: POTCAR/i, title: '找不到 POTCAR', fix: '检查 POTCAR 根目录设置与拼接命令' },
  { re: /out of memory|Killed|oom-kill|exceeded memory limit/i, title: '内存不足或被系统终止', fix: '增加节点或内存；调整 NCORE/KPAR；减小 NBANDS/ENCUT' },
  { re: /EDWAV: internal error, the gradient is not orthogonal/i, title: 'EDWAV 梯度不正交', fix: '换用 ALGO=Normal；检查编译与数学库；减少 NCORE' },
  { re: /WARNING: CNORMN: search vector ill defined/i, title: 'CNORMN 搜索方向病态', fix: 'IBRION=1 或减小 POTIM；从 CONTCAR 续算' },
];
export function diagnoseVasp({ outcar = '', oszicar = '', stdout = '', incar = '', poscar = '' } = {}) {
  outcar = toLF(outcar); oszicar = toLF(oszicar); stdout = toLF(stdout); incar = toLF(incar);
  const all = [outcar, stdout].join('\n');
  const out = [];
  for (const e of VASP_ERRORS) if (e.re.test(all)) out.push({ level: e.level || 'error', title: e.title, fix: e.fix });
  const oc = outcar ? parseOUTCAR(outcar, { fixed: poscar ? fixedFlags(poscar) : null }) : null;
  const os = oszicar ? parseOSZICAR(oszicar) : null;
  const { tags } = incar ? parseINCAR(incar) : { tags: {} };
  if (os && os.steps.length) {
    const nelm = +(tags.NELM || 60);
    const hitNelm = os.steps.filter(s => s.nelm >= nelm).length;
    if (hitNelm) out.push({ level: 'warning', title: `有 ${hitNelm} 个离子步电子步达到 NELM 上限（电子未收敛）`, fix: '增大 NELM；改 ALGO=All 或调整 AMIX/BMIX；检查磁矩初值' });
    const last = os.steps[os.steps.length - 1];
    if (tags.NSW && os.steps.length >= +tags.NSW && !(oc && oc.converged)) out.push({ level: 'warning', title: `已达 NSW=${tags.NSW} 步但未收敛`, fix: 'CONTCAR→POSCAR 续算，或检查结构是否在振荡' });
    if (last && last.mag != null && tags.ISPIN === '2' && Math.abs(last.mag) < 0.05) out.push({ level: 'info', title: '体系总磁矩接近 0', fix: '若预期为非磁性，可用 ISPIN=1 节省一半时间' });
  }
  if (oc?.vib?.nImag) { const im = oc.vib.freqs.filter(v => v < 0).map(v => Math.abs(v)); const big = im.filter(v => v > 50); out.push({ level: big.length ? 'warning' : 'info', title: `有 ${im.length} 个虚频（${im.slice(0, 4).map(v => v.toFixed(0) + 'i').join('、')}${im.length > 4 ? ' …' : ''} cm⁻¹）`, fix: big.length ? '极小点不应有虚频：收紧 EDIFF / EDIFFG 重新弛豫，或沿虚频方向移动原子后再弛豫；过渡态应恰好 1 个' : '50 cm⁻¹ 以下的虚频多为数值误差，通常可以忽略' }); }
  if (oc && oc.finished && oc.vib) out.push({ level: 'ok', title: '频率计算正常结束', fix: '' });
  else if (oc && oc.finished && oc.converged) out.push({ level: 'ok', title: '离子弛豫已收敛并正常结束', fix: '' });
  else if (oc && oc.finished && +tags.NSW === 0) out.push({ level: 'ok', title: '单点计算正常结束', fix: '' });
  else if (oc && oc.finished && tags.IBRION === '0') out.push({ level: 'ok', title: 'AIMD 正常结束', fix: '' });
  return { outcar: oc, oszicar: os, issues: out };
}
export function summarizeVasp(files) {
  const d = diagnoseVasp(files);
  const L = [];
  if (d.outcar) {
    L.push(`状态：${d.outcar.finished ? '已结束' : '运行中或被中断'}${d.outcar.converged ? '，离子弛豫已收敛' : ''}`);
    if (d.outcar.energy0 != null) L.push(`能量 E0（σ→0，比较不同体系用这个）：${d.outcar.energy0.toFixed(6)} eV`);
    if (d.outcar.finalEnergy != null) L.push(`自由能 TOTEN（含电子熵）：${d.outcar.finalEnergy.toFixed(6)} eV`);
    if (d.outcar.efermi != null) L.push(`费米能级：${d.outcar.efermi.toFixed(4)} eV`);
    if (d.outcar.maxForce.length) L.push(`最后一步最大受力：${d.outcar.maxForce[d.outcar.maxForce.length - 1].toFixed(4)} eV/Å${d.outcar.maxForceFixed ? `（不含固定原子；固定原子上最大 ${d.outcar.maxForceFixed.toFixed(4)}）` : ''}`);
    if (d.outcar.vib) { const v = d.outcar.vib; L.push(`振动：${v.freqs.length} 个频率，虚频 ${v.nImag} 个；零点能 ZPE = ${v.zpe.toFixed(4)} eV`, `谐振近似热校正（298.15 K，只计实频）：G − E = ${v.gcorr.toFixed(4)} eV（ZPE ${v.zpe.toFixed(4)} + U ${v.u.toFixed(4)} − TS ${v.ts.toFixed(4)}）${v.low ? `；有 ${v.low} 个低于 50 cm⁻¹ 的频率，熵的误差较大` : ''}`, '气相分子还要另加平动、转动的贡献'); }
  }
  if (d.oszicar?.steps.length) { const s = d.oszicar.steps; L.push(`离子步：${s.length}，E0 = ${s[s.length - 1].E0}${s[s.length - 1].mag != null ? '，mag = ' + s[s.length - 1].mag : ''}`); }
  if (d.oszicar?.md.length) { const m = d.oszicar.md; const Ts = m.map(x => x.T); L.push(`AIMD：${m.length} 步，平均温度 ${(Ts.reduce((a, b) => a + b, 0) / Ts.length).toFixed(1)} K`); }
  for (const i of d.issues) L.push(`${i.level === 'ok' ? '✓' : i.level === 'error' ? '✕' : i.level === 'info' ? 'ℹ' : '⚠'} ${i.title}${i.fix ? '：' + i.fix : ''}`);
  return { text: L.join('\n') || '没有可解析的结果', ...d };
}
