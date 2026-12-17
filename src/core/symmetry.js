// 晶体对称性的最小实现：平移对称（是不是原胞）、点群操作、不可约 k 点、晶格类型识别。
// 用途：能带路径与晶胞是否匹配、把惯用胞换成原胞、给杂化泛函能带生成“带权重网格 + 零权重路径”的 KPOINTS。
import { det3, dot, fracToCart, inv3, makeStructure, norm } from './structure.js';

const wrap = (v) => { const t = v - Math.floor(v); return t > 1 - 1e-9 ? 0 : t; };
const matVec = (R, f) => R.map(r => r[0] * f[0] + r[1] * f[1] + r[2] * f[2]);
const fracs = (s) => { const M = inv3(s.lattice); return s.atoms.map(a => [0, 1, 2].map(k => wrap(a.x * M[0][k] + a.y * M[1][k] + a.z * M[2][k]))); };
// 同一种原子：元素相同，且（给了标签时）标签相同，例如反铁磁里自旋向上与向下的同种元素
const classes = (s, tags) => s.atoms.map((a, i) => a.el + (tags ? '|' + tags[i] : ''));

// 操作 (R, t) 是否把结构映射到自身
function maps(F, cls, L, R, t, tol) {
  return F.every((f, i) => {
    const g = matVec(R, f).map((v, k) => v + t[k]);
    return F.some((h, j) => cls[j] === cls[i] && norm(fracToCart(h.map((v, k) => { const d = v - g[k]; return d - Math.round(d); }), L)) < tol);
  });
}
const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
// 候选平移：把数目最少的那种原子里的第一个映射到同类原子
function candidates(F, cls, R) {
  const count = {}; for (const c of cls) count[c] = (count[c] || 0) + 1;
  const rare = Object.keys(count).sort((a, b) => count[a] - count[b])[0];
  const idx = cls.map((c, i) => (c === rare ? i : -1)).filter(i => i >= 0);
  const g = matVec(R, F[idx[0]]);
  return idx.map(j => F[j].map((v, k) => wrap(v - g[k])));
}
// 晶胞内的纯平移（分数坐标，含零平移）：多于 1 个说明不是原胞
export function translations(s, { tol = 0.05, tags = null } = {}) {
  const F = fracs(s), cls = classes(s, tags);
  return candidates(F, cls, I3).filter(t => maps(F, cls, s.lattice, I3, t, tol));
}
// 空间群操作的旋转部分（分数坐标下的整数矩阵）
export function pointOps(s, { tol = 0.05, tags = null } = {}) {
  const L = s.lattice, G = L.map(u => L.map(v => dot(u, v)));
  const F = fracs(s), cls = classes(s, tags), v = [-1, 0, 1], cols = [];
  for (const a of v) for (const b of v) for (const c of v) if (a || b || c) cols.push([a, b, c]);
  const len = (x, y) => { let t = 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) t += x[i] * G[i][j] * y[j]; return t; };
  const near = (x, y) => Math.abs(x - y) < 0.02 * Math.sqrt(G[0][0] * G[1][1]) + 1e-6;
  const byCol = [0, 1, 2].map(i => cols.filter(c => near(len(c, c), G[i][i])));
  const ops = [];
  for (const a of byCol[0]) for (const b of byCol[1]) if (near(len(a, b), G[0][1])) for (const c of byCol[2]) {
    if (!near(len(a, c), G[0][2]) || !near(len(b, c), G[1][2])) continue;
    const R = [0, 1, 2].map(k => [a[k], b[k], c[k]]);
    if (Math.abs(det3(R)) !== 1) continue;
    if (candidates(F, cls, R).some(t => maps(F, cls, L, R, t, tol))) ops.push(R);
  }
  return ops;
}

// Γ 中心网格的不可约 k 点与权重：[{ k: [kx, ky, kz], w }]，包含时间反演
export function irreducibleMesh(s, mesh, { tags = null } = {}) {
  // k 空间的变换是实空间旋转的转置（逆也在群里，取转置即可遍历整个群）
  const ops = pointOps(s, { tags }).map(R => [0, 1, 2].map(i => [R[0][i], R[1][i], R[2][i]]));
  const [n1, n2, n3] = mesh, id = (a, b, c) => ((a % n1 + n1) % n1) + n1 * (((b % n2 + n2) % n2) + n2 * ((c % n3 + n3) % n3));
  const seen = new Uint8Array(n1 * n2 * n3), out = [];
  for (let c = 0; c < n3; c++) for (let b = 0; b < n2; b++) for (let a = 0; a < n1; a++) {
    if (seen[id(a, b, c)]) continue;
    let w = 0;
    for (const R of ops) {
      const q = matVec(R, [a / n1, b / n2, c / n3]).map((x, i) => x * mesh[i]);
      if (q.some(x => Math.abs(x - Math.round(x)) > 1e-6)) continue;     // 这个操作不保持网格（a、b 方向格点数不同）
      for (const sg of [1, -1]) { const j = id(...q.map(x => sg * Math.round(x))); if (!seen[j]) { seen[j] = 1; w++; } }
    }
    const fold = (x, n) => (x > n / 2 ? x / n - 1 : x / n);
    out.push({ k: [fold(a, n1), fold(b, n2), fold(c, n3)], w });
  }
  return out;
}

// 晶格类型（只认内置能带路径适用的几种）：'sc' | 'fcc' | 'bcc' | 'hex' | null
export function latticeType(L) {
  const len = L.map(norm), ang = [[1, 2], [0, 2], [0, 1]].map(([i, j]) => Math.acos(dot(L[i], L[j]) / (len[i] * len[j])) * 180 / Math.PI);
  const eq = (x, y) => Math.abs(x - y) < 0.01 * x, at = (x, y) => Math.abs(x - y) < 0.5;
  const cubic = eq(len[0], len[1]) && eq(len[0], len[2]);
  if (cubic && ang.every(x => at(x, 90))) return 'sc';
  if (cubic && ang.every(x => at(x, 60))) return 'fcc';
  if (cubic && ang.every(x => at(x, 109.471))) return 'bcc';
  if (eq(len[0], len[1]) && at(ang[0], 90) && at(ang[1], 90) && at(ang[2], 120)) return 'hex';
  return null;
}

// 换成原胞：已经是原胞时返回 null。面心 / 体心立方选标准取向（三个角都是 60° / 109.47°），与内置能带路径一致
export function primitiveCell(s) {
  const T = translations(s);
  if (T.length < 2) return null;
  const V = Math.abs(det3(s.lattice)) / T.length, vecs = [];
  for (const t of T) for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) {
    const v = fracToCart([t[0] + a, t[1] + b, t[2] + c], s.lattice); if (norm(v) > 0.5) vecs.push(v);
  }
  vecs.sort((p, q) => norm(p) - norm(q));
  const pool = vecs.slice(0, 40);
  let best = null;
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) for (let k = j + 1; k < pool.length; k++) {
    let L = [pool[i], pool[j], pool[k]]; const d = det3(L);
    if (Math.abs(Math.abs(d) - V) > 0.01 * V) continue;
    if (d < 0) L = [L[1], L[0], L[2]];
    const score = norm(L[0]) + norm(L[1]) + norm(L[2]) - (latticeType(L) ? 1000 : 0);
    if (!best || score < best.score - 1e-6) best = { score, L };
  }
  if (!best) return null;
  const M = inv3(best.L), atoms = [];
  for (const a of s.atoms) {
    const f = [0, 1, 2].map(k => wrap(a.x * M[0][k] + a.y * M[1][k] + a.z * M[2][k]));
    const p = fracToCart(f, best.L);
    const same = (b) => b.el === a.el && norm(fracToCart(b.f.map((v, k) => { const d = v - f[k]; return d - Math.round(d); }), best.L)) < 0.1;
    if (!atoms.some(same)) atoms.push({ ...a, x: p[0], y: p[1], z: p[2], f });
  }
  if (atoms.length * T.length !== s.atoms.length) return null;
  const out = makeStructure(atoms.map(({ f, ...a }) => a), best.L, s.title);
  return { structure: out, times: T.length };
}
