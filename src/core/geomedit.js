// 像 GaussView 一样修改几何参数：键长 / 键角 / 二面角
// 每一端可以选择：fixed（固定，连同所连基团都不动）、atom（只移动这一个原子）、group（连同它所连的基团一起移动）
// 两端都可以动时各承担一半的变化。基团 = 从该端原子出发、不经过另一端（或中心键）能连到的所有原子。
import { cloneStructure, sub, add, scale, norm, dot, cross } from './structure.js';
import { rcov } from './elements.js';

const P = (a) => [a.x, a.y, a.z];
const setP = (a, p) => { a.x = p[0]; a.y = p[1]; a.z = p[2]; };
const unit = (v) => { const n = norm(v); return n > 1e-12 ? scale(v, 1 / n) : null; };

// 不考虑周期性的成键表（用于划分基团：吸附分子、配体等）
export function adjacency(s, tol = 1.15) {
  const n = s.atoms.length, adj = Array.from({ length: n }, () => []);
  if (n > 4000) return adj;
  const pos = s.atoms.map(P), r = s.atoms.map(a => rcov(a.el));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const dx = pos[i][0] - pos[j][0], dy = pos[i][1] - pos[j][1], dz = pos[i][2] - pos[j][2];
    const lim = tol * (r[i] + r[j]);
    if (Math.abs(dx) > lim || Math.abs(dy) > lim || Math.abs(dz) > lim) continue;
    const d = Math.hypot(dx, dy, dz);
    if (d > 0.1 && d < lim) { adj[i].push(j); adj[j].push(i); }
  }
  return adj;
}
// 从 start 出发、不经过 blocked 的连通原子；ring=true 表示绕回了 blocked（在环上，无法整体移动）
export function sideOf(adj, start, blocked) {
  const seen = new Set([start]), stack = [start];
  let ring = false;
  while (stack.length) {
    const v = stack.pop();
    for (const w of adj[v]) {
      if (w === blocked) { if (v !== start) ring = true; continue; }
      if (!seen.has(w)) { seen.add(w); stack.push(w); }
    }
  }
  return { set: seen, ring };
}
export function fragmentOf(s, ids, adj = adjacency(s)) {
  const seen = new Set(ids), stack = [...ids];
  while (stack.length) { const v = stack.pop(); for (const w of adj[v]) if (!seen.has(w)) { seen.add(w); stack.push(w); } }
  return [...seen].sort((a, b) => a - b);
}

// ---------- 测量 ----------
export function measureBond(s, i, j) { return norm(sub(P(s.atoms[j]), P(s.atoms[i]))); }
export function measureAngle(s, i, j, k) {
  const u = sub(P(s.atoms[i]), P(s.atoms[j])), w = sub(P(s.atoms[k]), P(s.atoms[j]));
  return Math.acos(Math.max(-1, Math.min(1, dot(u, w) / (norm(u) * norm(w) || 1)))) * 180 / Math.PI;
}
export function measureDihedral(s, i, j, k, l) {
  const b0 = sub(P(s.atoms[i]), P(s.atoms[j])), b1 = sub(P(s.atoms[k]), P(s.atoms[j])), b2 = sub(P(s.atoms[l]), P(s.atoms[k]));
  const u = unit(b1) || [0, 0, 1];
  const v = sub(b0, scale(u, dot(b0, u))), w = sub(b2, scale(u, dot(b2, u)));
  return Math.atan2(dot(cross(u, v), w), dot(v, w)) * 180 / Math.PI;
}
export const wrap = (x) => { let y = ((x + 180) % 360 + 360) % 360 - 180; if (y === -180) y = 180; return y; };
function rotateAbout(p, origin, axis, deg) {
  const k = unit(axis); if (!k) return p;
  const t = deg * Math.PI / 180, v = sub(p, origin);
  const r = add(add(scale(v, Math.cos(t)), scale(cross(k, v), Math.sin(t))), scale(k, dot(k, v) * (1 - Math.cos(t))));
  return add(r, origin);
}
// 某一端要移动的原子集合；在环上无法整体移动时退回只移动该原子
function movers(adj, atom, blocked, mode, warn, label) {
  if (mode === 'fixed') return [];
  if (mode === 'atom') return [atom];
  const { set, ring } = sideOf(adj, atom, blocked);
  if (ring || set.has(blocked)) { warn.push(`${label}与另一端在同一个环上，无法整体移动基团，改为只动原子 ${atom + 1}`); return [atom]; }
  return [...set];
}
const MODE_LABEL = { fixed: '固定', atom: '只移动原子', group: '移动基团' };
const ROT_LABEL = { fixed: '固定', atom: '只转动原子', group: '转动基团' };

// 键长：i–j 设为 d（Å）
export function setBond(s0, i, j, d, { mode1 = 'group', mode2 = 'group' } = {}) {
  const s = cloneStructure(s0), adj = adjacency(s0), warn = [];
  if (!(d > 0.2)) throw new Error('距离必须大于 0.2 Å');
  const a = P(s.atoms[i]), b = P(s.atoms[j]);
  const u = unit(sub(b, a)); if (!u) throw new Error('两个原子重合，无法确定方向');
  const d0 = norm(sub(b, a)), delta = d - d0;
  const m1 = movers(adj, i, j, mode1, warn, `原子 ${i + 1} 一侧`), m2 = movers(adj, j, i, mode2, warn, `原子 ${j + 1} 一侧`);
  if (!m1.length && !m2.length) throw new Error('两端都设为“固定”，无法修改距离');
  const overlap = m1.filter(x => m2.includes(x));
  if (overlap.length) throw new Error('两端的基团有重叠，请改成“只移动原子”');
  const f1 = m2.length ? (m1.length ? 0.5 : 0) : 1, f2 = 1 - f1;
  for (const k of m1) setP(s.atoms[k], add(P(s.atoms[k]), scale(u, -delta * f1)));
  for (const k of m2) setP(s.atoms[k], add(P(s.atoms[k]), scale(u, delta * f2)));
  return { structure: s, log: [`键长 ${i + 1}–${j + 1}：${d0.toFixed(3)} → ${d.toFixed(3)} Å（原子 ${i + 1} ${MODE_LABEL[mode1]}，原子 ${j + 1} ${MODE_LABEL[mode2]}）`], warnings: warn };
}
// 键角：i–j–k（j 为顶点，不动）设为 deg
export function setAngle(s0, i, j, k, deg, { mode1 = 'group', mode3 = 'group' } = {}) {
  const s = cloneStructure(s0), adj = adjacency(s0), warn = [];
  if (!(deg > 0 && deg < 180)) throw new Error('键角必须在 0–180° 之间（不含 180°）');
  const c = P(s.atoms[j]);
  const u = sub(P(s.atoms[i]), c), w = sub(P(s.atoms[k]), c);
  let n = unit(cross(u, w));
  if (!n) { n = unit(cross(u, Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); }   // 三点共线：任取垂直方向
  const t0 = measureAngle(s0, i, j, k), delta = deg - t0;
  const m1 = movers(adj, i, j, mode1, warn, `原子 ${i + 1} 一侧`), m3 = movers(adj, k, j, mode3, warn, `原子 ${k + 1} 一侧`);
  if (!m1.length && !m3.length) throw new Error('两端都设为“固定”，无法修改键角');
  if (m1.some(x => m3.includes(x))) throw new Error('两端的基团有重叠（可能在同一个环上），请改成“只转动原子”');
  const f1 = m3.length ? (m1.length ? 0.5 : 0) : 1, f3 = 1 - f1;
  // 绕 n 正向转动 k 一侧使角度增大；i 一侧反向转动
  for (const x of m1) setP(s.atoms[x], rotateAbout(P(s.atoms[x]), c, n, -delta * f1));
  for (const x of m3) setP(s.atoms[x], rotateAbout(P(s.atoms[x]), c, n, delta * f3));
  const got = measureAngle(s, i, j, k);
  return { structure: s, log: [`键角 ${i + 1}–${j + 1}–${k + 1}：${t0.toFixed(2)} → ${got.toFixed(2)}°（原子 ${i + 1} ${ROT_LABEL[mode1]}，原子 ${k + 1} ${ROT_LABEL[mode3]}）`], warnings: warn };
}
// 二面角：i–j–k–l（绕 j–k 轴）设为 deg
export function setDihedral(s0, i, j, k, l, deg, { mode1 = 'group', mode4 = 'group' } = {}) {
  const s = cloneStructure(s0), adj = adjacency(s0), warn = [];
  const axis = sub(P(s.atoms[k]), P(s.atoms[j])); if (!unit(axis)) throw new Error('原子 2、3 重合，无法确定转轴');
  const target = wrap(deg), t0 = measureDihedral(s0, i, j, k, l), delta = wrap(target - t0);
  // atom：只转该端原子；group：转动中心键 j–k 这一侧的整个基团
  const side1 = mode1 === 'fixed' ? [] : mode1 === 'atom' ? [i] : (() => { const r = sideOf(adj, j, k); if (r.ring) { warn.push(`中心键 ${j + 1}–${k + 1} 在环上，只转动原子 ${i + 1}`); return [i]; } return [...r.set].filter(x => x !== j); })();
  const side4 = mode4 === 'fixed' ? [] : mode4 === 'atom' ? [l] : (() => { const r = sideOf(adj, k, j); if (r.ring) { warn.push(`中心键 ${j + 1}–${k + 1} 在环上，只转动原子 ${l + 1}`); return [l]; } return [...r.set].filter(x => x !== k); })();
  if (!side1.length && !side4.length) throw new Error('两端都设为“固定”，无法修改二面角');
  if (side1.some(x => side4.includes(x))) throw new Error('两端的基团有重叠，请改成“只转动原子”');
  const f1 = side4.length ? (side1.length ? 0.5 : 0) : 1, f4 = 1 - f1;
  const origin = P(s.atoms[j]);
  const apply = (sign) => {
    const t = cloneStructure(s0);
    for (const x of side1) setP(t.atoms[x], rotateAbout(P(t.atoms[x]), origin, axis, -sign * delta * f1));
    for (const x of side4) setP(t.atoms[x], rotateAbout(P(t.atoms[x]), origin, axis, sign * delta * f4));
    return t;
  };
  // 二面角符号约定与转动方向的对应关系用数值确认，取更接近目标的一种
  let out = apply(1);
  if (Math.abs(wrap(measureDihedral(out, i, j, k, l) - target)) > 0.01) { const alt = apply(-1); if (Math.abs(wrap(measureDihedral(alt, i, j, k, l) - target)) < Math.abs(wrap(measureDihedral(out, i, j, k, l) - target))) out = alt; }
  const got = measureDihedral(out, i, j, k, l);
  return { structure: out, log: [`二面角 ${i + 1}–${j + 1}–${k + 1}–${l + 1}：${t0.toFixed(2)} → ${got.toFixed(2)}°（原子 ${i + 1} ${ROT_LABEL[mode1]}，原子 ${l + 1} ${ROT_LABEL[mode4]}）`], warnings: warn };
}
// 镜像（得到对映体）：对分子以质心为中心关于 yz 平面翻转 x
export function mirror(s0) {
  const s = cloneStructure(s0); const n = s.atoms.length || 1;
  const cx = s.atoms.reduce((t, a) => t + a.x, 0) / n;
  for (const a of s.atoms) a.x = 2 * cx - a.x;
  return { structure: s, log: ['镜像翻转（得到对映体）'], warnings: [] };
}
// 在选中原子的质心放一个新原子（GaussView：Place atom at centroid）
export function addAtCentroid(s0, ids, element = 'X') {
  const s = cloneStructure(s0);
  const c = ids.reduce((t, i) => add(t, P(s.atoms[i])), [0, 0, 0]).map(v => v / ids.length);
  s.atoms.push({ el: element, x: c[0], y: c[1], z: c[2], ...(s.lattice ? { fix: [false, false, false] } : {}) });
  return { structure: s, log: [`在原子 ${ids.map(i => i + 1).join(',')} 的质心添加 ${element}`], warnings: [] };
}

// ---------- Gaussian：优化时冻结内坐标 / 柔性扫描（ModRedundant）----------
// 返回要写进附加段的一行，如 "B 1 2 F"、"A 1 2 3 F"、"D 1 2 3 4 S 36 10.0"
export function modRedundantLine(ids, action = 'F', { steps = 10, step = 0.1 } = {}) {
  const type = ids.length === 2 ? 'B' : ids.length === 3 ? 'A' : ids.length === 4 ? 'D' : 'X';
  const atoms = ids.map(i => i + 1).join(' ');
  return action === 'S' ? `${type} ${atoms} S ${Math.max(1, Math.round(steps))} ${(+step).toFixed(type === 'B' ? 3 : 1)}` : `${type} ${atoms} ${action}`;
}
