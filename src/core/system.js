// 体系分类：金属 / 化合物 / 分子，以及哪些方向是真空。展宽、k 点、自旋、偶极修正都按这里的结论给默认值，
// 生成输入（vasp.js）、提交前检查（runcheck.js）和界面共用，避免各处各写一套判断。
import { isMetal } from './elements.js';
import { bonds, elementCounts, inv3, vacuumGaps } from './structure.js';

export const VACUUM_GAP = 6;                    // Å，超过它的空隙算真空
const METALLOID = new Set(['Ge', 'Sb']);        // 单质或 III–V 化合物是半导体：不按金属处理
const metallic = (el) => isMetal(el) && !METALLOID.has(el);

const IMAGES = [-1, 0, 1].flatMap(a => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(c => [a, b, c])));
// 每个金属原子：最近的原子是金属（true）还是非金属（false）。用距离比较而不用固定键长，Pb–O、Li–H 这类长键也能判对
function metalNeighboured(s) {
  const { atoms, lattice: L } = s, M = inv3(L), F = atoms.map(a => [0, 1, 2].map(k => a.x * M[0][k] + a.y * M[1][k] + a.z * M[2][k]));
  // 夹角很尖的小原胞（NiO 的反铁磁原胞约 34°）里，取整得到的不一定是最近的像，相邻的像也要比较；大晶胞里近邻总能直接取到
  const images = atoms.length <= 200 ? IMAGES : [[0, 0, 0]];
  return atoms.map((a, i) => {
    if (!metallic(a.el)) return null;
    const near = [Infinity, Infinity];                       // [最近的金属, 最近的非金属]
    atoms.forEach((b, j) => {
      const d = [0, 1, 2].map(k => { const t = F[j][k] - F[i][k]; return t - Math.round(t); });
      const n = metallic(b.el) ? 0 : 1;
      for (const m of images) if (i !== j || m.some(Boolean)) near[n] = Math.min(near[n], Math.hypot(...[0, 1, 2].map(k => (d[0] + m[0]) * L[0][k] + (d[1] + m[1]) * L[1][k] + (d[2] + m[2]) * L[2][k])));
    });
    return near[0] < near[1];
  });
}

// 返回 { kind, vacuum: [a, b, c 三个方向是否真空], slab, molecule, metal, order }
// kind：'metal'（金属与合金，包括吸附了少量非金属原子的金属表面）| 'compound' | 'molecule'
export function systemOf(s) {
  const { order } = elementCounts(s);
  const gaps = s.lattice ? vacuumGaps(s) : null;
  const vacuum = gaps ? gaps.map(g => g > VACUUM_GAP) : [true, true, true];
  const nVac = vacuum.filter(Boolean).length;
  const base = { vacuum, gaps, order, molecule: nVac === 3, slab: nVac === 1 };
  if (nVac === 3) return { ...base, kind: 'molecule', metal: false };
  const metals = s.atoms.filter(a => metallic(a.el)).length;
  let metal = metals === s.atoms.length;
  if (!metal && metals && s.atoms.length <= 1500) {
    // 一半以上的金属原子离金属比离非金属近：基底是金属，非金属是吸附物或间隙原子
    metal = metalNeighboured(s).filter(x => x === true).length >= metals / 2;
  }
  return { ...base, kind: metal ? 'metal' : 'compound', metal };
}
export const SYSTEM_LABEL = { metal: '金属', compound: '化合物', molecule: '盒子里的分子' };
export const systemLabel = (sys) => (sys.molecule ? SYSTEM_LABEL.molecule : `${SYSTEM_LABEL[sys.kind]}${sys.slab ? '表面 / 二维' : ''}`);

// 默认 k 点间距（1/Å，含 2π）：金属比化合物密，DOS 更密
export const defaultKspacing = (sys, task = '') => (task === 'dos' ? 0.15 : sys.metal ? 0.2 : 0.25);
export const defaultSmearing = (sys) => (sys.metal ? { ISMEAR: 1, SIGMA: 0.1 } : { ISMEAR: 0, SIGMA: 0.05 });

// 互相成键的非金属原子团（不跨金属）：金属表面上的吸附物、分子晶体里的分子。返回原子下标数组的数组
export function nonmetalFragments(s) {
  const nb = s.atoms.map(() => []);
  for (const [i, j] of bonds(s, 1.2)) if (!metallic(s.atoms[i].el) && !metallic(s.atoms[j].el)) { nb[i].push(j); nb[j].push(i); }
  const seen = new Set(), out = [];
  s.atoms.forEach((a, i) => {
    if (metallic(a.el) || seen.has(i)) return;
    const frag = [], todo = [i]; seen.add(i);
    while (todo.length) { const x = todo.pop(); frag.push(x); for (const y of nb[x]) if (!seen.has(y)) { seen.add(y); todo.push(y); } }
    out.push(frag.sort((p, q) => p - q));
  });
  return out;
}
