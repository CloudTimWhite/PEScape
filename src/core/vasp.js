// VASP：INCAR/KPOINTS/POSCAR 生成、POTCAR 拼接方案、输入校验、OSZICAR/OUTCAR/DOSCAR 解析、报错诊断
// 注意：本模块永远不读取或输出任何 POTCAR 内容，只处理元素名与（由远端 grep 得到的）ENMAX 数值。
import { writePOSCAR, parsePOSCAR, reciprocal, norm, detectSlab, fixBottom, closeContacts, elementCounts, latticeParams } from './structure.js';
import { VASP_FUNCTIONALS } from './catalog.js';
import { VASP_RECOMMENDED_POTCAR, isTransitionMetal, isLanthanide, isMetal, defaultMagmom, Z } from './elements.js';
import { toAscii } from './ascii.js';
import { formula } from './structure.js';
// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');

export const TASKS = {
  relax: { label: '结构弛豫（含晶胞）' },
  'relax-fixcell': { label: '结构弛豫（固定晶胞，表面/吸附）' },
  static: { label: '静态自洽（单点）' },
  dos: { label: '态密度 DOS（需先自洽，读 CHGCAR）' },
  band: { label: '能带（需先自洽，读 CHGCAR）' },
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

export const AIMD_DEFAULTS = { temperature: 300, steps: 5000, potim: 1.0, thermostat: 'nose' };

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

// KPOINTS：按 k 间距（Å⁻¹，含 2π）自动生成 Gamma 中心网格；表面体系 kz=1
export function autoKmesh(lattice, kspacing = 0.25, { isSlab = false, gammaOnly = false } = {}) {
  if (gammaOnly) return [1, 1, 1];
  const b = reciprocal(lattice);
  const mesh = b.map(v => Math.max(1, Math.ceil(norm(v) / kspacing)));
  if (isSlab) mesh[2] = 1;
  return mesh;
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

// 生成 INCAR（返回对象 + 文本）
export function buildINCAR(structure, opts = {}) {
  const o = {
    task: 'relax', encut: null, enmaxMax: null, prec: 'Accurate', ediff: 1e-5, ediffg: -0.02, ispin: 'auto', magmom: null,
    ivdw: 0, gga: 'PE', ldau: null, ncore: null, kpar: null, dipole: 'auto', smearing: 'auto', sigma: null, lreal: 'auto',
    aimd: { ...AIMD_DEFAULTS }, nsw: null, aiGenerated: false, source: '', system: '', extra: {}, ...opts,
  };
  const { order, cnt } = elementCounts(structure);
  const slab = detectSlab(structure);
  const metallic = order.some(isMetal);
  const hasTM = order.some(e => isTransitionMetal(e) || isLanthanide(e));
  const tags = {};
  const comments = {};
  tags.SYSTEM = o.system || order.map(e => e + cnt[e]).join('');
  tags.PREC = o.prec;
  // ENCUT：显式 > 1.3×ENMAX（变胞）> max(ENMAX) > 默认 450
  if (o.encut) tags.ENCUT = o.encut;
  else if (o.enmaxMax) tags.ENCUT = Math.ceil((o.task === 'relax' ? 1.3 : 1.0) * o.enmaxMax / 10) * 10;
  else { tags.ENCUT = o.task === 'relax' ? 520 : 450; comments.ENCUT = 'ENMAX unknown here; checked against POTCAR on the cluster before submission'; }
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
  if (o.smearing === 'auto') {
    if (o.task === 'dos') { tags.ISMEAR = -5; }
    else if (metallic) { tags.ISMEAR = 1; tags.SIGMA = o.sigma ?? 0.1; comments.ISMEAR = 'metallic system: Methfessel-Paxton'; }
    else { tags.ISMEAR = 0; tags.SIGMA = o.sigma ?? 0.05; }
  } else { tags.ISMEAR = +o.smearing; if (tags.ISMEAR !== -5) tags.SIGMA = o.sigma ?? 0.05; }
  // 自旋
  // 自动自旋：只对易磁性的 3d 过渡金属（Ti–Cu）与镧系开启；Pt、Pd、Au 等 4d/5d 金属默认不开
  const magnetic = order.some(e => { const z = Z(e); return (z >= 22 && z <= 29) || isLanthanide(e); });
  const ispin = o.ispin === 'auto' ? (magnetic ? 2 : 1) : +o.ispin;
  if (o.ispin === 'auto' && magnetic) comments.ISPIN = '3d metal / lanthanide present: spin-polarized; MAGMOM is an initial guess';
  tags.ISPIN = ispin;
  if (ispin === 2) {
    const mags = o.magmom ? (Array.isArray(o.magmom) ? o.magmom : expandList(o.magmom)) : sortedAtomsMag(structure);
    tags.MAGMOM = compactList(mags);
  }
  // 任务
  switch (o.task) {
    case 'relax': Object.assign(tags, { IBRION: 2, ISIF: 3, NSW: o.nsw ?? 300, EDIFFG: o.ediffg }); break;
    case 'relax-fixcell': Object.assign(tags, { IBRION: 2, ISIF: 2, NSW: o.nsw ?? 300, EDIFFG: o.ediffg }); break;
    case 'static': Object.assign(tags, { IBRION: -1, NSW: 0, LCHARG: '.TRUE.' }); break;
    case 'dos': Object.assign(tags, { IBRION: -1, NSW: 0, ICHARG: 11, LORBIT: 11, NEDOS: 3001, LCHARG: '.FALSE.' }); break;
    case 'band': Object.assign(tags, { IBRION: -1, NSW: 0, ICHARG: 11, LORBIT: 11, ISMEAR: 0, SIGMA: 0.05, LCHARG: '.FALSE.' }); break;
    case 'freq': Object.assign(tags, { IBRION: 5, NFREE: 2, POTIM: 0.015, NSW: 1, EDIFF: 1e-7, ISYM: 0 }); break;
    case 'aimd': {
      const a = { ...AIMD_DEFAULTS, ...(o.aimd || {}) };
      const hasH = order.includes('H');
      const potim = a.potim ?? (hasH ? 0.5 : 1.0);
      Object.assign(tags, { IBRION: 0, NSW: a.steps, POTIM: potim, TEBEG: a.temperature, TEEND: a.temperature, ISYM: 0, NBLOCK: 1, KBLOCK: 50,
        MDALGO: a.thermostat === 'andersen' ? 1 : a.thermostat === 'langevin' ? 3 : 2, PREC: 'Normal', EDIFF: 1e-5, LCHARG: '.FALSE.' });
      if (a.thermostat === 'nose' || !a.thermostat) tags.SMASS = 0;
      if (a.thermostat === 'andersen') tags.ANDERSEN_PROB = 0.1;
      if (a.thermostat === 'langevin') tags.LANGEVIN_GAMMA = order.map(() => 10).join(' ');
      if (hasH && potim > 0.5) comments.POTIM = 'H present: POTIM <= 0.5 fs recommended';
      break;
    }
  }
  if (!('LWAVE' in tags)) tags.LWAVE = '.FALSE.';
  if (!('LCHARG' in tags)) tags.LCHARG = o.task === 'static' ? '.TRUE.' : '.FALSE.';
  tags.LREAL = o.lreal === 'auto' ? (structure.atoms.length > 30 ? 'Auto' : '.FALSE.') : o.lreal;
  if (hasTM) { tags.LASPH = '.TRUE.'; }
  // 非局域 vdW 泛函（optB86b-vdW、SCAN+rVV10…）已含色散，不再加 IVDW
  if (o.ivdw && !fn?.vdw) { tags.IVDW = +o.ivdw; comments.IVDW = ({ 1: 'DFT-D2', 11: 'DFT-D3(zero)', 12: 'DFT-D3(BJ)', 13: 'DFT-D4', 20: 'TS', 21: 'TS + iterative Hirshfeld', 202: 'MBD', 4: 'dDsC' })[+o.ivdw] || ''; }
  if ((o.dipole === 'auto' && slab.isSlab && o.task !== 'aimd') || o.dipole === true) { tags.LDIPOL = '.TRUE.'; tags.IDIPOL = 3; comments.LDIPOL = 'dipole correction along c for slabs'; }
  if (o.ldau && o.ldau.enabled) {
    tags.LDAU = '.TRUE.'; tags.LDAUTYPE = 2;
    tags.LDAUL = order.map(e => (o.ldau.U?.[e] ? (isLanthanide(e) ? 3 : 2) : -1)).join(' ');
    tags.LDAUU = order.map(e => o.ldau.U?.[e] ?? 0).join(' ');
    tags.LDAUJ = order.map(() => 0).join(' ');
    tags.LMAXMIX = order.some(isLanthanide) ? 6 : 4;
  }
  if (o.ncore) tags.NCORE = o.ncore;
  if (o.kpar) tags.KPAR = o.kpar;
  Object.assign(tags, o.extra || {});
  return { tags, comments, text: incarText(tags, comments, o) };
}
export function sortedAtomsMag(structure) {
  const { order } = elementCounts(structure);
  const out = [];
  for (const e of order) for (const a of structure.atoms) if (a.el === e) out.push(defaultMagmom(e));
  return out;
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

// POTCAR 拼接方案：只生成远端命令，不接触内容
export function potcarPlan(order, { root = '$HOME/potpaw_PBE', map = {} } = {}) {
  const names = order.map(e => map[e] || VASP_RECOMMENDED_POTCAR[e] || e);
  const files = names.map(n => `${root.replace(/\/$/, '')}/${n}/POTCAR`);
  // 先写临时文件、全部成功再替换：某个元素找不到时不会留下空的或缺元素的 POTCAR
  const cmd = `{ cat ${files.join(' ')} > POTCAR.qf.tmp && mv -f POTCAR.qf.tmp POTCAR; } || { rm -f POTCAR.qf.tmp; false; }`;
  const check = `grep -h -E "TITEL|ENMAX" POTCAR`;
  return { names, files, command: cmd, checkCommand: check };
}
// 解析 "grep TITEL|ENMAX" 的输出（只取数值，不保存其他内容）
export function parseEnmaxGrep(text) {
  text = toLF(text);
  const enmax = [...text.matchAll(/ENMAX\s*=\s*([\d.]+)/g)].map(m => +m[1]);
  const titles = [...text.matchAll(/TITEL\s*=\s*(.+)/g)].map(m => m[1].trim());
  return { enmax, titles, max: enmax.length ? Math.max(...enmax) : null };
}

// 一次生成整套输入
export function buildVaspInputs(structure, opts = {}) {
  const o = { task: 'relax', kspacing: 0.25, fixLayers: 0, vacuumCheck: true, bandPath: 'fcc', ...opts };
  if (!structure.lattice) throw new Error('VASP 需要周期性晶胞。分子请先放进盒子（向导中可一键加 15 Å 盒子）');
  let s = structure;
  const slab = detectSlab(s);
  let fixInfo = null;
  if (o.fixLayers > 0) { const r = fixBottom(s, { layers: o.fixLayers }); s = r.structure; fixInfo = r; }
  const poscar = writePOSCAR(s, { title: toAscii(o.title || s.title, formula(s)) });
  const incar = buildINCAR(s, { ...o, task: o.task });
  const mesh = o.task === 'band' ? null : autoKmesh(s.lattice, o.kspacing, { isSlab: slab.isSlab, gammaOnly: o.gammaOnly || (o.task === 'aimd' && s.atoms.length > 60) });
  const kpoints = o.task === 'band' ? buildBandKPOINTS(o.bandPath, o.bandPoints || 40) : buildKPOINTS(mesh, { comment: `k-spacing ${o.kspacing} 1/A${slab.isSlab ? ' (slab, kz=1)' : ''}` });
  const potcar = potcarPlan(poscar.order, { root: o.potcarRoot, map: o.potcarMap });
  const gammaOnlyExe = mesh && mesh.every(v => v === 1);
  return {
    files: { INCAR: incar.text, KPOINTS: kpoints, POSCAR: poscar.text },
    incar, mesh, potcar, slab, fixInfo, order: poscar.order, counts: poscar.counts,
    executable: gammaOnlyExe ? 'vasp_gam' : 'vasp_std',
  };
}

// 校验（整套或单个文件）：files = {INCAR, KPOINTS, POSCAR}，enmax 可选
export function validateVaspInputs(files, { enmaxMax = null, cores = null, potcarOrder = null } = {}) {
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
    if (num('ICHARG') === 11) push('info', 'ICHARG=11 需要把自洽计算得到的 CHGCAR 放到本目录', null, 'INCAR', lines.ICHARG);
    if (/^\.?t/i.test(tags.LDIPOL || '') && !('IDIPOL' in tags)) push('error', 'LDIPOL=.TRUE. 需要 IDIPOL', null, 'INCAR');
    const ediffg = num('EDIFFG');
    if (ediffg != null && ediffg > 0 && ibrion >= 1 && ibrion <= 3) push('info', `EDIFFG=${ediffg} 为能量判据；常用负值力判据如 -0.02 eV/Å`, null, 'INCAR', lines.EDIFFG);
    const ncore = num('NCORE');
    if (ncore && cores && cores % ncore !== 0) push('warning', `NCORE=${ncore} 不能整除总核数 ${cores}`, null, 'INCAR', lines.NCORE);
  }
  let s = null;
  if (files.POSCAR != null) {
    try { s = parsePOSCAR(files.POSCAR); } catch (e) { push('error', 'POSCAR 解析失败：' + e.message, null, 'POSCAR'); }
    if (s) {
      for (const c of closeContacts(s).slice(0, 5)) push('error', `POSCAR 中原子 ${c.i + 1}(${s.atoms[c.i].el}) 与 ${c.j + 1}(${s.atoms[c.j].el}) 距离仅 ${c.d.toFixed(2)} Å`, null, 'POSCAR');
      const { order, cnt } = elementCounts(s);
      if (order.some(e => !Z(e))) push('error', 'POSCAR 元素行无法识别（VASP4 格式请补充元素行）', null, 'POSCAR');
      if (potcarOrder && potcarOrder.join(' ') !== order.join(' ')) push('error', `POTCAR 元素顺序 ${potcarOrder.join(' ')} 与 POSCAR ${order.join(' ')} 不一致`, null, 'POTCAR');
      if (files.INCAR != null) {
        if ('MAGMOM' in tags) {
          const n = expandList(tags.MAGMOM).length;
          if (n !== s.atoms.length) push('error', `MAGMOM 有 ${n} 个值，但 POSCAR 有 ${s.atoms.length} 个原子`, null, 'INCAR', lines.MAGMOM);
        }
        for (const k of ['LDAUL', 'LDAUU', 'LDAUJ']) if (k in tags && tags[k].trim().split(/\s+/).length !== order.length)
          push('error', `${k} 的个数应等于元素种类数 ${order.length}（${order.join(' ')}）`, null, 'INCAR', lines[k]);
        const metallic = order.some(isMetal);
        if (parseFloat(tags.ISMEAR) > 0 && !metallic) push('warning', '体系不含金属元素，ISMEAR>0 可能导致半导体/绝缘体出现非物理占据', 'ISMEAR = 0; SIGMA = 0.05', 'INCAR', lines.ISMEAR);
        const slab = detectSlab(s);
        if (slab.isSlab && !('LDIPOL' in tags)) push('info', `检测到表面体系（真空约 ${slab.vacuum.toFixed(1)} Å），不对称 slab 建议加偶极校正 LDIPOL/IDIPOL=3`, null, 'INCAR');
        if (slab.isSlab && parseFloat(tags.ISIF) >= 3) push('error', '表面体系不应变胞优化（ISIF≥3 会压缩真空层）', 'ISIF = 2', 'INCAR', lines.ISIF);
      }
      const lp = latticeParams(s.lattice);
      if (lp.volume < 1) push('error', '晶胞体积异常', null, 'POSCAR');
    }
  }
  if (files.KPOINTS != null && s) {
    const kl = files.KPOINTS.replace(/\r/g, '').split('\n');
    if (+kl[1] === 0 && /^[gGmM]/.test(kl[2] || '')) {
      const mesh = (kl[3] || '').trim().split(/\s+/).map(Number);
      const slab = detectSlab(s);
      if (slab.isSlab && mesh[2] > 1) push('warning', `表面体系 c 方向 k 点应为 1（当前 ${mesh[2]}）`, null, 'KPOINTS', 4);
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
export function parseOUTCAR(text) {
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
    let mx = 0;
    for (const ln of blk[1].split('\n')) { const p = ln.trim().split(/\s+/).map(Number); if (p.length >= 6) mx = Math.max(mx, Math.hypot(p[3], p[4], p[5])); }
    r.maxForce.push(mx);
  }
  r.finalEnergy = r.toten.length ? r.toten[r.toten.length - 1] : null;
  return r;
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
export function diagnoseVasp({ outcar = '', oszicar = '', stdout = '', incar = '' } = {}) {
  outcar = toLF(outcar); oszicar = toLF(oszicar); stdout = toLF(stdout); incar = toLF(incar);
  const all = [outcar, stdout].join('\n');
  const out = [];
  for (const e of VASP_ERRORS) if (e.re.test(all)) out.push({ level: e.level || 'error', title: e.title, fix: e.fix });
  const oc = outcar ? parseOUTCAR(outcar) : null;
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
  if (oc && oc.finished && oc.converged) out.push({ level: 'ok', title: '离子弛豫已收敛并正常结束', fix: '' });
  else if (oc && oc.finished && +tags.NSW === 0) out.push({ level: 'ok', title: '单点计算正常结束', fix: '' });
  else if (oc && oc.finished && tags.IBRION === '0') out.push({ level: 'ok', title: 'AIMD 正常结束', fix: '' });
  return { outcar: oc, oszicar: os, issues: out };
}
export function summarizeVasp(files) {
  const d = diagnoseVasp(files);
  const L = [];
  if (d.outcar) {
    L.push(`状态：${d.outcar.finished ? '已结束' : '运行中或被中断'}${d.outcar.converged ? '，离子弛豫已收敛' : ''}`);
    if (d.outcar.finalEnergy != null) L.push(`最终能量 TOTEN：${d.outcar.finalEnergy.toFixed(6)} eV`);
    if (d.outcar.efermi != null) L.push(`费米能级：${d.outcar.efermi.toFixed(4)} eV`);
    if (d.outcar.maxForce.length) L.push(`最后一步最大受力：${d.outcar.maxForce[d.outcar.maxForce.length - 1].toFixed(4)} eV/Å`);
  }
  if (d.oszicar?.steps.length) { const s = d.oszicar.steps; L.push(`离子步：${s.length}，E0 = ${s[s.length - 1].E0}${s[s.length - 1].mag != null ? '，mag = ' + s[s.length - 1].mag : ''}`); }
  if (d.oszicar?.md.length) { const m = d.oszicar.md; const Ts = m.map(x => x.T); L.push(`AIMD：${m.length} 步，平均温度 ${(Ts.reduce((a, b) => a + b, 0) / Ts.length).toFixed(1)} K`); }
  for (const i of d.issues) L.push(`${i.level === 'ok' ? '✓' : i.level === 'error' ? '✕' : i.level === 'info' ? 'ℹ' : '⚠'} ${i.title}${i.fix ? '：' + i.fix : ''}`);
  return { text: L.join('\n') || '没有可解析的结果', ...d };
}
