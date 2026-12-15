// 多组分体系：把两个或多个分子 / 离子按化学上合理的方式放在一起
//   · 反应物对（A 与 B 的反应、过渡态初猜）：找出各自的反应位点，让位点相对、保持合理距离，避免原子重叠
//   · 金属离子与有机分子：离子放在配位原子（羰基 O、sp² N、羟基 O…）孤对电子方向上，按离子半径给出 M–L 距离
//   · 水合 / 溶剂化：中心离子周围按理想多面体放 n 个溶剂分子，配位原子朝向中心
// 只做几何初猜：结果用于 xTB 预优化或 DFT 优化 / 过渡态搜索的起点，并给出电荷、多重度与下一步建议。
import { makeStructure, cloneStructure, centroid, formula, electronCount, add, sub, scale, norm, cross, dot, bonds } from './structure.js';
import { normalizeSymbol, Z, rcov, isMetal, isTransitionMetal, isLanthanide } from './elements.js';

// ---------- 离子识别 ----------
export const CN_EL = { 铈: 'Ce', 铁: 'Fe', 铜: 'Cu', 锌: 'Zn', 钴: 'Co', 镍: 'Ni', 锰: 'Mn', 铬: 'Cr', 钠: 'Na', 钾: 'K', 钙: 'Ca', 镁: 'Mg', 锂: 'Li', 银: 'Ag', 金: 'Au', 铂: 'Pt', 钯: 'Pd',
  铝: 'Al', 钛: 'Ti', 钒: 'V', 铅: 'Pb', 汞: 'Hg', 镉: 'Cd', 镧: 'La', 铀: 'U', 钌: 'Ru', 铑: 'Rh', 铱: 'Ir', 锆: 'Zr', 铕: 'Eu', 钆: 'Gd', 铽: 'Tb', 镱: 'Yb', 钐: 'Sm', 钕: 'Nd',
  钪: 'Sc', 钇: 'Y', 锡: 'Sn', 铋: 'Bi', 铊: 'Tl', 钡: 'Ba', 锶: 'Sr', 铯: 'Cs', 铷: 'Rb', 钼: 'Mo', 钨: 'W', 铪: 'Hf', 锇: 'Os', 铼: 'Re', 镓: 'Ga', 铟: 'In', 氯: 'Cl', 溴: 'Br', 碘: 'I', 氟: 'F' };
const CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8 };
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
// 常见单原子离子（化学式）：Ce4+、Fe3+、Cu2+、Na+、Cl-、Ce(IV)、Fe^3+、Ce⁴⁺
const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-' };
export function normalizeSup(t) { return String(t || '').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]/g, c => SUP[c]); }
export function parseIon(token) {
  const t = normalizeSup(token).trim();
  let m = t.match(/(?:^|[^A-Za-z])([A-Z][a-z]?)\s*\^?\s*\(?\s*(\d?)\s*([+-])\s*\)?(?![A-Za-z0-9])/) || t.match(/^([A-Z][a-z]?)\s*\^?\s*\(?\s*(\d?)\s*([+-])\s*\)?$/);
  if (m && Z(m[1])) return { el: normalizeSymbol(m[1]), charge: (m[3] === '-' ? -1 : 1) * (+m[2] || 1) };
  m = t.match(/(?:^|[^A-Za-z])([A-Z][a-z]?)\s*\(\s*(I{1,3}|IV|VI{0,3}|V)\s*\)/) || t.match(/^([A-Z][a-z]?)\s*\(\s*(I{1,3}|IV|VI{0,3}|V)\s*\)/);
  if (m && Z(m[1])) return { el: normalizeSymbol(m[1]), charge: ROMAN[m[2]] };
  // 中文：四价铈离子、三价铁、Ce 四价
  m = t.match(/([一二两三四五六七八])价\s*([一-龥])(?:离子)?/);
  if (m && CN_EL[m[2]]) return { el: CN_EL[m[2]], charge: CN_NUM[m[1]] };
  m = t.match(/亚铁离子/); if (m) return { el: 'Fe', charge: 2 };
  m = t.match(/亚铜离子/); if (m) return { el: 'Cu', charge: 1 };
  m = t.match(/^([一-龥])离子$/); if (m && CN_EL[m[1]]) { const d = { Na: 1, K: 1, Li: 1, Ag: 1, Cs: 1, Rb: 1, Ca: 2, Mg: 2, Zn: 2, Cu: 2, Ba: 2, Sr: 2, Ni: 2, Co: 2, Cd: 2, Hg: 2, Pb: 2, Mn: 2, Al: 3, Fe: 3, Cr: 3, La: 3, Ce: 3, Cl: -1, Br: -1, I: -1, F: -1 }[CN_EL[m[1]]]; if (d) return { el: CN_EL[m[1]], charge: d }; }
  return null;
}
// 金属离子的未成对电子数（高自旋，八面体近似；只用于给出默认多重度，界面会提示核对）
const VALENCE_E = (el) => { const z = Z(el); if (z >= 21 && z <= 30) return z - 18; if (z >= 39 && z <= 48) return z - 36; if (z >= 72 && z <= 80) return z - 68; if (z >= 57 && z <= 71) return z - 54; return null; };
export function ionUnpaired(el, charge) {
  if (!isMetal(el) || charge <= 0) return 0;
  if (isLanthanide(el)) { const nf = Math.max(0, Math.min(14, Z(el) - 57 + (3 - charge))); return nf <= 7 ? nf : 14 - nf; }   // Ln³⁺ 为 4fⁿ，n = Z − 57
  if (isTransitionMetal(el)) {
    const nd = Math.max(0, Math.min(10, VALENCE_E(el) - charge));
    if (Z(el) > 36) return [0, 1, 2, 3, 2, 1, 0, 1, 0, 1, 0][nd];   // 4d/5d：八面体低自旋（d⁸ 取平面四方 0）
    return nd <= 5 ? nd : 10 - nd;                                 // 3d：高自旋
  }
  return 0;
}

// ---------- 反应位点 ----------
// 返回按“适合作为配位 / 反应位点”排序的原子：羰基 O > sp² N（无 H，2 个邻居）> 自由基 O > 羟基 O / 醚 O > 胺 N > S > 卤素
export function reactiveSites(s, { forIon = true } = {}) {
  const B = bonds(s);
  const nb = s.atoms.map(() => []);
  for (const [i, j] of B) { nb[i].push(j); nb[j].push(i); }
  const out = [];
  s.atoms.forEach((a, i) => {
    const n = nb[i].length, el = a.el, hN = nb[i].filter(j => s.atoms[j].el === 'H').length;
    let score = 0, why = '';
    if (el === 'O' && n === 1 && s.atoms[nb[i][0]].el !== 'H') { score = 10; why = '羰基 / 端基 O'; }
    else if (el === 'O' && n === 0) { score = 9; why = '孤立 O'; }
    else if (el === 'N' && n === 2 && !hN) { score = 9; why = 'sp² N（孤对电子）'; }
    else if (el === 'O' && n === 2 && hN === 1) { score = 7; why = '羟基 O'; }
    else if (el === 'O' && n === 2 && hN === 0) { score = 6; why = '醚 / 酯 O'; }
    else if (el === 'O' && n === 2 && hN === 2) { score = 7; why = '水 O'; }
    else if (el === 'N' && n === 3 && hN >= 1) { score = 5; why = '胺 N'; }
    else if (el === 'N' && n === 1) { score = 8; why = '腈 N'; }
    else if (el === 'S' && n <= 2) { score = 6; why = 'S'; }
    else if (['F', 'Cl', 'Br', 'I'].includes(el) && n <= 1) { score = 3; why = '卤素'; }
    else if (el === 'P' && n === 3) { score = 5; why = '膦 P'; }
    else if (!forIon && el === 'C' && n === 1) { score = 6; why = '端基 C'; }
    if (score) {
      // 孤对电子方向：从邻居中心指向该原子；没有邻居时取远离质心的方向
      let dir;
      if (n) { const c = scale(nb[i].reduce((p, j) => add(p, [s.atoms[j].x, s.atoms[j].y, s.atoms[j].z]), [0, 0, 0]), 1 / n); dir = sub([a.x, a.y, a.z], c); }
      else dir = sub([a.x, a.y, a.z], centroid(s));
      if (norm(dir) < 1e-6) dir = [0, 0, 1];
      // 线形 X–O（两个邻居共线时，如醚 O 不会）——对于 n===2 的平面 sp² N，方向即平分线反向，已由中心差给出
      if (n === 2) { const d1 = sub([a.x, a.y, a.z], [s.atoms[nb[i][0]].x, s.atoms[nb[i][0]].y, s.atoms[nb[i][0]].z]), d2 = sub([a.x, a.y, a.z], [s.atoms[nb[i][1]].x, s.atoms[nb[i][1]].y, s.atoms[nb[i][1]].z]); const bis = add(scale(d1, 1 / norm(d1)), scale(d2, 1 / norm(d2))); if (norm(bis) > 0.2) dir = bis; else { dir = cross(d1, [0.3, 0.7, 0.2]); } }
      // 空间位阻：方向上 2.5 Å 处与其他原子的最近距离越大越好
      const probe = add([a.x, a.y, a.z], scale(dir, 2.4 / norm(dir)));
      const crowd = Math.min(9, ...s.atoms.map((b, k) => (k === i ? 9 : norm(sub(probe, [b.x, b.y, b.z])))));
      out.push({ i, el, score: score + Math.min(1.5, crowd - 1.2), why, dir: scale(dir, 1 / norm(dir)) });
    }
  });
  return out.sort((p, q) => q.score - p.score);
}

// ---------- 几何工具 ----------
function rotFromTo(u, v) {
  // 旋转矩阵把单位向量 u 转到 v（Rodrigues）
  const c = dot(u, v);
  if (c > 1 - 1e-9) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (c < -1 + 1e-9) { let ax = cross(u, [1, 0, 0]); if (norm(ax) < 1e-3) ax = cross(u, [0, 1, 0]); ax = scale(ax, 1 / norm(ax)); return rotAxis(ax, Math.PI); }
  const ax = cross(u, v); return rotAxis(scale(ax, 1 / norm(ax)), Math.acos(Math.max(-1, Math.min(1, c))));
}
function rotAxis([x, y, z], t) {
  const c = Math.cos(t), s = Math.sin(t), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
const mv = (R, p) => [R[0][0] * p[0] + R[0][1] * p[1] + R[0][2] * p[2], R[1][0] * p[0] + R[1][1] * p[1] + R[1][2] * p[2], R[2][0] * p[0] + R[2][1] * p[1] + R[2][2] * p[2]];
function transformed(s, R, origin, shift) {
  return s.atoms.map(a => { const p = mv(R, sub([a.x, a.y, a.z], origin)); return { ...a, x: p[0] + shift[0], y: p[1] + shift[1], z: p[2] + shift[2] }; });
}
const pos = (a) => [a.x, a.y, a.z];
function minDist(A, Bs) { let m = Infinity; for (const a of A) for (const b of Bs) { const d = norm(sub(pos(a), pos(b))); if (d < m) m = d; } return m; }
function clashScore(A, Bs) { let sc = 0; for (const a of A) for (const b of Bs) { const d = norm(sub(pos(a), pos(b))); const lim = 0.85 * (rcov(a.el) + rcov(b.el)) + 0.9; if (d < lim) sc += (lim - d) ** 2; } return sc; }
// 金属离子与配位原子的距离（Å）：共价半径和 × 修正，限制在常见范围
export function ionLigandDistance(el, charge, donor) {
  const r = rcov(el) + rcov(donor);
  const k = isLanthanide(el) || ['Th', 'U', 'Ca', 'Sr', 'Ba', 'Na', 'K'].includes(el) ? 0.92 : 0.98;
  return Math.max(1.85, Math.min(2.75, r * k - (charge >= 3 ? 0.04 * (charge - 2) : 0)));
}
// 理想配位方向（单位向量），n = 1…12
export function idealDirections(n) {
  const T = { 1: [[0, 0, 1]], 2: [[0, 0, 1], [0, 0, -1]], 3: [[1, 0, 0], [-0.5, 0.866, 0], [-0.5, -0.866, 0]],
    4: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]], 6: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]],
    8: [[1, 1, 1], [1, 1, -1], [1, -1, 1], [1, -1, -1], [-1, 1, 1], [-1, 1, -1], [-1, -1, 1], [-1, -1, -1]] };
  if (T[n]) return T[n].map(v => scale(v, 1 / norm(v)));
  const out = []; const g = Math.PI * (3 - Math.sqrt(5));     // 斐波那契球面
  for (let i = 0; i < n; i++) { const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y); out.push([Math.cos(g * i) * r, y, Math.sin(g * i) * r]); }
  return out;
}

// ---------- 刚体工具 ----------
function centroidOf(atoms) { const c = [0, 0, 0]; for (const a of atoms) { c[0] += a.x; c[1] += a.y; c[2] += a.z; } return scale(c, 1 / Math.max(1, atoms.length)); }
// Horn 四元数法：找把 P 点集（加权）对准 Q 点集的旋转（P、Q 已各自去中心）；返回 3×3 矩阵
function bestRotation(P, Q, w = null) {
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  P.forEach((p, k) => { const wk = w ? w[k] : 1; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[i][j] += wk * p[i] * Q[k][j]; });
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
  const N = [[xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz], [zx - xz, xy + yx, -xx + yy - zz, yz + zy], [xy - yx, zx + xz, yz + zy, -xx - yy + zz]];
  const shift = 1 + Math.abs(xx) + Math.abs(yy) + Math.abs(zz) + Math.abs(xy) + Math.abs(xz) + Math.abs(yx) + Math.abs(yz) + Math.abs(zx) + Math.abs(zy);
  let q = [1, 0.1, 0.07, 0.03];
  for (let it = 0; it < 200; it++) { const r = [0, 1, 2, 3].map(i => N[i].reduce((s2, v, j) => s2 + v * q[j], 0) + shift * q[i]); const L = Math.hypot(...r); q = r.map(v => v / L); }
  const [a, b, c, d] = q;
  return [[a * a + b * b - c * c - d * d, 2 * (b * c - a * d), 2 * (b * d + a * c)], [2 * (b * c + a * d), a * a - b * b + c * c - d * d, 2 * (c * d - a * b)], [2 * (b * d - a * c), 2 * (c * d + a * b), a * a - b * b - c * c + d * d]];
}
// 把分子刚性地移到“锚点原子 → 目标位置”（ref：锚点下标；targets：对应的目标坐标；weights 可选）
function placeRigid(mol, refIdx, targets, weights = null) {
  const P0 = refIdx.map(i => (Array.isArray(i) ? i : pos(mol.atoms[i])));
  const cp = centroidOf(P0.map(p => ({ x: p[0], y: p[1], z: p[2] }))), cq = centroidOf(targets.map(p => ({ x: p[0], y: p[1], z: p[2] })));
  const R = bestRotation(P0.map(p => sub(p, cp)), targets.map(p => sub(p, cq)), weights);
  return mol.atoms.map(a => { const v = mv(R, sub(pos(a), cp)); return { ...a, x: v[0] + cq[0], y: v[1] + cq[1], z: v[2] + cq[2] }; });
}
const VDW = { H: 1.1, C: 1.7, N: 1.55, O: 1.52, F: 1.47, S: 1.8, P: 1.8, Cl: 1.75, Br: 1.85, I: 1.98 };
const vdw = (el) => VDW[el] || 2.0;
function neighborsOf(atoms) { const nb = atoms.map(() => []); for (let i = 0; i < atoms.length; i++) for (let j = i + 1; j < atoms.length; j++) { const d = norm(sub(pos(atoms[i]), pos(atoms[j]))); if (d > 0.1 && d < 1.15 * (rcov(atoms[i].el) + rcov(atoms[j].el))) { nb[i].push(j); nb[j].push(i); } } return nb; }

// ---------- 刚体“整理”（类似 GaussView Clean，但每个分子保持自身几何）：----------
// frags：[{ atoms, fixed }]；restraints：[{ a: [f, i], b: [f, j], d }]（配位键等目标距离）；center：溶剂向它聚拢
// 能量：分子间排斥（按范德华半径，氢键对允许靠近）+ 氢键吸引 + 约束距离 + 溶剂聚拢；随机刚体平移/转动 + 退火
export function relaxFragments(frags, { restraints = [], center = null, shell = null, iters = 5000, seed = 11 } = {}) {
  let rnd = seed >>> 0; const rand = () => ((rnd = (rnd * 1664525 + 1013904223) >>> 0) / 4294967296);
  const F = frags.map(f => ({ ...f, atoms: f.atoms.map(a => ({ ...a })) }));
  // 预计算：每个原子的类型（极性 H、受体）
  F.forEach(f => { const nb = neighborsOf(f.atoms); f.atoms.forEach((a, i) => { a._hd = a.el === 'H' && nb[i].some(j => ['O', 'N'].includes(f.atoms[j].el)); a._acc = ['O', 'N'].includes(a.el); a._metal = isMetal(a.el); a._q = f.charge || 0; }); });
  const rs = restraints.map(r => ({ ...r }));
  const pairE = (a, b) => {
    const d = norm(sub(pos(a), pos(b)));
    let e = 0, r0;
    if (a._metal || b._metal) {
      const m = a._metal ? a : b, o = a._metal ? b : a;
      r0 = o.el === 'H' ? (m._q < 0 ? 2.0 : 2.45) : o._acc ? (m._q < 0 ? 3.0 : 1.85) : 2.9;
    } else if ((a._hd && b._acc) || (b._hd && a._acc)) { r0 = 1.65; e -= 1.2 * Math.exp(-(((d - 1.9) / 0.35) ** 2)); }
    else if (a.el === 'H' && b.el === 'H') r0 = 2.0;
    else r0 = (a.el === 'H' || b.el === 'H' ? 0.82 : 0.87) * (vdw(a.el) + vdw(b.el));
    if (d < r0) e += 25 * (r0 - d) ** 2;
    return e;
  };
  const fragE = (k) => {
    let e = 0; const A = F[k].atoms;
    for (let l = 0; l < F.length; l++) if (l !== k) for (const a of A) for (const b of F[l].atoms) e += pairE(a, b);
    for (const r of rs) if (r.a[0] === k || r.b[0] === k) { const d = norm(sub(pos(F[r.a[0]].atoms[r.a[1]]), pos(F[r.b[0]].atoms[r.b[1]]))); e += 25 * (d - r.d) ** 2; }
    if (center && F[k].solvent) { const c = centroidOf(A); const R = F[k].shell || shell || 6; const dc = norm(sub(c, center)); if (dc > R) e += 0.6 * (dc - R) ** 2; }
    return e;
  };
  const total = () => { let e = 0; for (let k = 0; k < F.length; k++) e += fragE(k); return e / 2; };
  const movable = F.map((f, k) => (f.fixed ? -1 : k)).filter(k => k >= 0);
  if (!movable.length) return { frags: F, energy: total() };
  let T = 0.6;
  for (let it = 0; it < iters; it++) {
    const k = movable[Math.floor(rand() * movable.length)];
    const f = F[k]; const old = f.atoms.map(a => ({ x: a.x, y: a.y, z: a.z }));
    const e0 = fragE(k);
    const step = 0.35 * (1 - it / iters) + 0.04;
    const c = centroidOf(f.atoms);
    // 有约束的分子绕约束原子转动（保持配位距离），其余绕质心
    const piv = rs.find(r => r.a[0] === k || r.b[0] === k);
    const pv = piv ? pos(f.atoms[piv.a[0] === k ? piv.a[1] : piv.b[1]]) : c;
    let ax = [rand() - 0.5, rand() - 0.5, rand() - 0.5]; ax = scale(ax, 1 / (norm(ax) || 1));
    const R = rotAxis(ax, (rand() - 0.5) * step * 1.4);
    const t = [(rand() - 0.5) * step, (rand() - 0.5) * step, (rand() - 0.5) * step];
    for (const a of f.atoms) { const v = add(mv(R, sub(pos(a), pv)), add(pv, t)); a.x = v[0]; a.y = v[1]; a.z = v[2]; }
    const e1 = fragE(k);
    if (!(e1 <= e0 || rand() < Math.exp(-(e1 - e0) / Math.max(1e-3, T)))) f.atoms.forEach((a, i) => { a.x = old[i].x; a.y = old[i].y; a.z = old[i].z; });
    T *= 0.9985;
  }
  return { frags: F, energy: total() };
}

// ---------- 配位数与几何 ----------
const CN = { Ce: { 4: 8, 3: 9 }, La: 9, Pr: 9, Nd: 9, Sm: 8, Eu: 8, Gd: 8, Tb: 8, Dy: 8, Ho: 8, Er: 8, Tm: 8, Yb: 8, Lu: 8, Th: 9, U: 8, Y: 8, Sc: 6,
  Fe: 6, Co: 6, Ni: 6, Mn: 6, Cr: 6, V: 6, Ti: 6, Cu: { 2: 6, 1: 4 }, Zn: 6, Mg: 6, Ca: 7, Sr: 8, Ba: 8, Li: 4, Na: 6, K: 7, Rb: 8, Cs: 8, Al: 6, Ga: 6, In: 6,
  Pd: 4, Pt: 4, Au: { 3: 4, 1: 2 }, Ag: 4, Hg: 2, Cd: 6, Pb: 6, Sn: 6, Bi: 8, Ru: 6, Rh: 6, Ir: 6, Os: 6, Mo: 6, W: 6, Zr: 8, Hf: 8 };
const SQUARE = new Set(['Pd2', 'Pt2', 'Au3', 'Ni2sq']);
export function coordinationNumber(el, charge) { const v = CN[el]; if (v == null) return charge < 0 ? 6 : 6; return typeof v === 'object' ? (v[charge] || Object.values(v)[0]) : v; }
function polyhedron(n, el, charge) {
  if (n === 4 && SQUARE.has(el + charge)) return [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
  if (n === 8) { // 四方反棱柱（比立方体更接近 8 配位镧系 / 锕系）
    const out = [], h = 0.58, r = Math.sqrt(1 - h * h);
    for (let k = 0; k < 4; k++) { const t = k * Math.PI / 2; out.push([r * Math.cos(t), r * Math.sin(t), h]); }
    for (let k = 0; k < 4; k++) { const t = k * Math.PI / 2 + Math.PI / 4; out.push([r * Math.cos(t), r * Math.sin(t), -h]); }
    return out;
  }
  if (n === 9) { // 三帽三棱柱
    const out = [], h = 0.68, r = Math.sqrt(1 - h * h);
    for (let k = 0; k < 3; k++) { const t = k * 2 * Math.PI / 3; out.push([r * Math.cos(t), r * Math.sin(t), h], [r * Math.cos(t), r * Math.sin(t), -h]); }
    for (let k = 0; k < 3; k++) { const t = k * 2 * Math.PI / 3 + Math.PI / 3; out.push([Math.cos(t), Math.sin(t), 0]); }
    return out;
  }
  if (n === 7) { const out = [[0, 0, 1], [0, 0, -1]]; for (let k = 0; k < 5; k++) { const t = k * 2 * Math.PI / 5; out.push([Math.cos(t), Math.sin(t), 0]); } return out; }
  if (n === 5) return [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-0.5, 0.866, 0], [-0.5, -0.866, 0]];
  return idealDirections(n);
}
const ang = (u, v) => Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (norm(u) * norm(v)))));
// 分子上的配体位点：两齿（羧酸根 / α-羰基酸 / 1,2-二醇 / 联吡啶式 N,N…）或单齿
export function donorSets(mol) {
  const atoms = mol.atoms, nb = neighborsOf(atoms), sites = reactiveSites(mol);
  const score = new Map(sites.map(s => [s.i, s]));
  const pathLen = (i, j) => { const seen = new Map([[i, 0]]), q = [i]; while (q.length) { const x = q.shift(); if (x === j) return seen.get(x); if (seen.get(x) >= 4) continue; for (const y of nb[x]) if (!seen.has(y)) { seen.set(y, seen.get(x) + 1); q.push(y); } } return 99; };
  const out = [];
  const don = sites.filter(s => ['O', 'N', 'S'].includes(s.el)).slice(0, 10);
  for (let a = 0; a < don.length; a++) for (let b = a + 1; b < don.length; b++) {
    const i = don[a].i, j = don[b].i, d = norm(sub(pos(atoms[i]), pos(atoms[j]))), pl = pathLen(i, j);
    if (d > 2.0 && d < 3.3 && pl >= 2 && pl <= 4) {
      // 两齿：孤对方向大致同向（都朝分子外的同一侧）
      const v = add(don[a].dir, don[b].dir);
      if (norm(v) < 0.6) continue;
      out.push({ atoms: [i, j], els: [atoms[i].el, atoms[j].el], ring: pl + 2, score: don[a].score + don[b].score + (pl === 3 ? 3 : pl === 2 ? 1 : 2), dir: scale(v, 1 / norm(v)), why: `${atoms[i].el}${i + 1}、${atoms[j].el}${j + 1} 两齿螯合（${pl + 2} 元环）` });
    }
  }
  for (const s of don) out.push({ atoms: [s.i], els: [s.el], score: s.score, dir: s.dir, why: `${s.el}${s.i + 1}（${s.why}）单齿` });
  void score;
  return out.sort((p, q) => q.score - p.score);
}
// 羧酸去质子（配位到高价金属时常见）：去掉 COOH 上的 H，返回新的分子与减少的电荷
export function deprotonateAcids(mol) {
  const atoms = mol.atoms, nb = neighborsOf(atoms), drop = new Set();
  atoms.forEach((a, i) => {
    if (a.el !== 'H') return; const o = nb[i].find(j => atoms[j].el === 'O'); if (o == null) return;
    const c = nb[o].find(j => atoms[j].el === 'C'); if (c == null) return;
    if (nb[c].some(j => j !== o && atoms[j].el === 'O' && nb[j].length === 1)) drop.add(i);
  });
  return { structure: makeStructure(atoms.filter((_, i) => !drop.has(i)), null, mol.title), removed: drop.size };
}

// ---------- 组装 ----------
// parts: [{ structure, charge, multiplicity, label, ion: {el, charge} | null, count, solvent }]
// mode: 'reaction'（反应物对 / 过渡态初猜）、'complex'（配位 / 非共价复合物）、'solvate'（中心 + 溶剂壳）
// 有金属离子时：离子为中心；有机配体按“两齿 > 单齿”占据配位多面体的顶点；剩余顶点由水（溶剂）补满第一配位层；
//   多出的水放进第二层，与第一层水形成氢键；最后整体做刚体整理（保持每个分子几何，消除重叠、形成氢键）
// 没有金属时：两个反应物的反应位点相对；水分子与杂原子形成氢键包在周围
export function assembleComplex(parts, { mode = 'complex', distance = null, ts = false, deprotonate = false, relax = true, seed = 0 } = {}) {
  if (!parts.length) throw new Error('没有组分');
  const notes = [], placed = [];
  const isSolv = (p) => p.solvent || /^(水|H2O|water|水分子|甲醇|methanol|乙腈|acetonitrile|氨|NH3|DMSO)$/i.test(String(p.label || '').trim());
  const items = [];
  for (const p of parts) for (let k = 0; k < Math.max(1, Math.min(60, p.count || 1)); k++) items.push({ ...p, solvent: isSolv(p) });
  const metals = items.filter(p => p.ion && isMetal(p.ion.el));
  const ions = items.filter(p => p.ion);
  const frags = [];          // { atoms, label, fixed, solvent, shell, charge }
  const restraints = [];
  let chargeShift = 0;
  if (ions.length) {
    const C = (metals[0] || ions[0]);
    const cIon = C.ion;
    frags.push({ atoms: [{ el: cIon.el, x: 0, y: 0, z: 0 }], label: C.label, fixed: true, charge: cIon.charge });
    const ligs = items.filter(p => p !== C && !p.solvent && !p.ion);
    const solv = items.filter(p => p !== C && p.solvent);
    const others = items.filter(p => p !== C && p.ion);
    const cn = cIon.charge > 0 ? coordinationNumber(cIon.el, cIon.charge) : Math.min(8, solv.length || 6);
    const verts = polyhedron(cn, cIon.el, cIon.charge).map(v => scale(v, 1 / norm(v)));
    const free = verts.map((_, i) => i);
    const takeVertex = (dir) => { let best = free[0], bd = -9; for (const i of free) { const dd = dot(verts[i], dir); if (dd > bd) { bd = dd; best = i; } } free.splice(free.indexOf(best), 1); return verts[best]; };
    const takePair = (bite) => { // 两个相邻顶点，夹角接近螯合咬角
      let best = null; for (const i of free) for (const j of free) if (i < j) { const e = Math.abs(ang(verts[i], verts[j]) - bite); if (!best || e < best.e) best = { i, j, e }; }
      if (!best) return null; free.splice(free.indexOf(best.i), 1); free.splice(free.indexOf(best.j), 1); return [verts[best.i], verts[best.j]];
    };
    // 1) 有机配体
    for (const L of ligs) {
      let mol = L.structure;
      if (deprotonate && cIon.charge > 0) { const r = deprotonateAcids(mol); if (r.removed) { mol = r.structure; chargeShift -= r.removed; notes.push(`${L.label}：羧基去质子后以羧酸根配位（电荷 −${r.removed}）`); } }
      const sets = donorSets(mol);
      const fi = frags.length;
      if (!free.length || !sets.length) { frags.push({ atoms: mol.atoms.map(a => ({ ...a })), label: L.label, charge: L.charge || 0, solvent: false, shell: 6.5 }); continue; }
      const bi = sets.find(s => s.atoms.length === 2 && free.length >= 2);
      const set = bi || sets.find(s => s.atoms.length === 1) || sets[0];
      const dML = set.atoms.map((ai) => distance || ionLigandDistance(cIon.el, cIon.charge, mol.atoms[ai].el));
      let targets;
      if (set.atoms.length === 2) {
        const dOO = norm(sub(pos(mol.atoms[set.atoms[0]]), pos(mol.atoms[set.atoms[1]])));
        const bite = 2 * Math.asin(Math.min(0.99, dOO / (dML[0] + dML[1])));
        const pr = takePair(bite); targets = [scale(pr[0], dML[0]), scale(pr[1], dML[1])];
      } else targets = [scale(takeVertex(set.dir.map(v => -v)), dML[0])];
      // 第三个对准点：分子质心放在远离金属的方向，保证分子“朝外”
      const mid = scale(targets.reduce((p, q) => add(p, q), [0, 0, 0]), 1 / targets.length);
      const c = centroidOf(mol.atoms), donorC = centroidOf(set.atoms.map(i => mol.atoms[i]));
      const out = add(mid, scale(mid, norm(sub(c, donorC)) / (norm(mid) || 1)));
      const ats = placeRigid(mol, [...set.atoms, c], [...targets, out], [...set.atoms.map(() => 3), 1]);
      void donorC;
      frags.push({ atoms: ats, label: L.label, charge: L.charge || 0 });
      set.atoms.forEach((ai, k) => restraints.push({ a: [0, 0], b: [fi, ai], d: dML[k] }));
      placed.push(`${L.label} 通过 ${set.why} 配位到 ${cIon.el}，${cIon.el}–${set.els[0]} ${dML[0].toFixed(2)} Å`);
    }
    // 2) 溶剂：先补满第一配位层，再放第二层（与第一层的 H 形成氢键）
    const first = [];
    for (const W of solv) {
      const mol = W.structure; const fi = frags.length;
      const site = reactiveSites(mol)[0] || { i: 0, dir: [0, 0, 1], el: mol.atoms[0].el };
      if (free.length && (cIon.charge > 0)) {
        const v = takeVertex([0.13, 0.27, 0.95]);
        const d = ionLigandDistance(cIon.el, cIon.charge, site.el);
        const ats = placeRigid(mol, [site.i, add(pos(mol.atoms[site.i]), site.dir)], [scale(v, d), scale(v, d + 1)]);
        frags.push({ atoms: ats, label: W.label, solvent: true, shell: 3.0, charge: 0 }); first.push(fi);
        restraints.push({ a: [0, 0], b: [fi, site.i], d });
        continue;
      }
      if (cIon.charge < 0 && free.length) { // 阴离子：水的 H 指向阴离子
        const v = takeVertex([0.2, 0.3, 0.9]); const h = mol.atoms.findIndex(a => a.el === 'H');
        const ats = h >= 0 ? placeRigid(mol, [h, site.i], [scale(v, 2.2), scale(v, 3.15)]) : mol.atoms.map(a => ({ ...a, x: a.x + v[0] * 3, y: a.y + v[1] * 3, z: a.z + v[2] * 3 }));
        frags.push({ atoms: ats, label: W.label, solvent: true, shell: 3.6, charge: 0 }); first.push(fi); continue;
      }
      // 第二层：找一个暴露的极性 H（第一层水或配体上），沿 O–H 方向放氢键受体 O
      let best = null;
      const all = frags.flatMap((f, k) => f.atoms.map((a, i) => ({ a, k, i })));
      for (const { a, k, i } of all) {
        if (a.el !== 'H' || k === 0) continue;
        const host = frags[k].atoms; const nbi = neighborsOf(host)[i]; const o = nbi.find(j => ['O', 'N'].includes(host[j].el)); if (o == null) continue;
        const dir = sub(pos(a), pos(host[o])); const u = scale(dir, 1 / norm(dir));
        const p = add(pos(a), scale(u, 1.85));
        const crowd = Math.min(...all.map(x => norm(sub(p, pos(x.a)))));
        const used = frags.some(f => f.hbTo === `${k}:${i}`);
        const sc = crowd - (used ? 5 : 0) - 0.05 * norm(p);
        if (!best || sc > best.sc) best = { sc, p, u, key: `${k}:${i}` };
      }
      let ats;
      if (best && best.sc > 1.2) {
        // 受体 O 在 p，孤对方向指向 H（即 -u）
        ats = placeRigid(mol, [site.i, add(pos(mol.atoms[site.i]), site.dir)], [best.p, add(best.p, scale(best.u, -1))]);
      } else { const v = idealDirections(Math.max(12, solv.length))[frags.length % Math.max(12, solv.length)]; ats = mol.atoms.map(a => ({ ...a, x: a.x + v[0] * 5.2, y: a.y + v[1] * 5.2, z: a.z + v[2] * 5.2 })); }
      frags.push({ atoms: ats, label: W.label, solvent: true, shell: 6.0, charge: 0, hbTo: best?.key });
    }
    if (solv.length) placed.push(`${cIon.el}${cIon.charge > 0 ? cIon.charge + '+' : -cIon.charge + '-'} 第一配位层共 ${cn - free.length} 个配位原子（目标配位数 ${cn}），其中水 ${first.length} 个${solv.length > first.length ? `；另有 ${solv.length - first.length} 个水在第二层，与第一层水形成氢键` : ''}`);
    if (free.length && cIon.charge > 0) notes.push(`${cIon.el} 第一配位层还有 ${free.length} 个空位（配位数 ${cn}），可增加水分子数量补满`);
    for (const O of others) { const v = idealDirections(8)[frags.length % 8]; frags.push({ atoms: [{ el: O.ion.el, x: v[0] * 5.5, y: v[1] * 5.5, z: v[2] * 5.5 }], label: O.label, solvent: true, shell: 6, charge: O.ion.charge }); }
  } else {
    // 没有离子：反应物对（沿用位点相对的放置），溶剂包在外面
    const mols = items.filter(p => !p.solvent), solv = items.filter(p => p.solvent);
    const host = [...mols].sort((a, b) => b.structure.atoms.length - a.structure.atoms.length)[0] || solv.shift();
    const c0 = centroidOf(host.structure.atoms);
    frags.push({ atoms: host.structure.atoms.map(a => ({ ...a, x: a.x - c0[0], y: a.y - c0[1], z: a.z - c0[2] })), label: host.label, fixed: true, charge: host.charge || 0 });
    const hostS = makeStructure(frags[0].atoms.map(a => ({ ...a })));
    const hs = reactiveSites(hostS, { forIon: false });
    const used = new Set();
    for (const p of mols.filter(x => x !== host)) {
      const site = hs.find(x => !used.has(x.i)) || hs[0] || { i: 0, dir: [0, 0, 1], el: hostS.atoms[0].el, why: '' }; used.add(site.i);
      const g = p.structure, gs = reactiveSites(g, { forIon: false })[0] || { i: 0, dir: [0, 0, 1], el: g.atoms[0].el, why: '' };
      const d = distance || (ts ? 2.2 : 2.9);
      const anchor = pos(hostS.atoms[site.i]), tgt = add(anchor, scale(site.dir, d));
      const ats = placeRigid(g, [gs.i, add(pos(g.atoms[gs.i]), gs.dir)], [tgt, add(tgt, scale(site.dir, -1))]);
      const fi = frags.length; frags.push({ atoms: ats, label: p.label, charge: p.charge || 0 });
      restraints.push({ a: [0, site.i], b: [fi, gs.i], d });
      placed.push(`${p.label} 的 ${gs.el}${gs.i + 1}${gs.why ? '（' + gs.why + '）' : ''} 对准 ${host.label} 的 ${site.el}${site.i + 1}${site.why ? '（' + site.why + '）' : ''}，间距 ${d.toFixed(2)} Å`);
    }
    // 溶剂：围绕所有杂原子形成氢键
    const shellR = Math.max(4.5, ...frags.flatMap(f => f.atoms.map(a => norm(pos(a))))) + 2.2;
    solv.forEach((W, k) => {
      const v = idealDirections(Math.max(solv.length, 4))[k];
      const all = frags.flatMap(f => f.atoms);
      // 找朝向 v 的最外侧杂原子
      let acc = null; for (const a of all) if (['O', 'N'].includes(a.el)) { const sc = dot(pos(a), v); if (!acc || sc > acc.sc) acc = { a, sc }; }
      const base = acc && acc.sc > 0 ? add(pos(acc.a), scale(v, 2.9)) : scale(v, shellR);
      const ats = W.structure.atoms.map(a => ({ ...a })); const c = centroidOf(ats);
      frags.push({ atoms: ats.map(a => ({ ...a, x: a.x - c[0] + base[0], y: a.y - c[1] + base[1], z: a.z - c[2] + base[2] })), label: W.label, solvent: true, shell: shellR, charge: 0 });
    });
    if (solv.length) placed.push(`${solv.length} 个溶剂分子围绕在外层，与杂原子形成氢键`);
  }
  // 整理：消除重叠、形成氢键（每个分子保持自身几何）
  let relaxed = frags;
  if (relax && frags.length > 1) {
    const r = relaxFragments(frags, { restraints, center: [0, 0, 0], iters: Math.min(30000, 2500 + 900 * frags.length), seed: 11 + 7919 * seed });
    relaxed = r.frags;
    notes.push('已做刚体整理（类似 GaussView 的 Clean，但每个分子保持自身构型）：消除原子重叠、溶剂与配体形成氢键，配位距离保持不变');
  }
  const atoms = relaxed.flatMap((f, k) => f.atoms.map(a => ({ el: a.el, x: a.x, y: a.y, z: a.z, frag: k })));
  // 电荷与多重度
  const charge = items.reduce((q, p) => q + (p.ion ? p.ion.charge : (p.charge || 0)), 0) + chargeShift;
  let unp = items.reduce((n, p) => n + (p.ion ? ionUnpaired(p.ion.el, p.ion.charge) : Math.max(0, (p.multiplicity || 1) - 1)), 0);
  const s = makeStructure(atoms.map(({ frag, ...a }) => a), null, [...new Set(relaxed.map(f => f.label))].join(' + '));
  const ne = electronCount(s, charge);
  if ((ne + unp) % 2) { unp = unp ? unp - 1 : 1; notes.push('按总电子数奇偶修正了未成对电子数'); }
  s.charge = charge; s.multiplicity = unp + 1; s.fragments = atoms.map(a => a.frag);
  const mets = items.filter(p => p.ion && isMetal(p.ion.el));
  if (mets.length) notes.push(`多重度按 ${[...new Set(mets.map(p => `${p.ion.el}${p.ion.charge}+（${ionUnpaired(p.ion.el, p.ion.charge)} 个未成对电子${isLanthanide(p.ion.el) ? '，4f' : Z(p.ion.el) > 36 ? '，低自旋' : '，高自旋'}）`))].join('、')} 估计，请结合实际自旋态核对`);
  if (mode === 'reaction' || ts) notes.push(ts ? '这是过渡态搜索的“反应前复合物”初猜：建议先用 xTB 做约束扫描（逐步缩短反应位点距离）找能量最高点，再用 Gaussian Opt=(TS,CalcFC,NoEigenTest) + Freq 确认唯一虚频，最后 IRC 验证；或者分别优化反应物与产物后用 QST2/QST3' : '反应物复合物初猜：建议先用 xTB（GFN2，含溶剂可加 --alpb water）预优化，再做 DFT 优化');
  if (mets.some(p => isLanthanide(p.ion.el) || Z(p.ion.el) > 36)) notes.push(`含 ${[...new Set(mets.map(p => p.ion.el))].join('、')}：Gaussian 中请对该元素用赝势基组（如 def2-TZVP 自带 ECP，或 Gen/GenECP），镧系元素可考虑 Stuttgart 大核 ECP`);
  const nW = items.filter(p => p.solvent).length;
  if (nW >= 6) notes.push(`含 ${nW} 个显式溶剂分子：第一层通常保留显式水，外层建议改用隐式溶剂（SMD / ALPB）以节省机时；构象较多时可先用 CREST（-qcg 或固定溶质）采样`);
  // 约束对换成全局原子序号（0 起），供 xTB 预优化保持反应 / 配位距离
  const off = []; relaxed.reduce((n, f, k) => { off[k] = n; return n + f.atoms.length; }, 0);
  const pairs = restraints.map(r => ({ i: off[r.a[0]] + r.a[1], j: off[r.b[0]] + r.b[1], d: r.d })).filter(p => p.i !== p.j);
  return { structure: s, charge, multiplicity: unp + 1, notes, placed, formula: formula(s), restraints, pairs };
}

// 已有结构（多个互不成键的分子）做刚体整理：用于“结构工具 → 整理多分子体系”
export function cleanClusters(structure, { iters = 6000 } = {}) {
  if (structure.lattice) throw new Error('周期性结构不适用');
  const atoms = structure.atoms, nb = neighborsOf(atoms);
  const comp = new Array(atoms.length).fill(-1); let nc = 0;
  for (let i = 0; i < atoms.length; i++) { if (comp[i] >= 0) continue; const q = [i]; comp[i] = nc; while (q.length) { const x = q.pop(); for (const y of nb[x]) if (comp[y] < 0) { comp[y] = nc; q.push(y); } } nc++; }
  if (nc < 2) return { structure, moved: 0, fragments: 1 };
  // 单原子金属与邻近配位原子之间不算成键（用约束保持距离）
  const frags = []; const map = [];
  for (let k = 0; k < nc; k++) { const idx = atoms.map((_, i) => i).filter(i => comp[i] === k); map.push(idx); frags.push({ atoms: idx.map(i => ({ ...atoms[i] })), fixed: false }); }
  const big = frags.reduce((b, f, k) => (f.atoms.length > frags[b].atoms.length ? k : b), 0); frags[big].fixed = true;
  const metals = frags.map((f, k) => (f.atoms.length === 1 && isMetal(f.atoms[0].el) ? k : -1)).filter(k => k >= 0);
  const restraints = [];
  for (const m of metals) { const M = frags[m].atoms[0]; frags.forEach((f, k) => { if (k === m) return; f.atoms.forEach((a, i) => { if (['O', 'N', 'S'].includes(a.el)) { const d = norm(sub(pos(a), pos(M))); if (d < 3.0) restraints.push({ a: [m, 0], b: [k, i], d: Math.max(d, ionLigandDistance(M.el, 3, a.el) - 0.1) }); } }); }); frags[m].fixed = m === big; }
  frags.forEach((f, k) => { if (!f.fixed && f.atoms.length <= 4 && f.atoms.some(a => a.el === 'O')) f.solvent = true; });
  const c = centroidOf(frags[big].atoms);
  const r = relaxFragments(frags, { restraints, center: c, shell: 7, iters });
  const out = cloneStructure(structure);
  r.frags.forEach((f, k) => map[k].forEach((ai, j) => { out.atoms[ai].x = f.atoms[j].x; out.atoms[ai].y = f.atoms[j].y; out.atoms[ai].z = f.atoms[j].z; }));
  return { structure: out, fragments: nc, moved: nc - 1 };
}
