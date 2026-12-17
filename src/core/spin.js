// 自旋态：离子的未成对电子数、分子的默认多重度、VASP 的初始磁矩与常见反铁磁排列。
// Gaussian、xTB、VASP 与建模共用。给出的都是初值；含过渡金属时同时给出候选自旋态，由用户确认。
import { Z, isMetal, isTransitionMetal, isLanthanide, isActinide, defaultMagmom, rcov } from './elements.js';
import { distance, electronCount, fracToCart, cartToFrac, norm, dot } from './structure.js';
import { nonmetalFragments } from './system.js';

// ---------- 离子 ----------
// 价层 d 电子数（去掉 charge 个电子后）
export function dCount(el, charge) {
  const z = Z(el), core = z <= 30 ? 18 : z <= 48 ? 36 : 68;
  return Math.max(0, Math.min(10, z - core - charge));
}
const fUnpaired = (n) => { const m = Math.max(0, Math.min(14, n)); return m <= 7 ? m : 14 - m; };
const HIGH = [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 0], LOW = [0, 1, 2, 3, 2, 1, 0, 1, 2, 1, 0];      // 八面体高 / 低自旋
// 金属离子的未成对电子数（八面体近似，弱场）。4d/5d 取低自旋，d⁸ 取平面四方的 0；Co³⁺ 八面体绝大多数是低自旋
export function ionUnpaired(el, charge) {
  if (!isMetal(el) || charge <= 0) return 0;
  if (isLanthanide(el)) return fUnpaired(Z(el) - 54 - charge);     // Ln³⁺ 为 4fⁿ，n = Z − 57
  if (isActinide(el)) return fUnpaired(Z(el) - 86 - charge);       // U⁴⁺ 为 5f²
  if (!isTransitionMetal(el)) return 0;
  const nd = dCount(el, charge);
  if (Z(el) > 36) return nd === 8 ? 0 : LOW[nd];
  return el === 'Co' && charge === 3 ? 0 : HIGH[nd];
}

// ---------- 分子的默认多重度 ----------
const ATOM_UNPAIRED = [0, 1, 0, 1, 0, 1, 2, 3, 2, 1, 0];           // H–Ne 的基态原子；更重的主族元素按族推
const METAL_ATOM = { 21: [1, 2, 3, 6, 5, 4, 3, 2, 1, 0], 39: [1, 2, 5, 6, 5, 4, 3, 0, 1, 0], 72: [2, 3, 4, 5, 4, 3, 2, 1, 0] };   // 过渡金属中性原子
function atomUnpaired(el) {
  const z = Z(el);
  if (z <= 10) return ATOM_UNPAIRED[z];
  for (const [z0, v] of Object.entries(METAL_ATOM)) if (z >= +z0 && z < +z0 + v.length) return v[z - z0];
  if (isLanthanide(el) || isActinide(el)) return null;
  for (const p of [13, 31, 49, 81]) if (z >= p && z <= p + 5) return [1, 2, 3, 2, 1, 0][z - p];
  return z % 2;
}
// 金属周围的配体：按原子团估计电荷，以及是不是强场配体（CN⁻、CO、联吡啶一类的芳香 N）
function ligand(s, frag) {
  const els = frag.map(i => s.atoms[i].el), n = els.length, ne = els.reduce((t, e) => t + Z(e), 0);
  const is = (...x) => [...els].sort().join() === [...x].sort().join();
  if (n === 1) return { q: { O: -2, S: -2, Se: -2, N: -3, F: -1, Cl: -1, Br: -1, I: -1, H: -1 }[els[0]] ?? 0, strong: false };
  if (is('C', 'N')) return { q: -1, strong: true };
  if (is('C', 'O')) return { q: 0, strong: true };
  return { q: ne % 2 ? -1 : 0, strong: els.filter(e => e === 'C').length >= 5 && els.includes('N') };
}
const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
// 返回 { multiplicity, options: [{ multiplicity, label }], sure, note }
//   sure：不需要用户确认（主族闭壳层 / 自由基、d⁰、d¹⁰ …）；options：候选自旋态，按推荐顺序
export function guessSpin(structure, charge = 0) {
  const s = structure, ne = electronCount(s, charge), parity = ne % 2;
  const one = (unpaired, note = '') => ({ multiplicity: unpaired + 1, options: [], sure: true, note });
  const open = s.atoms.map((a, i) => i).filter(i => { const e = s.atoms[i].el; return isTransitionMetal(e) || isLanthanide(e) || isActinide(e); });
  if (s.atoms.length === 1 && charge === 0 && atomUnpaired(s.atoms[0].el) != null) return one(atomUnpaired(s.atoms[0].el));
  if (!open.length) {
    if (s.atoms.length === 2 && charge === 0 && s.atoms.every(a => a.el === s.atoms[0].el) && ['O', 'S', 'Se'].includes(s.atoms[0].el)) return one(2, `${s.atoms[0].el}₂ 的基态是三重态`);
    return one(parity);
  }
  // 配体电荷 → 金属的总氧化态；多个金属时按平均值
  const ligs = s.atoms.length > open.length ? nonmetalFragments({ atoms: s.atoms, lattice: null }).map(f => ligand(s, f)) : [];
  const mainMetals = s.atoms.filter((a, i) => isMetal(a.el) && !open.includes(i)).reduce((t, a) => t + (Z(a.el) === 13 ? 3 : [3, 11, 19, 37, 55].includes(Z(a.el)) ? 1 : 2), 0);
  const ox = (charge - ligs.reduce((t, l) => t + l.q, 0) - mainMetals) / open.length;
  const el = s.atoms[open[0]].el, single = open.length === 1;
  const oxOk = Number.isInteger(ox) && ox >= 0 && ox <= 8;
  const fit = (u) => (u % 2 === parity ? u : u + 1 <= ne && u > 0 ? u - 1 : parity);
  if (single && oxOk) {
    const name = `${el}(${ROMAN[ox]})`;
    if (isLanthanide(el) || isActinide(el)) { const u = ionUnpaired(el, ox); if (u % 2 === parity) return { multiplicity: u + 1, options: [], sure: true, note: `${name}，f 电子 ${u} 个未成对` }; }
    else {
      const nd = dCount(el, ox), hi = HIGH[nd], lo = LOW[nd] === 2 && nd === 8 ? 0 : LOW[nd];
      const strong = ligs.length > 0 && ligs.every(l => l.strong) || Z(el) > 36 || (el === 'Co' && ox === 3);
      const pref = ox > 0 ? (strong ? lo : hi) : lo;
      const us = Z(el) > 36 ? [lo].filter(u => u % 2 === parity) : [...new Set([pref, hi, ...(nd === 5 || nd === 6 ? [hi - 2] : []), lo])].filter(u => u >= 0 && u % 2 === parity);
      const label = (u) => (us.length === 1 ? '' : u === hi ? '高自旋' : u === lo ? '低自旋' : '中间自旋');
      if (us.length) return { multiplicity: us[0] + 1, options: us.map(u => ({ multiplicity: u + 1, label: label(u) })), sure: us.length === 1, note: `${name}，d${nd}` };
    }
  }
  const u = fit(parity);
  return { multiplicity: u + 1, options: [0, 1, 2].map(k => ({ multiplicity: u + 1 + 2 * k, label: '' })), sure: false, note: single ? `${el} 的氧化态无法从结构判断` : `含 ${open.length} 个过渡 / f 区金属原子` };
}
export const defaultMultiplicity = (structure, charge = 0) => guessSpin(structure, charge).multiplicity;
// 需要用户确认自旋态时的提示（Gaussian 与 xTB 共用）；不需要时返回 null。options 用来在界面上直接选
export function spinIssue(structure, charge = 0, { chosen = false } = {}) {
  const g = guessSpin(structure, charge);
  if (g.sure || chosen || !g.options.length) return null;
  return { level: 'error', kind: 'spin', options: g.options, msg: `还没有确认自旋态：${g.note}，现在暂取多重度 ${g.multiplicity}`,
    fix: `选一个自旋态；拿不准时把 ${g.options.map(o => o.multiplicity).join('、')} 都算一遍，比较能量` };
}

// ---------- VASP 初始磁矩 ----------
// 4f 冻结的赝势（Gd_3、Yb_2 …）没有可极化的 4f 电子
export const frozen4f = (el, potcar) => isLanthanide(el) && /_[23]$/.test(potcar || '');
const isO2 = (s, f) => f.length === 2 && f.every(i => s.atoms[i].el === 'O') && distance(s, f[0], f[1]) < 1.35;
// sys：systemOf 的结果；potcar：元素 → 赝势名。返回 { needed, why, magmom: 每个原子的初始磁矩 }
export function initialMagnetism(s, sys, potcar = {}) {
  const count = {}; for (const a of s.atoms) count[a.el] = (count[a.el] || 0) + 1;
  const nAnion = s.atoms.filter(a => !isMetal(a.el)).length;
  const fMoment = (el) => {
    if (frozen4f(el, potcar[el])) return 0;
    if (el === 'Ce' && nAnion >= 2 * count.Ce) return 0;             // CeO2：Ce⁴⁺ 没有 4f 电子
    return ionUnpaired(el, 3);
  };
  const magnetic = (el) => { const z = Z(el); return isLanthanide(el) ? fMoment(el) > 0 : isActinide(el) || (z >= 22 && z <= 29); };
  const mag = s.atoms.map(a => (isLanthanide(a.el) ? fMoment(a.el) : defaultMagmom(a.el)));
  let why = sys.order.some(magnetic) ? '3d metal / f element present' : '';
  // 开壳层的分子、表面上的自由基（OH、OOH、NO …）与 O2：电子数为奇数，或基态本来就是三重态
  const radical = new Set();
  const odd = (idx) => idx.reduce((t, i) => t + Z(s.atoms[i].el), 0) % 2 === 1;
  if (sys.molecule || (sys.slab && sys.metal)) for (const f of nonmetalFragments(s)) if (odd(f) || isO2(s, f)) f.forEach(i => radical.add(i));
  const total = sys.molecule ? electronCount(s, s.charge || 0) : null;
  const single = sys.molecule && s.atoms.length === 1 ? atomUnpaired(s.atoms[0].el) : 0;
  const oddCell = total != null ? total % 2 === 1 : sys.slab && !sys.metal && electronCount(s) % 2 === 1;
  // 整体电子数是偶数、又不是 O2 的分子（如 CO、带一个负电荷的 OH⁻）不需要开自旋
  const open = sys.molecule ? oddCell || single > 0 || nonmetalFragments(s).some(f => isO2(s, f)) && !(s.charge) : radical.size > 0 || oddCell;
  if (!why && open) why = 'open-shell species (radical / O2)';
  if (open) for (const i of radical) mag[i] = s.atoms[i].el === 'H' ? 0 : 1;
  if (single > 0) mag[0] = single;
  return { needed: !!why, why, magmom: mag };
}

// ---------- 反铁磁 ----------
// 基态为反铁磁（或以反铁磁排列为主）的常见氧化物：化学计量式 → 磁性元素
const AFM = { NiO: 'Ni', MnO: 'Mn', FeO: 'Fe', CoO: 'Co', Fe2O3: 'Fe', Cr2O3: 'Cr', LaFeO3: 'Fe', BiFeO3: 'Fe', LaMnO3: 'Mn', LaCrO3: 'Cr', CuO: 'Cu' };
const DIRECT = new Set(['Cr2O3', 'LaMnO3', 'CuO']);                 // 排列不由 180° 超交换决定：只提示，不自动排
function reduced(s) {
  const c = {}; for (const a of s.atoms) c[a.el] = (c[a.el] || 0) + 1;
  const g = Object.values(c).reduce((a, b) => { while (b) [a, b] = [b, a % b]; return a; });
  return Object.keys(c).filter(e => e !== 'O').map(e => e + (c[e] / g > 1 ? c[e] / g : '')).join('') + (c.O ? 'O' + (c.O / g > 1 ? c.O / g : '') : '');
}
// 返回 null（不是已知的反铁磁体系）或 { name, signs: 每个原子的 +1 / −1 / 0，或 null（这个晶胞放不下，需要扩胞）}
export function afmPattern(s) {
  if (!s.lattice) return null;
  const f0 = reduced(s), name = Object.keys(AFM).find(k => k === f0 || reducedSame(k, f0));
  if (!name) return null;
  const el = AFM[name], M = s.atoms.map((a, i) => (a.el === el ? i : -1)).filter(i => i >= 0);
  if (DIRECT.has(name) || M.length > 200) return { name, el, signs: null, manual: true };
  // M–O–M 超交换（键角 > 115°）的两个金属应反平行
  const O = s.atoms.map((a, i) => (a.el === 'O' ? i : -1)).filter(i => i >= 0);
  const lim = 1.25 * (rcov(el) + rcov('O')), edges = M.map(() => new Set());
  for (const o of O) {
    const near = [];
    M.forEach((m, k) => { const d0 = cartToFrac([0, 1, 2].map(x => s.atoms[m]['xyz'[x]] - s.atoms[o]['xyz'[x]]), s.lattice);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const v = fracToCart(d0.map((t, i) => t - Math.round(t) + [a, b, c][i]), s.lattice); if (norm(v) < lim) near.push({ k, v }); } });
    for (const p of near) for (const q of near) if (p !== q && dot(p.v, q.v) / (norm(p.v) * norm(q.v)) < Math.cos(115 * Math.PI / 180)) edges[p.k].add(q.k);
  }
  const ok = (sg) => sg.every((x, i) => Math.abs(x) === 1 && [...edges[i]].every(j => sg[j] === -x)) && sg.reduce((a, b) => a + b, 0) === 0;
  const done = (sg) => { const signs = s.atoms.map(() => 0); M.forEach((m, k) => { signs[m] = sg[k]; }); return { name, el, signs }; };
  // ① 单一波矢的层状排列（岩盐的 AFM-II、钙钛矿的 G 型）
  const F = M.map(m => cartToFrac([s.atoms[m].x, s.atoms[m].y, s.atoms[m].z], s.lattice)), f1 = F[0];
  const r = [0, 1, 2, 3, 4], waves = []; for (const h of r) for (const k of r) for (const l of r) if (h || k || l) waves.push([h, k, l]);
  waves.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  for (const q of waves) { const sg = F.map(f => { const c = Math.cos(2 * Math.PI * dot(q, f.map((x, i) => x - f1[i]))); return Math.abs(Math.abs(c) - 1) < 0.05 ? Math.sign(c) : 0; }); if (ok(sg)) return done(sg); }
  // ② 网络连通时二着色是唯一的（刚玉结构的 Fe2O3）
  const sg = M.map(() => 0), todo = [0]; sg[0] = 1;
  while (todo.length) { const i = todo.pop(); for (const j of edges[i]) if (!sg[j]) { sg[j] = -sg[i]; todo.push(j); } }
  return ok(sg) ? done(sg) : { name, el, signs: null };
}
function reducedSame(a, b) { const p = (t) => [...t.matchAll(/([A-Z][a-z]?)(\d*)/g)].map(m => m[1] + (m[2] || 1)).sort().join(); return p(a) === p(b); }
