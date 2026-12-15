// 晶体与表面建模：常见晶体原型、材料晶格常数库、按 Miller 指数切表面（表面基矢算法改编自 ASE，见 ase-surface.js）、吸附位点
import { makeStructure, cloneStructure, cartToFrac, fracToCart, cross, dot, norm, sub, add, scale, supercell, setVacuum, fixBottom, latticeFromParams, formula, inv3 } from './structure.js';
import { normalizeSymbol, Z, isMetal } from './elements.js';
import { pyMod, gcd, surfaceBasis } from './ase-surface.js';

const S3 = Math.sqrt(3);
// 按晶格平移（F / I / R 心）展开不对称单元，去掉重复位点
const TR = { F: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]], I: [[0, 0, 0], [0.5, 0.5, 0.5]], R: [[0, 0, 0], [2 / 3, 1 / 3, 1 / 3], [1 / 3, 2 / 3, 2 / 3]] };
const wrap1 = (v) => { const w = ((v % 1) + 1) % 1; return Math.abs(w - 1) < 1e-9 ? 0 : w; };
function centering(list, kind) {
  const out = [];
  for (const [s, x, y, z] of list) for (const t of TR[kind]) {
    const f = [wrap1(x + t[0]), wrap1(y + t[1]), wrap1(z + t[2])];
    if (!out.some(o => o[0] === s && o.slice(1).every((v, k) => { const d = Math.abs(v - f[k]); return Math.min(d, 1 - d) < 1e-5; }))) out.push([s, ...f]);
  }
  return out;
}
// 晶体原型：cell(p) 返回晶格矢量（行），basis 为分数坐标 + 位点标签（A/B/X…）
export const PROTOTYPES = {
  fcc: { label: '面心立方 fcc', params: ['a'], sites: ['A'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]], basis: [['A', 0, 0, 0], ['A', 0, 0.5, 0.5], ['A', 0.5, 0, 0.5], ['A', 0.5, 0.5, 0]] },
  bcc: { label: '体心立方 bcc', params: ['a'], sites: ['A'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]], basis: [['A', 0, 0, 0], ['A', 0.5, 0.5, 0.5]] },
  sc: { label: '简单立方', params: ['a'], sites: ['A'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]], basis: [['A', 0, 0, 0]] },
  hcp: { label: '六方密堆 hcp', params: ['a', 'c'], sites: ['A'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]], basis: [['A', 1 / 3, 2 / 3, 0.25], ['A', 2 / 3, 1 / 3, 0.75]] },
  diamond: { label: '金刚石', params: ['a'], sites: ['A'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(([x, y, z]) => [['A', x, y, z], ['A', x + 0.25, y + 0.25, z + 0.25]]) },
  zincblende: { label: '闪锌矿', params: ['a'], sites: ['A', 'B'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(([x, y, z]) => [['A', x, y, z], ['B', x + 0.25, y + 0.25, z + 0.25]]) },
  rocksalt: { label: '岩盐 NaCl 型', params: ['a'], sites: ['A', 'B'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(([x, y, z]) => [['A', x, y, z], ['B', (x + 0.5) % 1, y, z]]) },
  cscl: { label: 'CsCl 型', params: ['a'], sites: ['A', 'B'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]], basis: [['A', 0, 0, 0], ['B', 0.5, 0.5, 0.5]] },
  fluorite: { label: '萤石 CaF₂ 型', params: ['a'], sites: ['A', 'B'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(([x, y, z]) => [['A', x, y, z], ['B', x + 0.25, y + 0.25, z + 0.25], ['B', x + 0.75, y + 0.75, z + 0.75]]) },
  perovskite: { label: '立方钙钛矿 ABX₃', params: ['a'], sites: ['A', 'B', 'X'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [['A', 0, 0, 0], ['B', 0.5, 0.5, 0.5], ['X', 0.5, 0.5, 0], ['X', 0.5, 0, 0.5], ['X', 0, 0.5, 0.5]] },
  rutile: { label: '金红石', params: ['a', 'c', 'u'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [0, a, 0], [0, 0, c]],
    basis: (p) => [['A', 0, 0, 0], ['A', 0.5, 0.5, 0.5], ['B', p.u, p.u, 0], ['B', 1 - p.u, 1 - p.u, 0], ['B', 0.5 + p.u, 0.5 - p.u, 0.5], ['B', 0.5 - p.u, 0.5 + p.u, 0.5]] },
  wurtzite: { label: '纤锌矿', params: ['a', 'c', 'u'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: (p) => [['A', 1 / 3, 2 / 3, 0], ['A', 2 / 3, 1 / 3, 0.5], ['B', 1 / 3, 2 / 3, p.u], ['B', 2 / 3, 1 / 3, 0.5 + p.u]] },
  graphene: { label: '石墨烯 / h-BN 单层', params: ['a', 'c'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: [['A', 1 / 3, 2 / 3, 0.5], ['B', 2 / 3, 1 / 3, 0.5]] },
  // 尖晶石 AB₂X₄（Fd-3m，原点选择 2；A 在四面体 8a 位，B 在八面体 16d 位，X 在 32e (u,u,u)，理想 u = 0.25 + 1/64 ≈ 0.2625）
  spinel: { label: '尖晶石 AB₂X₄（Co₃O₄、Fe₃O₄ 型）', params: ['a', 'u'], sites: ['A', 'B', 'X'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: ({ u }) => centering([['A', 1 / 8, 1 / 8, 1 / 8], ['A', 7 / 8, 3 / 8, 3 / 8], ['B', 0.5, 0.5, 0.5], ['B', 0.25, 0.75, 0], ['B', 0.75, 0, 0.25], ['B', 0, 0.25, 0.75],
      ...[[u, u, u], [0.75 - u, 0.25 - u, u + 0.5], [0.25 - u, u + 0.5, 0.75 - u], [u + 0.5, 0.75 - u, 0.25 - u], [-u, -u, -u], [u + 0.25, u + 0.75, 0.5 - u], [u + 0.75, 0.5 - u, u + 0.25], [0.5 - u, u + 0.25, u + 0.75]].map(q => ['X', ...q])], 'F') },
  // 刚玉 A₂X₃（R-3c 六方设定）：A 在 12c (0,0,u)，X 在 18e (x,0,1/4)
  corundum: { label: '刚玉 A₂X₃（α-Al₂O₃、α-Fe₂O₃ 型）', params: ['a', 'c', 'u', 'x'], sites: ['A', 'X'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: ({ u, x }) => centering([['A', 0, 0, u], ['A', 0, 0, 0.5 - u], ['A', 0, 0, -u], ['A', 0, 0, u + 0.5],
      ['X', x, 0, 0.25], ['X', 0, x, 0.25], ['X', -x, -x, 0.25], ['X', -x, 0, 0.75], ['X', 0, -x, 0.75], ['X', x, x, 0.75]], 'R') },
  // 锐钛矿 AX₂（I4₁/amd 原点选择 1）：A 在 4a，X 在 8e (0,0,u)
  anatase: { label: '锐钛矿 AX₂（anatase TiO₂ 型）', params: ['a', 'c', 'u'], sites: ['A', 'X'], cell: ({ a, c }) => [[a, 0, 0], [0, a, 0], [0, 0, c]],
    basis: ({ u }) => centering([['A', 0, 0, 0], ['A', 0, 0.5, 0.25], ['X', 0, 0, u], ['X', 0, 0.5, u + 0.25], ['X', 0.5, 0, 0.75 - u], ['X', 0.5, 0.5, 0.5 - u]], 'I') },
  // 赤铜矿 A₂X（Cu₂O 型，Pn-3m）
  cuprite: { label: '赤铜矿 A₂X（Cu₂O 型）', params: ['a'], sites: ['A', 'X'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [['X', 0, 0, 0], ['X', 0.5, 0.5, 0.5], ['A', 0.25, 0.25, 0.25], ['A', 0.75, 0.75, 0.25], ['A', 0.75, 0.25, 0.75], ['A', 0.25, 0.75, 0.75]] },
  // ---- 1.0.5 扩充 ----
  // 黄铁矿 AX₂（Pa-3）：A 在 4a（fcc 位），X 在 8c (u,u,u)，形成 X₂ 哑铃
  pyrite: { label: '黄铁矿 AX₂（FeS₂ 型）', params: ['a', 'u'], sites: ['A', 'X'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: ({ u }) => [['A', 0, 0, 0], ['A', 0.5, 0, 0.5], ['A', 0, 0.5, 0.5], ['A', 0.5, 0.5, 0],
      ...[[u, u, u], [0.5 - u, -u, u + 0.5], [-u, u + 0.5, 0.5 - u], [u + 0.5, 0.5 - u, -u], [-u, -u, -u], [u + 0.5, u, 0.5 - u], [u, 0.5 - u, u + 0.5], [0.5 - u, u + 0.5, u]].map(q => ['X', ...q.map(wrap1)])] },
  // 砷化镍 AX（P6₃/mmc）：A 八面体配位，X 三棱柱配位
  nias: { label: '砷化镍 AX（NiAs 型）', params: ['a', 'c'], sites: ['A', 'X'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: [['A', 0, 0, 0], ['A', 0, 0, 0.5], ['X', 1 / 3, 2 / 3, 0.25], ['X', 2 / 3, 1 / 3, 0.75]] },
  // α-NaFeO₂ 层状 ABX₂（R-3m）：A 在 3a，B 在 3b，X 在 6c (0,0,±u)（LiCoO₂ 正极材料）
  layered: { label: '层状 ABX₂（α-NaFeO₂ / LiCoO₂ 型）', params: ['a', 'c', 'u'], sites: ['A', 'B', 'X'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: ({ u }) => centering([['A', 0, 0, 0], ['B', 0, 0, 0.5], ['X', 0, 0, u], ['X', 0, 0, 1 - u]], 'R') },
  // CdI₂ 型体相 AX₂（P-3m1）：八面体层，层间范德华
  cdi2: { label: 'CdI₂ 型层状体相 AX₂（1T，TiS₂ / PbI₂ 型）', params: ['a', 'c', 'u'], sites: ['A', 'X'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: ({ u }) => [['A', 0, 0, 0], ['X', 1 / 3, 2 / 3, u], ['X', 2 / 3, 1 / 3, 1 - u]] },
  // 1T 单层 MX₂（八面体配位）
  mx2_1t: { label: '1T 过渡金属硫族化物单层（TiS₂ / PtSe₂ 型）', params: ['a', 'c', 'h'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: (p) => [['A', 0, 0, 0.5], ['B', 1 / 3, 2 / 3, 0.5 + p.h / p.c], ['B', 2 / 3, 1 / 3, 0.5 - p.h / p.c]] },
  // 2H 体相 MX₂（P6₃/mmc）：M 在 2c，X 在 4f (1/3,2/3,u)
  mx2_bulk: { label: '2H 层状体相 MX₂（MoS₂ 体相型）', params: ['a', 'c', 'u'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: ({ u }) => [['A', 1 / 3, 2 / 3, 0.25], ['A', 2 / 3, 1 / 3, 0.75], ['B', 1 / 3, 2 / 3, u], ['B', 2 / 3, 1 / 3, u - 0.5], ['B', 2 / 3, 1 / 3, 1 - u], ['B', 1 / 3, 2 / 3, 1.5 - u]].map(([e, x, y, z]) => [e, x, y, wrap1(z)]) },
  // 石墨（AB 堆垛，P6₃/mmc）
  graphite: { label: '石墨（AB 堆垛）', params: ['a', 'c'], sites: ['A'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: [['A', 0, 0, 0.25], ['A', 0, 0, 0.75], ['A', 1 / 3, 2 / 3, 0.25], ['A', 2 / 3, 1 / 3, 0.75]] },
  // 六方氮化硼体相（AA′ 堆垛）
  hbn_bulk: { label: '六方 BN 体相（AA′ 堆垛）', params: ['a', 'c'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: [['A', 1 / 3, 2 / 3, 0.25], ['B', 2 / 3, 1 / 3, 0.25], ['A', 2 / 3, 1 / 3, 0.75], ['B', 1 / 3, 2 / 3, 0.75]] },
  // L1₂ 有序合金 A₃B（Cu₃Au 型）：B 在顶点，A 在面心
  l12: { label: 'L1₂ 有序合金 A₃B（Cu₃Au / Pt₃Ni 型）', params: ['a'], sites: ['A', 'B'], cell: ({ a }) => [[a, 0, 0], [0, a, 0], [0, 0, a]],
    basis: [['B', 0, 0, 0], ['A', 0, 0.5, 0.5], ['A', 0.5, 0, 0.5], ['A', 0.5, 0.5, 0]] },
  // L1₀ 有序合金 AB（CuAu / FePt 型，四方）
  l10: { label: 'L1₀ 有序合金 AB（FePt / CuAu 型）', params: ['a', 'c'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [0, a, 0], [0, 0, c]],
    basis: [['A', 0, 0, 0], ['A', 0.5, 0.5, 0], ['B', 0.5, 0, 0.5], ['B', 0, 0.5, 0.5]] },
  // 裸 MXene 单层：M₂X 与 M₃X₂（无端基，ABC 堆垛的八面体层）
  mxene2: { label: 'MXene 单层 M₂X（无端基）', params: ['a', 'c', 'h'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: (p) => [['B', 0, 0, 0.5], ['A', 1 / 3, 2 / 3, 0.5 + p.h / p.c], ['A', 2 / 3, 1 / 3, 0.5 - p.h / p.c]] },
  mxene3: { label: 'MXene 单层 M₃X₂（无端基）', params: ['a', 'c', 'h', 'x'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: (p) => [['A', 0, 0, 0.5], ['B', 1 / 3, 2 / 3, 0.5 + p.h / p.c], ['A', 2 / 3, 1 / 3, 0.5 + p.x / p.c], ['B', 2 / 3, 1 / 3, 0.5 - p.h / p.c], ['A', 1 / 3, 2 / 3, 0.5 - p.x / p.c]] },
  mx2: { label: '2H 过渡金属硫族化物单层（MoS₂ 型）', params: ['a', 'c', 'h'], sites: ['A', 'B'], cell: ({ a, c }) => [[a, 0, 0], [-a / 2, a * S3 / 2, 0], [0, 0, c]],
    basis: (p) => [['A', 1 / 3, 2 / 3, 0.5], ['B', 2 / 3, 1 / 3, 0.5 + p.h / p.c], ['B', 2 / 3, 1 / 3, 0.5 - p.h / p.c]] },
};

// 常用材料（实验室温晶格常数，Å；u 为内坐标）。用于搭建初始结构，DFT 计算前建议先做晶格弛豫。
const M = (proto, sites, p, note = '') => ({ proto, sites, p, note });
export const MATERIALS = {
  Cu: M('fcc', ['Cu'], { a: 3.615 }), Ag: M('fcc', ['Ag'], { a: 4.086 }), Au: M('fcc', ['Au'], { a: 4.078 }), Pt: M('fcc', ['Pt'], { a: 3.924 }),
  Pd: M('fcc', ['Pd'], { a: 3.891 }), Ni: M('fcc', ['Ni'], { a: 3.524 }), Al: M('fcc', ['Al'], { a: 4.050 }), Ir: M('fcc', ['Ir'], { a: 3.839 }),
  Rh: M('fcc', ['Rh'], { a: 3.803 }), Pb: M('fcc', ['Pb'], { a: 4.950 }), Ca: M('fcc', ['Ca'], { a: 5.588 }),
  Fe: M('bcc', ['Fe'], { a: 2.867 }), W: M('bcc', ['W'], { a: 3.165 }), Mo: M('bcc', ['Mo'], { a: 3.147 }), Cr: M('bcc', ['Cr'], { a: 2.910 }),
  V: M('bcc', ['V'], { a: 3.030 }), Nb: M('bcc', ['Nb'], { a: 3.300 }), Ta: M('bcc', ['Ta'], { a: 3.303 }), Li: M('bcc', ['Li'], { a: 3.510 }),
  Na: M('bcc', ['Na'], { a: 4.291 }), K: M('bcc', ['K'], { a: 5.328 }), Ba: M('bcc', ['Ba'], { a: 5.028 }),
  Mg: M('hcp', ['Mg'], { a: 3.209, c: 5.211 }), Ti: M('hcp', ['Ti'], { a: 2.951, c: 4.686 }), Zn: M('hcp', ['Zn'], { a: 2.665, c: 4.947 }),
  Co: M('hcp', ['Co'], { a: 2.507, c: 4.070 }), Ru: M('hcp', ['Ru'], { a: 2.706, c: 4.282 }), Zr: M('hcp', ['Zr'], { a: 3.232, c: 5.147 }),
  Cd: M('hcp', ['Cd'], { a: 2.979, c: 5.619 }), Os: M('hcp', ['Os'], { a: 2.734, c: 4.317 }), Re: M('hcp', ['Re'], { a: 2.761, c: 4.456 }),
  Hf: M('hcp', ['Hf'], { a: 3.196, c: 5.051 }), Sc: M('hcp', ['Sc'], { a: 3.309, c: 5.273 }), Y: M('hcp', ['Y'], { a: 3.647, c: 5.731 }), Be: M('hcp', ['Be'], { a: 2.286, c: 3.584 }),
  C: M('diamond', ['C'], { a: 3.567 }, '金刚石'), Si: M('diamond', ['Si'], { a: 5.431 }), Ge: M('diamond', ['Ge'], { a: 5.658 }),
  GaAs: M('zincblende', ['Ga', 'As'], { a: 5.653 }), GaP: M('zincblende', ['Ga', 'P'], { a: 5.451 }), InP: M('zincblende', ['In', 'P'], { a: 5.869 }),
  InAs: M('zincblende', ['In', 'As'], { a: 6.058 }), ZnS: M('zincblende', ['Zn', 'S'], { a: 5.409 }), ZnSe: M('zincblende', ['Zn', 'Se'], { a: 5.668 }),
  CdTe: M('zincblende', ['Cd', 'Te'], { a: 6.481 }), SiC: M('zincblende', ['Si', 'C'], { a: 4.360 }, '3C-SiC'), BN: M('zincblende', ['B', 'N'], { a: 3.615 }, '立方 BN'),
  NaCl: M('rocksalt', ['Na', 'Cl'], { a: 5.640 }), KCl: M('rocksalt', ['K', 'Cl'], { a: 6.293 }), LiF: M('rocksalt', ['Li', 'F'], { a: 4.026 }),
  MgO: M('rocksalt', ['Mg', 'O'], { a: 4.212 }), CaO: M('rocksalt', ['Ca', 'O'], { a: 4.811 }), NiO: M('rocksalt', ['Ni', 'O'], { a: 4.177 }),
  MnO: M('rocksalt', ['Mn', 'O'], { a: 4.445 }), FeO: M('rocksalt', ['Fe', 'O'], { a: 4.330 }), CoO: M('rocksalt', ['Co', 'O'], { a: 4.260 }),
  PbS: M('rocksalt', ['Pb', 'S'], { a: 5.936 }), TiN: M('rocksalt', ['Ti', 'N'], { a: 4.240 }), TiC: M('rocksalt', ['Ti', 'C'], { a: 4.328 }),
  CsCl: M('cscl', ['Cs', 'Cl'], { a: 4.123 }),
  CaF2: M('fluorite', ['Ca', 'F'], { a: 5.463 }), CeO2: M('fluorite', ['Ce', 'O'], { a: 5.411 }), ZrO2: M('fluorite', ['Zr', 'O'], { a: 5.070 }, '立方相'),
  UO2: M('fluorite', ['U', 'O'], { a: 5.470 }), ThO2: M('fluorite', ['Th', 'O'], { a: 5.597 }),
  SrTiO3: M('perovskite', ['Sr', 'Ti', 'O'], { a: 3.905 }), BaTiO3: M('perovskite', ['Ba', 'Ti', 'O'], { a: 4.000 }, '立方相'),
  KTaO3: M('perovskite', ['K', 'Ta', 'O'], { a: 3.988 }), LaAlO3: M('perovskite', ['La', 'Al', 'O'], { a: 3.790 }, '赝立方'),
  CsPbI3: M('perovskite', ['Cs', 'Pb', 'I'], { a: 6.290 }, '立方 α 相'), CsPbBr3: M('perovskite', ['Cs', 'Pb', 'Br'], { a: 5.870 }, '立方相'),
  TiO2: M('rutile', ['Ti', 'O'], { a: 4.594, c: 2.959, u: 0.305 }, '金红石相'), SnO2: M('rutile', ['Sn', 'O'], { a: 4.737, c: 3.186, u: 0.307 }),
  RuO2: M('rutile', ['Ru', 'O'], { a: 4.492, c: 3.106, u: 0.306 }), IrO2: M('rutile', ['Ir', 'O'], { a: 4.498, c: 3.154, u: 0.308 }),
  MnO2: M('rutile', ['Mn', 'O'], { a: 4.398, c: 2.873, u: 0.302 }, 'β-MnO₂'),
  ZnO: M('wurtzite', ['Zn', 'O'], { a: 3.250, c: 5.207, u: 0.382 }), GaN: M('wurtzite', ['Ga', 'N'], { a: 3.189, c: 5.185, u: 0.377 }),
  AlN: M('wurtzite', ['Al', 'N'], { a: 3.112, c: 4.982, u: 0.382 }), CdS: M('wurtzite', ['Cd', 'S'], { a: 4.136, c: 6.714, u: 0.377 }),
  graphene: M('graphene', ['C', 'C'], { a: 2.460, c: 20 }, '单层，c 为真空方向'), hBN: M('graphene', ['B', 'N'], { a: 2.504, c: 20 }, '单层 h-BN'),
  MoS2: M('mx2', ['Mo', 'S'], { a: 3.160, c: 20, h: 1.565 }, '2H 单层'), WS2: M('mx2', ['W', 'S'], { a: 3.153, c: 20, h: 1.571 }, '2H 单层'),
  MoSe2: M('mx2', ['Mo', 'Se'], { a: 3.288, c: 20, h: 1.669 }, '2H 单层'), WSe2: M('mx2', ['W', 'Se'], { a: 3.282, c: 20, h: 1.679 }, '2H 单层'),
  MoTe2: M('mx2', ['Mo', 'Te'], { a: 3.519, c: 20, h: 1.80 }, '2H 单层'), WTe2: M('mx2', ['W', 'Te'], { a: 3.55, c: 20, h: 1.81 }, '2H 单层（近似，实际为 1Td）'),
  // ---- 1.0.3 扩充：尖晶石、刚玉、锐钛矿、赤铜矿及更多二元化合物 ----
  Co3O4: M('spinel', ['Co', 'Co', 'O'], { a: 8.084, u: 0.2632 }, '正尖晶石：Co²⁺ 四面体位、Co³⁺ 八面体位'),
  Fe3O4: M('spinel', ['Fe', 'Fe', 'O'], { a: 8.396, u: 0.2549 }, '磁铁矿（反尖晶石，此处为理想阳离子分布）'),
  Mn3O4: M('spinel', ['Mn', 'Mn', 'O'], { a: 8.42, u: 0.262 }, '近似立方（实际为四方畸变 hausmannite）'),
  MgAl2O4: M('spinel', ['Mg', 'Al', 'O'], { a: 8.083, u: 0.2624 }), ZnAl2O4: M('spinel', ['Zn', 'Al', 'O'], { a: 8.086, u: 0.2636 }),
  NiCo2O4: M('spinel', ['Ni', 'Co', 'O'], { a: 8.110, u: 0.2600 }, '理想阳离子分布（实际为部分反尖晶石）'), ZnCo2O4: M('spinel', ['Zn', 'Co', 'O'], { a: 8.095, u: 0.2635 }),
  CoFe2O4: M('spinel', ['Co', 'Fe', 'O'], { a: 8.392, u: 0.2560 }, '理想阳离子分布（实际为反尖晶石）'), NiFe2O4: M('spinel', ['Ni', 'Fe', 'O'], { a: 8.339, u: 0.2570 }, '理想阳离子分布（实际为反尖晶石）'),
  ZnFe2O4: M('spinel', ['Zn', 'Fe', 'O'], { a: 8.441, u: 0.2605 }), MnFe2O4: M('spinel', ['Mn', 'Fe', 'O'], { a: 8.511, u: 0.2615 }),
  CuFe2O4: M('spinel', ['Cu', 'Fe', 'O'], { a: 8.37, u: 0.258 }, '立方相近似'), CoAl2O4: M('spinel', ['Co', 'Al', 'O'], { a: 8.105, u: 0.2640 }),
  MnCo2O4: M('spinel', ['Mn', 'Co', 'O'], { a: 8.27, u: 0.262 }, '近似'), LiMn2O4: M('spinel', ['Li', 'Mn', 'O'], { a: 8.245, u: 0.2630 }),
  Fe3S4: M('spinel', ['Fe', 'Fe', 'S'], { a: 9.876, u: 0.2550 }, '硫复铁矿 greigite'),
  Al2O3: M('corundum', ['Al', 'O'], { a: 4.759, c: 12.991, u: 0.3522, x: 0.3062 }, 'α-Al₂O₃ 刚玉'),
  Fe2O3: M('corundum', ['Fe', 'O'], { a: 5.035, c: 13.747, u: 0.3553, x: 0.3059 }, 'α-Fe₂O₃ 赤铁矿'),
  Cr2O3: M('corundum', ['Cr', 'O'], { a: 4.959, c: 13.594, u: 0.3475, x: 0.3060 }), V2O3: M('corundum', ['V', 'O'], { a: 4.952, c: 14.002, u: 0.3463, x: 0.3121 }),
  Ti2O3: M('corundum', ['Ti', 'O'], { a: 5.157, c: 13.610, u: 0.3446, x: 0.3122 }), Ga2O3: M('corundum', ['Ga', 'O'], { a: 4.983, c: 13.433, u: 0.3554, x: 0.3049 }, 'α-Ga₂O₃'),
  'TiO2-anatase': M('anatase', ['Ti', 'O'], { a: 3.7845, c: 9.5143, u: 0.20806 }, '锐钛矿相'),
  Cu2O: M('cuprite', ['Cu', 'O'], { a: 4.2696 }), Ag2O: M('cuprite', ['Ag', 'O'], { a: 4.736 }),
  GeO2: M('rutile', ['Ge', 'O'], { a: 4.396, c: 2.862, u: 0.307 }, '金红石相'), VO2: M('rutile', ['V', 'O'], { a: 4.554, c: 2.856, u: 0.300 }, '高温金红石相 R'),
  CrO2: M('rutile', ['Cr', 'O'], { a: 4.421, c: 2.917, u: 0.302 }), PbO2: M('rutile', ['Pb', 'O'], { a: 4.955, c: 3.383, u: 0.307 }, 'β-PbO₂'),
  OsO2: M('rutile', ['Os', 'O'], { a: 4.500, c: 3.184, u: 0.308 }), NbO2: M('rutile', ['Nb', 'O'], { a: 4.846, c: 3.032, u: 0.30 }, '高温相近似'),
  HfO2: M('fluorite', ['Hf', 'O'], { a: 5.08 }, '立方相'), PrO2: M('fluorite', ['Pr', 'O'], { a: 5.393 }), SrF2: M('fluorite', ['Sr', 'F'], { a: 5.800 }),
  BaF2: M('fluorite', ['Ba', 'F'], { a: 6.200 }), Li2O: M('fluorite', ['O', 'Li'], { a: 4.611 }, '反萤石'),
  SrO: M('rocksalt', ['Sr', 'O'], { a: 5.160 }), BaO: M('rocksalt', ['Ba', 'O'], { a: 5.523 }), CdO: M('rocksalt', ['Cd', 'O'], { a: 4.695 }),
  ZrN: M('rocksalt', ['Zr', 'N'], { a: 4.578 }), VN: M('rocksalt', ['V', 'N'], { a: 4.139 }), CrN: M('rocksalt', ['Cr', 'N'], { a: 4.149 }), ScN: M('rocksalt', ['Sc', 'N'], { a: 4.501 }),
  HfC: M('rocksalt', ['Hf', 'C'], { a: 4.638 }), ZrC: M('rocksalt', ['Zr', 'C'], { a: 4.698 }), NbC: M('rocksalt', ['Nb', 'C'], { a: 4.470 }), TaC: M('rocksalt', ['Ta', 'C'], { a: 4.456 }),
  VC: M('rocksalt', ['V', 'C'], { a: 4.160 }), KBr: M('rocksalt', ['K', 'Br'], { a: 6.600 }), NaF: M('rocksalt', ['Na', 'F'], { a: 4.634 }), LiCl: M('rocksalt', ['Li', 'Cl'], { a: 5.130 }),
  AgCl: M('rocksalt', ['Ag', 'Cl'], { a: 5.550 }), AgBr: M('rocksalt', ['Ag', 'Br'], { a: 5.775 }), PbTe: M('rocksalt', ['Pb', 'Te'], { a: 6.462 }), SnTe: M('rocksalt', ['Sn', 'Te'], { a: 6.327 }),
  AlP: M('zincblende', ['Al', 'P'], { a: 5.463 }), AlAs: M('zincblende', ['Al', 'As'], { a: 5.661 }), GaSb: M('zincblende', ['Ga', 'Sb'], { a: 6.096 }), InSb: M('zincblende', ['In', 'Sb'], { a: 6.479 }),
  CuCl: M('zincblende', ['Cu', 'Cl'], { a: 5.420 }), CuBr: M('zincblende', ['Cu', 'Br'], { a: 5.690 }), CuI: M('zincblende', ['Cu', 'I'], { a: 6.054 }), BP: M('zincblende', ['B', 'P'], { a: 4.538 }),
  ZnTe: M('zincblende', ['Zn', 'Te'], { a: 6.101 }), CdSe: M('zincblende', ['Cd', 'Se'], { a: 6.052 }, '闪锌矿相'), HgTe: M('zincblende', ['Hg', 'Te'], { a: 6.461 }),
  InN: M('wurtzite', ['In', 'N'], { a: 3.538, c: 5.703, u: 0.377 }), BeO: M('wurtzite', ['Be', 'O'], { a: 2.698, c: 4.380, u: 0.378 }),
  'CdSe-wz': M('wurtzite', ['Cd', 'Se'], { a: 4.299, c: 7.010, u: 0.377 }, '纤锌矿相'), 'ZnS-wz': M('wurtzite', ['Zn', 'S'], { a: 3.821, c: 6.257, u: 0.375 }, '纤锌矿相'),
  CaTiO3: M('perovskite', ['Ca', 'Ti', 'O'], { a: 3.840 }, '赝立方'), PbTiO3: M('perovskite', ['Pb', 'Ti', 'O'], { a: 3.970 }, '立方相'),
  SrRuO3: M('perovskite', ['Sr', 'Ru', 'O'], { a: 3.930 }, '赝立方'), SrZrO3: M('perovskite', ['Sr', 'Zr', 'O'], { a: 4.100 }, '赝立方'),
  LaMnO3: M('perovskite', ['La', 'Mn', 'O'], { a: 3.950 }, '赝立方'), LaFeO3: M('perovskite', ['La', 'Fe', 'O'], { a: 3.930 }, '赝立方'),
  LaCoO3: M('perovskite', ['La', 'Co', 'O'], { a: 3.830 }, '赝立方'), LaNiO3: M('perovskite', ['La', 'Ni', 'O'], { a: 3.840 }, '赝立方'),
  BaZrO3: M('perovskite', ['Ba', 'Zr', 'O'], { a: 4.193 }), KNbO3: M('perovskite', ['K', 'Nb', 'O'], { a: 4.022 }, '立方相'),
  MAPbI3: M('perovskite', ['Cs', 'Pb', 'I'], { a: 6.330 }, '用 Cs 代替 MA⁺ 的近似骨架，请自行替换 A 位'), CsSnI3: M('perovskite', ['Cs', 'Sn', 'I'], { a: 6.219 }, '立方 α 相'),
  Sn: M('diamond', ['Sn'], { a: 6.489 }, 'α-Sn'), Sr: M('fcc', ['Sr'], { a: 6.084 }), Ce: M('fcc', ['Ce'], { a: 5.161 }, 'γ-Ce'), Yb: M('fcc', ['Yb'], { a: 5.485 }),
  Th: M('fcc', ['Th'], { a: 5.084 }), Rb: M('bcc', ['Rb'], { a: 5.585 }), Cs: M('bcc', ['Cs'], { a: 6.141 }), Eu: M('bcc', ['Eu'], { a: 4.581 }), Mn: M('bcc', ['Mn'], { a: 2.89 }, 'δ-Mn 近似（α-Mn 结构复杂）'),
  Tl: M('hcp', ['Tl'], { a: 3.456, c: 5.525 }), Tc: M('hcp', ['Tc'], { a: 2.735, c: 4.388 }), Gd: M('hcp', ['Gd'], { a: 3.636, c: 5.783 }), La: M('hcp', ['La'], { a: 3.770, c: 6.06 }, '近似（实际为 dhcp）'),

  // ---- 1.0.5 扩充：硫化物、层状、二维、有序合金、MXene、更多氧化物/卤化物 ----
  FeS2: M('pyrite', ['Fe', 'S'], { a: 5.417, u: 0.3848 }, '黄铁矿'), CoS2: M('pyrite', ['Co', 'S'], { a: 5.538, u: 0.389 }), NiS2: M('pyrite', ['Ni', 'S'], { a: 5.677, u: 0.395 }),
  MnS2: M('pyrite', ['Mn', 'S'], { a: 6.101, u: 0.401 }), RuS2: M('pyrite', ['Ru', 'S'], { a: 5.610, u: 0.388 }), CoSe2: M('pyrite', ['Co', 'Se'], { a: 5.859, u: 0.385 }, '立方相近似'),
  NiSe2: M('pyrite', ['Ni', 'Se'], { a: 5.960, u: 0.383 }), PtP2: M('pyrite', ['Pt', 'P'], { a: 5.696, u: 0.388 }),
  NiAs: M('nias', ['Ni', 'As'], { a: 3.619, c: 5.034 }), NiS: M('nias', ['Ni', 'S'], { a: 3.440, c: 5.350 }, '高温 α-NiS'), FeS: M('nias', ['Fe', 'S'], { a: 3.446, c: 5.877 }, '理想 NiAs 型（陨硫铁为其超结构）'),
  CoS: M('nias', ['Co', 'S'], { a: 3.367, c: 5.160 }), NiSe: M('nias', ['Ni', 'Se'], { a: 3.661, c: 5.356 }), MnTe: M('nias', ['Mn', 'Te'], { a: 4.148, c: 6.711 }),
  CrSb: M('nias', ['Cr', 'Sb'], { a: 4.127, c: 5.451 }), FeSe: M('nias', ['Fe', 'Se'], { a: 3.62, c: 5.88 }, '六方相近似（超导 FeSe 为四方 PbO 型）'), CoTe: M('nias', ['Co', 'Te'], { a: 3.89, c: 5.36 }),
  LiCoO2: M('layered', ['Li', 'Co', 'O'], { a: 2.816, c: 14.05, u: 0.2396 }, '层状正极 O3 相'), LiNiO2: M('layered', ['Li', 'Ni', 'O'], { a: 2.878, c: 14.19, u: 0.2415 }),
  NaCoO2: M('layered', ['Na', 'Co', 'O'], { a: 2.889, c: 15.60, u: 0.2335 }, 'O3 相近似'), NaFeO2: M('layered', ['Na', 'Fe', 'O'], { a: 3.022, c: 16.09, u: 0.2325 }, 'α-NaFeO₂'),
  LiCrO2: M('layered', ['Li', 'Cr', 'O'], { a: 2.900, c: 14.41, u: 0.240 }), NaCrO2: M('layered', ['Na', 'Cr', 'O'], { a: 2.975, c: 15.96, u: 0.234 }),
  LiVO2: M('layered', ['Li', 'V', 'O'], { a: 2.84, c: 14.83, u: 0.240 }), LiMnO2: M('layered', ['Li', 'Mn', 'O'], { a: 2.84, c: 14.40, u: 0.240 }, '层状近似（实际为正交相）'),
  CdI2: M('cdi2', ['Cd', 'I'], { a: 4.24, c: 6.84, u: 0.249 }), PbI2: M('cdi2', ['Pb', 'I'], { a: 4.557, c: 6.979, u: 0.265 }), 'TiS2-bulk': M('cdi2', ['Ti', 'S'], { a: 3.407, c: 5.695, u: 0.250 }, '体相'),
  'SnS2-bulk': M('cdi2', ['Sn', 'S'], { a: 3.648, c: 5.899, u: 0.249 }, '体相'), 'ZrS2-bulk': M('cdi2', ['Zr', 'S'], { a: 3.662, c: 5.813, u: 0.250 }, '体相'), 'PtSe2-bulk': M('cdi2', ['Pt', 'Se'], { a: 3.728, c: 5.081, u: 0.255 }, '体相'),
  'TiSe2-bulk': M('cdi2', ['Ti', 'Se'], { a: 3.540, c: 6.008, u: 0.255 }, '体相'), 'Mg(OH)2': M('cdi2', ['Mg', 'O'], { a: 3.142, c: 4.766, u: 0.22 }, '水镁石骨架（缺 H，需自行加氢）'),
  TiS2: M('mx2_1t', ['Ti', 'S'], { a: 3.407, c: 20, h: 1.43 }, '1T 单层'), ZrS2: M('mx2_1t', ['Zr', 'S'], { a: 3.662, c: 20, h: 1.45 }, '1T 单层'), HfS2: M('mx2_1t', ['Hf', 'S'], { a: 3.635, c: 20, h: 1.45 }, '1T 单层'),
  SnS2: M('mx2_1t', ['Sn', 'S'], { a: 3.648, c: 20, h: 1.47 }, '1T 单层'), SnSe2: M('mx2_1t', ['Sn', 'Se'], { a: 3.811, c: 20, h: 1.56 }, '1T 单层'), ZrSe2: M('mx2_1t', ['Zr', 'Se'], { a: 3.770, c: 20, h: 1.60 }, '1T 单层'),
  TiSe2: M('mx2_1t', ['Ti', 'Se'], { a: 3.540, c: 20, h: 1.55 }, '1T 单层'), PtS2: M('mx2_1t', ['Pt', 'S'], { a: 3.543, c: 20, h: 1.23 }, '1T 单层'), PtSe2: M('mx2_1t', ['Pt', 'Se'], { a: 3.728, c: 20, h: 1.31 }, '1T 单层'),
  PdSe2: M('mx2_1t', ['Pd', 'Se'], { a: 3.74, c: 20, h: 1.30 }, '1T 单层近似（实际为五边形相）'), VSe2: M('mx2_1t', ['V', 'Se'], { a: 3.356, c: 20, h: 1.57 }, '1T 单层'), VS2: M('mx2_1t', ['V', 'S'], { a: 3.221, c: 20, h: 1.48 }, '1T 单层'),
  'MoS2-1T': M('mx2_1t', ['Mo', 'S'], { a: 3.190, c: 20, h: 1.59 }, '1T 金属相单层'), 'WS2-1T': M('mx2_1t', ['W', 'S'], { a: 3.20, c: 20, h: 1.58 }, '1T 单层'), 'TaS2-1T': M('mx2_1t', ['Ta', 'S'], { a: 3.36, c: 20, h: 1.47 }, '1T 单层'),
  NiTe2: M('mx2_1t', ['Ni', 'Te'], { a: 3.86, c: 20, h: 1.70 }, '1T 单层'),
  NbSe2: M('mx2', ['Nb', 'Se'], { a: 3.444, c: 20, h: 1.68 }, '2H 单层'), NbS2: M('mx2', ['Nb', 'S'], { a: 3.33, c: 20, h: 1.57 }, '2H 单层'), TaS2: M('mx2', ['Ta', 'S'], { a: 3.315, c: 20, h: 1.56 }, '2H 单层'),
  TaSe2: M('mx2', ['Ta', 'Se'], { a: 3.436, c: 20, h: 1.67 }, '2H 单层'), VS2_2H: M('mx2', ['V', 'S'], { a: 3.17, c: 20, h: 1.49 }, '2H 单层'),
  'MoS2-bulk': M('mx2_bulk', ['Mo', 'S'], { a: 3.160, c: 12.294, u: 0.621 }, '2H 体相'), 'WS2-bulk': M('mx2_bulk', ['W', 'S'], { a: 3.153, c: 12.323, u: 0.622 }, '2H 体相'),
  'MoSe2-bulk': M('mx2_bulk', ['Mo', 'Se'], { a: 3.289, c: 12.927, u: 0.621 }, '2H 体相'), 'WSe2-bulk': M('mx2_bulk', ['W', 'Se'], { a: 3.282, c: 12.960, u: 0.621 }, '2H 体相'),
  graphite: M('graphite', ['C'], { a: 2.464, c: 6.711 }, 'AB 堆垛石墨'), 'hBN-bulk': M('hbn_bulk', ['B', 'N'], { a: 2.504, c: 6.661 }, '体相 h-BN'),
  Pt3Ni: M('l12', ['Pt', 'Ni'], { a: 3.83 }), Pt3Co: M('l12', ['Pt', 'Co'], { a: 3.85 }), Pt3Fe: M('l12', ['Pt', 'Fe'], { a: 3.87 }), Pt3Ti: M('l12', ['Pt', 'Ti'], { a: 3.90 }),
  Pt3Y: M('l12', ['Pt', 'Y'], { a: 4.07 }), Pt3Sc: M('l12', ['Pt', 'Sc'], { a: 3.96 }), Pd3Fe: M('l12', ['Pd', 'Fe'], { a: 3.85 }), Ni3Al: M('l12', ['Ni', 'Al'], { a: 3.572 }),
  Ni3Fe: M('l12', ['Ni', 'Fe'], { a: 3.552 }), Cu3Au: M('l12', ['Cu', 'Au'], { a: 3.749 }), Cu3Pt: M('l12', ['Cu', 'Pt'], { a: 3.69 }), Pt3Sn: M('l12', ['Pt', 'Sn'], { a: 4.00 }),
  Ir3Ti: M('l12', ['Ir', 'Ti'], { a: 3.87 }), Ni3Ga: M('l12', ['Ni', 'Ga'], { a: 3.58 }),
  FePt: M('l10', ['Fe', 'Pt'], { a: 3.86, c: 3.71 }), CoPt: M('l10', ['Co', 'Pt'], { a: 3.80, c: 3.70 }), CuAu: M('l10', ['Cu', 'Au'], { a: 3.96, c: 3.67 }),
  NiPt: M('l10', ['Ni', 'Pt'], { a: 3.83, c: 3.59 }), FePd: M('l10', ['Fe', 'Pd'], { a: 3.85, c: 3.72 }), MnPt: M('l10', ['Mn', 'Pt'], { a: 4.00, c: 3.67 }), TiAl: M('l10', ['Ti', 'Al'], { a: 4.00, c: 4.07 }),
  NiAl: M('cscl', ['Ni', 'Al'], { a: 2.887 }), CuZn: M('cscl', ['Cu', 'Zn'], { a: 2.952 }, 'β-黄铜'), FeAl: M('cscl', ['Fe', 'Al'], { a: 2.909 }), CoAl: M('cscl', ['Co', 'Al'], { a: 2.862 }),
  NiTi: M('cscl', ['Ni', 'Ti'], { a: 3.015 }, '奥氏体相'), FeCo: M('cscl', ['Fe', 'Co'], { a: 2.857 }), CuPd: M('cscl', ['Cu', 'Pd'], { a: 2.988 }), CsBr: M('cscl', ['Cs', 'Br'], { a: 4.296 }), CsI: M('cscl', ['Cs', 'I'], { a: 4.567 }),
  Ti3C2: M('mxene3', ['Ti', 'C'], { a: 3.07, c: 25, h: 1.16, x: 2.33 }, '裸 MXene（无 –O/–OH/–F 端基）'), Ti3N2: M('mxene3', ['Ti', 'N'], { a: 2.99, c: 25, h: 1.10, x: 2.24 }, '裸 MXene'),
  V3C2: M('mxene3', ['V', 'C'], { a: 2.93, c: 25, h: 1.06, x: 2.16 }, '裸 MXene'), Nb3C2: M('mxene3', ['Nb', 'C'], { a: 3.13, c: 25, h: 1.20, x: 2.45 }, '裸 MXene'),
  Ti2C: M('mxene2', ['Ti', 'C'], { a: 3.04, c: 25, h: 1.15 }, '裸 MXene'), V2C: M('mxene2', ['V', 'C'], { a: 2.90, c: 25, h: 1.05 }, '裸 MXene'), Nb2C: M('mxene2', ['Nb', 'C'], { a: 3.13, c: 25, h: 1.20 }, '裸 MXene'),
  Mo2C: M('mxene2', ['Mo', 'C'], { a: 2.99, c: 25, h: 1.12 }, '裸 MXene'), Ti2N: M('mxene2', ['Ti', 'N'], { a: 2.98, c: 25, h: 1.10 }, '裸 MXene'),
  MgF2: M('rutile', ['Mg', 'F'], { a: 4.623, c: 3.052, u: 0.303 }), FeF2: M('rutile', ['Fe', 'F'], { a: 4.697, c: 3.309, u: 0.300 }), ZnF2: M('rutile', ['Zn', 'F'], { a: 4.704, c: 3.134, u: 0.303 }),
  NiF2: M('rutile', ['Ni', 'F'], { a: 4.651, c: 3.084, u: 0.302 }), CoF2: M('rutile', ['Co', 'F'], { a: 4.695, c: 3.180, u: 0.306 }), MnF2: M('rutile', ['Mn', 'F'], { a: 4.873, c: 3.310, u: 0.305 }),
  RhO2: M('rutile', ['Rh', 'O'], { a: 4.489, c: 3.090, u: 0.307 }), TaO2: M('rutile', ['Ta', 'O'], { a: 4.71, c: 3.07, u: 0.30 }, '近似'), WO2: M('rutile', ['W', 'O'], { a: 4.86, c: 2.77, u: 0.30 }, '理想金红石近似（实际单斜畸变）'),
  MoO2: M('rutile', ['Mo', 'O'], { a: 4.86, c: 2.81, u: 0.30 }, '理想金红石近似（实际单斜畸变）'), TiO2_rutile: M('rutile', ['Ti', 'O'], { a: 4.594, c: 2.959, u: 0.305 }, '金红石相（同 TiO2）'),
  Rh2O3: M('corundum', ['Rh', 'O'], { a: 5.127, c: 13.853, u: 0.352, x: 0.300 }, '刚玉型近似'), In2O3_c: M('corundum', ['In', 'O'], { a: 5.487, c: 14.510, u: 0.357, x: 0.292 }, '高压刚玉相（常压为方铁锰矿）'),
  CdF2: M('fluorite', ['Cd', 'F'], { a: 5.388 }), PbF2: M('fluorite', ['Pb', 'F'], { a: 5.940 }, 'β-PbF₂'), Na2O: M('fluorite', ['O', 'Na'], { a: 5.550 }, '反萤石'), K2O: M('fluorite', ['O', 'K'], { a: 6.436 }, '反萤石'),
  Li2S: M('fluorite', ['S', 'Li'], { a: 5.708 }, '反萤石'), Na2S: M('fluorite', ['S', 'Na'], { a: 6.540 }, '反萤石'), Mg2Si: M('fluorite', ['Si', 'Mg'], { a: 6.351 }, '反萤石'),
  CoSi2: M('fluorite', ['Co', 'Si'], { a: 5.365 }), NiSi2: M('fluorite', ['Ni', 'Si'], { a: 5.406 }), 'ZrO2-c': M('fluorite', ['Zr', 'O'], { a: 5.070 }, '立方相（同 ZrO2）'), Y2O3_f: M('fluorite', ['Y', 'O'], { a: 5.30 }, '缺陷萤石近似，需去氧'),
  EuO: M('rocksalt', ['Eu', 'O'], { a: 5.144 }), TiO: M('rocksalt', ['Ti', 'O'], { a: 4.180 }), VO: M('rocksalt', ['V', 'O'], { a: 4.073 }), NbN: M('rocksalt', ['Nb', 'N'], { a: 4.392 }),
  HfN: M('rocksalt', ['Hf', 'N'], { a: 4.520 }), TaN: M('rocksalt', ['Ta', 'N'], { a: 4.33 }, '立方 δ 相'), MoC: M('rocksalt', ['Mo', 'C'], { a: 4.27 }, 'δ-MoC'), WC_c: M('rocksalt', ['W', 'C'], { a: 4.27 }, '立方近似（常见 WC 为六方）'),
  MgS: M('rocksalt', ['Mg', 'S'], { a: 5.203 }), CaS: M('rocksalt', ['Ca', 'S'], { a: 5.690 }), SrS: M('rocksalt', ['Sr', 'S'], { a: 6.020 }), PbSe: M('rocksalt', ['Pb', 'Se'], { a: 6.124 }),
  NaBr: M('rocksalt', ['Na', 'Br'], { a: 5.973 }), NaI: M('rocksalt', ['Na', 'I'], { a: 6.473 }), KI: M('rocksalt', ['K', 'I'], { a: 7.066 }), KF: M('rocksalt', ['K', 'F'], { a: 5.347 }),
  RbCl: M('rocksalt', ['Rb', 'Cl'], { a: 6.581 }), LiH: M('rocksalt', ['Li', 'H'], { a: 4.083 }), LiBr: M('rocksalt', ['Li', 'Br'], { a: 5.501 }), MnS: M('rocksalt', ['Mn', 'S'], { a: 5.224 }, 'α-MnS'),
  AlSb: M('zincblende', ['Al', 'Sb'], { a: 6.136 }), BAs: M('zincblende', ['B', 'As'], { a: 4.777 }), 'CdS-zb': M('zincblende', ['Cd', 'S'], { a: 5.832 }, '闪锌矿相'), 'ZnO-zb': M('zincblende', ['Zn', 'O'], { a: 4.58 }, '闪锌矿相（亚稳）'),
  'GaN-zb': M('zincblende', ['Ga', 'N'], { a: 4.50 }, '立方 GaN'), HgSe: M('zincblende', ['Hg', 'Se'], { a: 6.084 }), HgS: M('zincblende', ['Hg', 'S'], { a: 5.852 }, '黑辰砂'), AgI_zb: M('zincblende', ['Ag', 'I'], { a: 6.499 }, 'γ-AgI'),
  AgI: M('wurtzite', ['Ag', 'I'], { a: 4.592, c: 7.510, u: 0.375 }, 'β-AgI'), 'SiC-2H': M('wurtzite', ['Si', 'C'], { a: 3.076, c: 5.048, u: 0.375 }, '2H-SiC'), 'ZnSe-wz': M('wurtzite', ['Zn', 'Se'], { a: 3.996, c: 6.626, u: 0.375 }, '纤锌矿相'),
  MgO_wz: M('wurtzite', ['Mg', 'O'], { a: 3.30, c: 5.27, u: 0.38 }, '假想纤锌矿相（理论研究用）'),
  CsPbCl3: M('perovskite', ['Cs', 'Pb', 'Cl'], { a: 5.605 }, '立方相'), SrFeO3: M('perovskite', ['Sr', 'Fe', 'O'], { a: 3.851 }), SrCoO3: M('perovskite', ['Sr', 'Co', 'O'], { a: 3.835 }),
  BaSnO3: M('perovskite', ['Ba', 'Sn', 'O'], { a: 4.116 }), SrVO3: M('perovskite', ['Sr', 'V', 'O'], { a: 3.842 }), SrMnO3: M('perovskite', ['Sr', 'Mn', 'O'], { a: 3.806 }, '立方相'),
  LaCrO3: M('perovskite', ['La', 'Cr', 'O'], { a: 3.88 }, '赝立方'), BaCeO3: M('perovskite', ['Ba', 'Ce', 'O'], { a: 4.40 }, '赝立方'), KMgF3: M('perovskite', ['K', 'Mg', 'F'], { a: 3.989 }),
  NaNbO3: M('perovskite', ['Na', 'Nb', 'O'], { a: 3.94 }, '赝立方'), BiFeO3: M('perovskite', ['Bi', 'Fe', 'O'], { a: 3.96 }, '赝立方（实际为 R3c）'), CsSnBr3: M('perovskite', ['Cs', 'Sn', 'Br'], { a: 5.80 }),
  FAPbI3: M('perovskite', ['Cs', 'Pb', 'I'], { a: 6.36 }, '用 Cs 代替 FA⁺ 的近似骨架，请自行替换 A 位'), CsGeI3: M('perovskite', ['Cs', 'Ge', 'I'], { a: 6.05 }, '立方近似'),
  NiMn2O4: M('spinel', ['Ni', 'Mn', 'O'], { a: 8.39, u: 0.262 }, '理想阳离子分布'), CuCo2O4: M('spinel', ['Cu', 'Co', 'O'], { a: 8.10, u: 0.263 }), FeCo2O4: M('spinel', ['Fe', 'Co', 'O'], { a: 8.25, u: 0.260 }),
  CoCr2O4: M('spinel', ['Co', 'Cr', 'O'], { a: 8.33, u: 0.264 }), MgCr2O4: M('spinel', ['Mg', 'Cr', 'O'], { a: 8.333, u: 0.261 }), ZnGa2O4: M('spinel', ['Zn', 'Ga', 'O'], { a: 8.335, u: 0.261 }),
  Li4Ti5O12: M('spinel', ['Li', 'Ti', 'O'], { a: 8.36, u: 0.263 }, '用 LiTi₂O₄ 骨架近似，需按 16d 位 Li/Ti 1:5 自行替换'), Co3S4: M('spinel', ['Co', 'Co', 'S'], { a: 9.40, u: 0.257 }), Ni3S4: M('spinel', ['Ni', 'Ni', 'S'], { a: 9.48, u: 0.257 }),
  Tb: M('hcp', ['Tb'], { a: 3.601, c: 5.694 }), Dy: M('hcp', ['Dy'], { a: 3.593, c: 5.654 }), Ho: M('hcp', ['Ho'], { a: 3.578, c: 5.618 }), Er: M('hcp', ['Er'], { a: 3.559, c: 5.585 }),
  Lu: M('hcp', ['Lu'], { a: 3.505, c: 5.549 }), Tm: M('hcp', ['Tm'], { a: 3.538, c: 5.554 }), Li_hcp: M('hcp', ['Li'], { a: 3.11, c: 5.09 }, '低温相近似'),
  Ac: M('fcc', ['Ac'], { a: 5.67 }), 'Co-fcc': M('fcc', ['Co'], { a: 3.544 }, 'β-Co'), 'Fe-fcc': M('fcc', ['Fe'], { a: 3.59 }, 'γ-Fe（奥氏体）'), Ar: M('fcc', ['Ar'], { a: 5.26 }, '低温固体'),
};
// 名称别名（中文/化学式变体）
export const ALIAS = { 四氧化三钴: 'Co3O4', 氧化钴: 'Co3O4', 四氧化三铁: 'Fe3O4', 磁铁矿: 'Fe3O4', 四氧化三锰: 'Mn3O4', 尖晶石: 'MgAl2O4', 镁铝尖晶石: 'MgAl2O4', 钴酸镍: 'NiCo2O4', 铁酸钴: 'CoFe2O4', 铁酸镍: 'NiFe2O4', 铁酸锌: 'ZnFe2O4', 锰酸锂: 'LiMn2O4',
  氧化铝: 'Al2O3', 刚玉: 'Al2O3', 三氧化二铝: 'Al2O3', 氧化铁: 'Fe2O3', 赤铁矿: 'Fe2O3', 三氧化二铁: 'Fe2O3', 氧化铬: 'Cr2O3', 三氧化二铬: 'Cr2O3', 锐钛矿: 'TiO2-anatase', anatase: 'TiO2-anatase', Anatase: 'TiO2-anatase',
  rutile: 'TiO2', Rutile: 'TiO2', 氧化亚铜: 'Cu2O', 氧化银: 'Ag2O', 氧化镍: 'NiO', 氧化锰: 'MnO', 氧化亚铁: 'FeO', 氧化钙: 'CaO', 二氧化锡: 'SnO2', 氧化锡: 'SnO2', 二氧化锆: 'ZrO2', 氧化锆: 'ZrO2', 二氧化铪: 'HfO2',
  二氧化钌: 'RuO2', 氧化钌: 'RuO2', 二氧化铱: 'IrO2', 氧化铱: 'IrO2', 二氧化锰: 'MnO2', 氮化镓: 'GaN', 氮化铝: 'AlN', 碳化硅: 'SiC', 砷化镓: 'GaAs', 硫化锌: 'ZnS', 硫化镉: 'CdS', 氮化钛: 'TiN', 碳化钛: 'TiC',
  钛酸钡: 'BaTiO3', 钛酸铅: 'PbTiO3', 钛酸钙: 'CaTiO3', 二硫化钨: 'WS2', 二硒化钼: 'MoSe2', 氮化硼: 'hBN', 氟化钙: 'CaF2', 萤石: 'CaF2', 锗: 'Ge', 铅: 'Pb', 钙: 'Ca', 铬: 'Cr', 钒: 'V', 铌: 'Nb', 钽: 'Ta', 锆: 'Zr', 铪: 'Hf', 锂: 'Li', 钠: 'Na', 钾: 'K',
  锇: 'Os', 铼: 'Re', 镉: 'Cd', 铈: 'Ce', 锡: 'Sn', 锰: 'Mn',
  石墨烯: 'graphene', 金刚石: 'C', 二氧化钛: 'TiO2', 金红石: 'TiO2', 氧化锌: 'ZnO', 氧化镁: 'MgO', 氯化钠: 'NaCl', 二氧化铈: 'CeO2', 氧化铈: 'CeO2',
  二硫化钼: 'MoS2', 钛酸锶: 'SrTiO3', 硅: 'Si', 铜: 'Cu', 银: 'Ag', 金: 'Au', 铂: 'Pt', 钯: 'Pd', 镍: 'Ni', 铝: 'Al', 铁: 'Fe', 钴: 'Co', 钛: 'Ti', 镁: 'Mg', 锌: 'Zn', 钌: 'Ru', 铱: 'Ir', 铑: 'Rh', 钨: 'W', 钼: 'Mo',
  黄铁矿: 'FeS2', 二硫化铁: 'FeS2', 二硫化钴: 'CoS2', 二硫化镍: 'NiS2', 硫化镍: 'NiS', 硫化亚铁: 'FeS', 硫化钴: 'CoS', 砷化镍: 'NiAs', 钴酸锂: 'LiCoO2', 镍酸锂: 'LiNiO2', 钴酸钠: 'NaCoO2', 锰酸锂: 'LiMn2O4',
  钛酸锂: 'Li4Ti5O12', 二硫化钛: 'TiS2', 二硫化锆: 'ZrS2', 二硫化锡: 'SnS2', 二硒化铂: 'PtSe2', 二硫化铂: 'PtS2', 二硒化钒: 'VSe2', 二硒化铌: 'NbSe2', 二硫化钽: 'TaS2', 二硒化钨: 'WSe2', 二碲化钼: 'MoTe2',
  碘化铅: 'PbI2', 碘化镉: 'CdI2', 石墨: 'graphite', Graphite: 'graphite', 铂镍合金: 'Pt3Ni', 铂钴合金: 'Pt3Co', 铁铂合金: 'FePt', 镍铝合金: 'NiAl', 黄铜: 'CuZn', 镍钛合金: 'NiTi', 碳化钛MXene: 'Ti3C2', MXene: 'Ti3C2', 'Ti3C2Tx': 'Ti3C2',
  氟化镁: 'MgF2', 氧化钛: 'TiO', 氧化铕: 'EuO', 氮化铌: 'NbN', 硫化铅: 'PbS', 硒化铅: 'PbSe', 碲化铅: 'PbTe', 氧化亚锡: 'SnO2', 二氧化铑: 'RhO2', 氧化镓: 'Ga2O3', 氧化钒: 'V2O3', 二氧化钒: 'VO2', 氧化铍: 'BeO', 氮化铟: 'InN', 碘化银: 'AgI',
  磷化铟: 'InP', 磷化镓: 'GaP', 砷化铟: 'InAs', 锑化铟: 'InSb', 碲化镉: 'CdTe', 硒化锌: 'ZnSe', 硒化镉: 'CdSe', 氟化锂: 'LiF', 氯化钾: 'KCl', 溴化钾: 'KBr', 氧化锂: 'Li2O', 硫化锂: 'Li2S', 钌: 'Ru', 硅化镁: 'Mg2Si',
  钛酸锶钡: 'BaTiO3', 锆酸钡: 'BaZrO3', 铁酸铋: 'BiFeO3', 锰酸镧: 'LaMnO3', 钴酸镧: 'LaCoO3', 镍酸镧: 'LaNiO3', 铁酸镧: 'LaFeO3', 铝酸镧: 'LaAlO3', 锡酸钡: 'BaSnO3', 铬酸镧: 'LaCrO3', 镁铬尖晶石: 'MgCr2O4', 钴酸铜: 'CuCo2O4',
  'h-BN': 'hBN', hbn: 'hBN', GRAPHENE: 'graphene', Graphene: 'graphene' };

export function findMaterial(name) {
  const n = String(name || '').trim().replace(/\s+/g, '');
  if (MATERIALS[n]) return { key: n, ...MATERIALS[n] };
  if (ALIAS[n]) return { key: ALIAS[n], ...MATERIALS[ALIAS[n]] };
  const k = Object.keys(MATERIALS).find(x => x.toLowerCase() === n.toLowerCase());
  return k ? { key: k, ...MATERIALS[k] } : null;
}

// 体相：material 名称，或 { prototype, elements, a, c, u }
export function buildBulk({ material = null, prototype = null, elements = null, a = null, c = null, u = null, h = null, x = null, primitive = false } = {}) {
  let proto, sites, p;
  if (material) {
    const m = findMaterial(material);
    if (!m) throw new Error(`材料库里没有 “${material}”。可以：① 在“晶体”页选“联网查找（COD 晶体数据库）”；② 导入 CIF / POSCAR；③ 改用原型（${Object.keys(PROTOTYPES).join('/')}）+ 元素 + 晶格常数；④ 让 AI 识别（会给出晶格与原子坐标）`);
    proto = m.proto; sites = m.sites; p = { ...m.p };
  } else {
    if (!PROTOTYPES[prototype]) throw new Error(`未知晶体原型 ${prototype}，可选：${Object.keys(PROTOTYPES).join(', ')}`);
    proto = prototype; sites = (Array.isArray(elements) ? elements : String(elements || '').split(/[\s,]+/)).filter(Boolean).map(normalizeSymbol); p = {};
  }
  if (a != null && a !== '') p.a = +a; if (c != null && c !== '') p.c = +c; if (u != null && u !== '') p.u = +u; if (h != null && h !== '') p.h = +h; if (x != null && x !== '') p.x = +x;
  const P = PROTOTYPES[proto];
  for (const k of P.params) if (p[k] == null || !Number.isFinite(p[k])) throw new Error(`${P.label} 需要参数 ${k}`);
  if (sites.length < P.sites.length) throw new Error(`${P.label} 需要 ${P.sites.length} 种元素（${P.sites.join('、')} 位），例如 ${P.sites.length === 2 ? '["Zn","O"]' : P.sites.length === 3 ? '["Sr","Ti","O"]' : '["Cu"]'}`);
  const map = Object.fromEntries(P.sites.map((s, i) => [s, sites[i]]));
  const lat = P.cell(p);
  const basis = typeof P.basis === 'function' ? P.basis(p) : P.basis;
  let atoms = basis.map(([s, x, y, z]) => { const cart = fracToCart([((x % 1) + 1) % 1, ((y % 1) + 1) % 1, ((z % 1) + 1) % 1], lat); return { el: map[s], x: cart[0], y: cart[1], z: cart[2] }; });
  let s = makeStructure(atoms, lat, material || `${sites.join('')} ${P.label}`);
  if (primitive && PRIM_OF[proto]) s = toPrimitive(s, PRIM_OF[proto]);
  s.title = `${material || sites.join('')} (${P.label}${primitive ? '，原胞' : ''})`;
  return s;
}
const PRIM_OF = { fcc: 'fcc', diamond: 'fcc', zincblende: 'fcc', rocksalt: 'fcc', fluorite: 'fcc', spinel: 'fcc', bcc: 'bcc' };
function toPrimitive(conv, proto) {
  const a = norm(conv.lattice[0]);
  const lat = proto === 'bcc' ? [[-a / 2, a / 2, a / 2], [a / 2, -a / 2, a / 2], [a / 2, a / 2, -a / 2]] : [[0, a / 2, a / 2], [a / 2, 0, a / 2], [a / 2, a / 2, 0]];
  const seen = [];
  for (const at of conv.atoms) {
    const f = cartToFrac([at.x, at.y, at.z], lat).map(v => ((v % 1) + 1) % 1).map(v => (Math.abs(v - 1) < 1e-6 ? 0 : v));
    if (!seen.some(o => o.el === at.el && f.every((v, i) => Math.min(Math.abs(v - o.f[i]), 1 - Math.abs(v - o.f[i])) < 1e-4))) seen.push({ el: at.el, f });
  }
  return makeStructure(seen.map(o => { const c = fracToCart(o.f, lat); return { el: o.el, x: c[0], y: c[1], z: c[2] }; }), lat, conv.title);
}

// ---------- 表面：表面基矢的构造（改编自 ASE，见 ase-surface.js，LGPL-2.1-or-later） ----------
const det3i = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
const matmul = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));

function orient(bulk, miller, repeats) {
  const B = surfaceBasis(bulk.lattice, miller);
  if (Math.abs(Math.abs(det3i(B)) - 1) > 1e-6) throw new Error('表面基矢构造失败（行列式不为 ±1）');
  const Binv = inv3(B);
  const atoms0 = bulk.atoms.map(a => {
    const f = cartToFrac([a.x, a.y, a.z], bulk.lattice);
    let g = [0, 1, 2].map(j => f[0] * Binv[0][j] + f[1] * Binv[1][j] + f[2] * Binv[2][j]);
    g = g.map(v => v - Math.floor(v + 1e-8));
    return { el: a.el, f: g };
  });
  const cell = matmul(B, bulk.lattice);
  // 沿 c3 重复
  const atoms = [];
  for (let r = 0; r < repeats; r++) for (const a of atoms0) atoms.push({ el: a.el, f: [a.f[0], a.f[1], (a.f[2] + r) / repeats] });
  let [c1, c2, c3] = [cell[0], cell[1], scale(cell[2], repeats)];
  const cart = atoms.map(a => ({ el: a.el, p: fracToCart(a.f, [c1, c2, c3]) }));   // 先用原始基矢求笛卡尔坐标
  // 面内基矢 Gauss–Lagrange 约化：得到最短、尽量正交的表面晶胞（矩形晶格给出 90°）
  for (let it = 0; it < 100; it++) {
    if (dot(c2, c2) < dot(c1, c1) - 1e-9) [c1, c2] = [c2, c1];
    const m = Math.round(dot(c1, c2) / dot(c1, c1));
    if (m === 0) break;
    c2 = sub(c2, scale(c1, m));
  }
  if (dot(c1, c2) > 1e-9 && Math.abs(norm(c1) - norm(c2)) < 1e-6) c2 = sub(c2, c1); // 六方：统一取 120°
  // 使 c3 垂直于表面（笛卡尔坐标不变）
  const n = cross(c1, c2);
  const c3p = scale(n, dot(c3, n) / dot(n, n));
  let lat = [c1, c2, c3p];
  let fr = cart.map(a => ({ el: a.el, f: cartToFrac(a.p, lat) }));
  // 旋转：a1 沿 x，a2 在 xy 平面（保持分数坐标）
  const L1 = norm(c1), d12 = dot(c1, c2) / L1;
  lat = [[L1, 0, 0], [d12, Math.sqrt(Math.max(0, dot(c2, c2) - d12 * d12)), 0], [0, 0, norm(c3p)]];
  fr = fr.map(a => ({ el: a.el, f: [pyMod(a.f[0], 1), pyMod(a.f[1], 1), a.f[2]] }));
  if (dot(cross(lat[0], lat[1]), lat[2]) < 0) lat[2] = scale(lat[2], -1);
  return { lat, atoms: fr.map(a => { const c = fracToCart(a.f, lat); return { el: a.el, x: c[0], y: c[1], z: c[2] }; }) };
}
function layerLevels(atoms, tol = 0.35) {
  const zs = [...new Set(atoms.map(a => +a.z.toFixed(4)))].sort((p, q) => p - q);
  const levels = [];
  for (const z of zs) if (!levels.length || z - levels[levels.length - 1].top > tol) levels.push({ z, top: z }); else levels[levels.length - 1].top = z;
  return levels;
}

// 切表面：layers 为原子层数；size 为面内扩胞；vacuum 为真空层（Å）；fixLayers 固定底部若干层
// 立方晶系的 Miller 指数按惯用胞给出；转换到原胞后切面，得到最小的表面原胞（与 ASE fcc111 等一致）
const PRIM = { fcc: [[0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]], bcc: [[-0.5, 0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, -0.5]] };

function millerToPrimitive(hkl, kind) {
  let n = PRIM[kind].map(v => hkl[0] * v[0] + hkl[1] * v[1] + hkl[2] * v[2]);
  if (n.some(v => Math.abs(v - Math.round(v)) > 1e-9)) n = n.map(v => v * 2);
  n = n.map(v => Math.round(v));
  const g = n.reduce((a, b) => gcd(a, b), 0) || 1;
  return n.map(v => v / g);
}
export function parseMiller(miller) {
  let v;
  if (Array.isArray(miller)) v = miller.map(Number);
  else {
    const t = String(miller).replace(/[()\[\]{}<>\s]/g, '');
    v = t.includes(',') ? t.split(',').map(Number) : (t.match(/-?\d/g) || []).map(Number);
  }
  // 六方四指数 (hkil)：i = −(h+k)，换成三指数 (hkl)
  if (v.length === 4) {
    if (v[2] !== -(v[0] + v[1])) throw new Error(`四指数 (${v.join(' ')}) 不满足 i = −(h+k)，应为 (${v[0]} ${v[1]} ${-(v[0] + v[1])} ${v[3]})`);
    v = [v[0], v[1], v[3]];
  }
  return v;
}
// 各原型常用的低指数面（界面上的快捷按钮）；六方晶系给出四指数写法
export const MILLER_HINTS = {
  fcc: ['111', '100', '110', '211', '311'], bcc: ['110', '100', '111', '211', '310'], sc: ['100', '110', '111'], hcp: ['0001', '10-10', '10-11', '11-20'],
  diamond: ['111', '100', '110'], zincblende: ['110', '100', '111'], rocksalt: ['100', '110', '111'], cscl: ['110', '100', '111'], fluorite: ['111', '110', '100', '331'],
  perovskite: ['001', '110', '111'], rutile: ['110', '101', '100', '001', '111'], anatase: ['101', '001', '100', '110'], wurtzite: ['10-10', '11-20', '0001'],
  spinel: ['111', '110', '100', '311'], corundum: ['0001', '1-102', '11-20', '10-10'], cuprite: ['111', '110', '100'], pyrite: ['100', '210', '111', '110'],
  nias: ['0001', '10-10', '11-20'], layered: ['104', '003', '110', '012'], cdi2: ['0001', '10-10'], mx2_bulk: ['0001', '10-10'], graphite: ['0001'], hbn_bulk: ['0001'],
  l12: ['111', '100', '110'], l10: ['111', '001', '100', '110'], graphene: ['001'], mx2: ['001'], mx2_1t: ['001'], mxene2: ['001'], mxene3: ['001'],
};
export function millerHints(material) { const m = findMaterial(material); return m ? MILLER_HINTS[m.proto] || ['111', '100', '110'] : ['111', '100', '110']; }
// 常用表面预设（材料 + 晶面 + 推荐层数 / 扩胞）。层数按“原子层”计，氧化物的一个化学计量单元常含 3 个原子层。
const SP = (group, material, miller, layers, size, note = '') => ({ group, material, miller, layers, size, note });
export const SURFACE_PRESETS = [
  // 金属 fcc
  SP('金属', 'Pt', '111', 4, '3x3', '最常用的催化模型面'), SP('金属', 'Pt', '100', 4, '3x3'), SP('金属', 'Pt', '110', 6, '3x2'), SP('金属', 'Pt', '211', 9, '1x3', '台阶面'),
  SP('金属', 'Pd', '111', 4, '3x3'), SP('金属', 'Pd', '100', 4, '3x3'), SP('金属', 'Cu', '111', 4, '3x3'), SP('金属', 'Cu', '100', 4, '3x3'), SP('金属', 'Cu', '110', 6, '3x2'), SP('金属', 'Cu', '211', 9, '1x3', '台阶面'),
  SP('金属', 'Ag', '111', 4, '3x3'), SP('金属', 'Ag', '100', 4, '3x3'), SP('金属', 'Au', '111', 4, '3x3'), SP('金属', 'Au', '100', 4, '3x3'), SP('金属', 'Ni', '111', 4, '3x3'), SP('金属', 'Ni', '100', 4, '3x3'),
  SP('金属', 'Ir', '111', 4, '3x3'), SP('金属', 'Rh', '111', 4, '3x3'), SP('金属', 'Al', '111', 4, '3x3'), SP('金属', 'Al', '100', 4, '3x3'),
  // 金属 hcp / bcc
  SP('金属', 'Ru', '0001', 4, '3x3'), SP('金属', 'Co', '0001', 4, '3x3'), SP('金属', 'Ti', '0001', 4, '3x3'), SP('金属', 'Zn', '0001', 4, '3x3'), SP('金属', 'Mg', '0001', 4, '3x3'), SP('金属', 'Re', '0001', 4, '3x3'), SP('金属', 'Os', '0001', 4, '3x3'),
  SP('金属', 'Ru', '10-10', 6, '3x2'), SP('金属', 'Fe', '110', 4, '3x3', 'bcc 最密面'), SP('金属', 'Fe', '100', 4, '3x3'), SP('金属', 'W', '110', 4, '3x3'), SP('金属', 'W', '100', 4, '3x3'),
  SP('金属', 'Mo', '110', 4, '3x3'), SP('金属', 'Mo', '100', 4, '3x3'), SP('金属', 'Cr', '110', 4, '3x3'), SP('金属', 'V', '110', 4, '3x3'), SP('金属', 'Nb', '110', 4, '3x3'), SP('金属', 'Ta', '110', 4, '3x3'), SP('金属', 'Li', '100', 6, '3x3', '锂负极常用'),
  // 合金
  SP('合金', 'Pt3Ni', '111', 4, '2x2', '体相终止（实际常为 Pt 皮层）'), SP('合金', 'Pt3Co', '111', 4, '2x2'), SP('合金', 'Pt3Fe', '111', 4, '2x2'), SP('合金', 'Pt3Ti', '111', 4, '2x2'), SP('合金', 'Pt3Y', '111', 4, '2x2'),
  SP('合金', 'Cu3Au', '111', 4, '2x2'), SP('合金', 'Ni3Al', '111', 4, '2x2'), SP('合金', 'Pt3Ni', '100', 4, '2x2'), SP('合金', 'FePt', '001', 4, '3x3'), SP('合金', 'FePt', '111', 4, '2x2'), SP('合金', 'CuAu', '001', 4, '3x3'),
  SP('合金', 'NiAl', '110', 4, '2x2'), SP('合金', 'CuZn', '110', 4, '2x2'), SP('合金', 'CuPd', '110', 4, '2x2'), SP('合金', 'PdIn', '110', 4, '2x2', ''),
  // 氧化物
  SP('氧化物', 'TiO2', '110', 9, '2x1', '金红石最稳定面，桥氧在顶层'), SP('氧化物', 'TiO2', '101', 9, '1x2'), SP('氧化物', 'TiO2', '100', 9, '1x2'), SP('氧化物', 'TiO2-anatase', '101', 12, '1x2', '锐钛矿最稳定面'),
  SP('氧化物', 'TiO2-anatase', '001', 9, '2x2', '高活性面'), SP('氧化物', 'CeO2', '111', 9, '2x2', '最稳定面，O–Ce–O 三层为一单元'), SP('氧化物', 'CeO2', '110', 6, '2x2'), SP('氧化物', 'CeO2', '100', 9, '2x2', '极性面，需重构或去一半表面氧'),
  SP('氧化物', 'ZrO2', '111', 9, '2x2', '立方相近似'), SP('氧化物', 'MgO', '100', 4, '3x3', '最稳定面'), SP('氧化物', 'MgO', '110', 6, '2x2'), SP('氧化物', 'NiO', '100', 4, '2x2', '需 DFT+U 与反铁磁'), SP('氧化物', 'CaO', '100', 4, '2x2'),
  SP('氧化物', 'CoO', '100', 4, '2x2'), SP('氧化物', 'ZnO', '10-10', 8, '2x2', '非极性面'), SP('氧化物', 'ZnO', '11-20', 8, '2x1', '非极性面'), SP('氧化物', 'ZnO', '0001', 8, '2x2', '极性面，需偶极校正'),
  SP('氧化物', 'Cu2O', '111', 9, '1x1'), SP('氧化物', 'Cu2O', '100', 6, '2x2'), SP('氧化物', 'Co3O4', '110', 6, '1x1'), SP('氧化物', 'Co3O4', '100', 6, '1x1'), SP('氧化物', 'Co3O4', '111', 8, '1x1'),
  SP('氧化物', 'Fe3O4', '100', 6, '1x1'), SP('氧化物', 'Fe3O4', '111', 8, '1x1'), SP('氧化物', 'MgAl2O4', '100', 6, '1x1'),
  SP('氧化物', 'Fe2O3', '0001', 12, '1x1', '赤铁矿，需 DFT+U'), SP('氧化物', 'Fe2O3', '1-102', 10, '1x1'), SP('氧化物', 'Al2O3', '0001', 12, '1x1', 'Al 终止最稳定'), SP('氧化物', 'Cr2O3', '0001', 12, '1x1'),
  SP('氧化物', 'RuO2', '110', 9, '2x1'), SP('氧化物', 'IrO2', '110', 9, '2x1'), SP('氧化物', 'SnO2', '110', 9, '2x1'), SP('氧化物', 'MnO2', '110', 9, '2x1'), SP('氧化物', 'VO2', '110', 9, '2x1'),
  SP('氧化物', 'SrTiO3', '001', 7, '2x2', 'TiO₂ 或 SrO 终止'), SP('氧化物', 'BaTiO3', '001', 7, '2x2'), SP('氧化物', 'LaMnO3', '001', 7, '2x2'), SP('氧化物', 'LaNiO3', '001', 7, '2x2'), SP('氧化物', 'LaCoO3', '001', 7, '2x2'),
  SP('氧化物', 'SrTiO3', '110', 6, '2x1'), SP('氧化物', 'LiCoO2', '104', 6, '1x1', '正极常见非极性面'), SP('氧化物', 'LiCoO2', '003', 9, '2x2', '极性面'), SP('氧化物', 'LiNiO2', '104', 6, '1x1'),
  SP('氧化物', 'Li2O', '111', 9, '2x2'), SP('氧化物', 'ThO2', '111', 9, '2x2'), SP('氧化物', 'UO2', '111', 9, '2x2'),
  // 半导体
  SP('半导体', 'Si', '100', 8, '2x2', '需重构/氢钝化'), SP('半导体', 'Si', '111', 8, '2x2'), SP('半导体', 'Si', '110', 8, '2x1'), SP('半导体', 'Ge', '100', 8, '2x2'), SP('半导体', 'C', '100', 8, '2x2', '金刚石'), SP('半导体', 'C', '111', 8, '2x2', '金刚石'),
  SP('半导体', 'GaAs', '110', 6, '2x2', '非极性解理面'), SP('半导体', 'GaAs', '100', 8, '2x2'), SP('半导体', 'GaP', '110', 6, '2x2'), SP('半导体', 'InP', '110', 6, '2x2'), SP('半导体', 'ZnS', '110', 6, '2x2'),
  SP('半导体', 'GaN', '10-10', 8, '2x2', '非极性 m 面'), SP('半导体', 'GaN', '0001', 8, '2x2', '极性 c 面'), SP('半导体', 'AlN', '10-10', 8, '2x2'), SP('半导体', 'SiC', '111', 8, '2x2'), SP('半导体', 'CdTe', '110', 6, '2x2'),
  SP('半导体', 'CdS', '10-10', 8, '2x2'), SP('半导体', 'PbS', '100', 4, '2x2'), SP('半导体', 'CsPbI3', '001', 7, '2x2', 'PbI₂ 或 CsI 终止'), SP('半导体', 'CsPbBr3', '001', 7, '2x2'),
  // 硫化物 / 卤化物 / 其他
  SP('硫化物等', 'FeS2', '100', 9, '1x1', '黄铁矿最稳定面'), SP('硫化物等', 'FeS2', '210', 9, '1x1'), SP('硫化物等', 'CoS2', '100', 9, '1x1'), SP('硫化物等', 'NiS2', '100', 9, '1x1'), SP('硫化物等', 'NiS', '0001', 6, '2x2'),
  SP('硫化物等', 'MoS2-bulk', '10-10', 6, '4x1', 'Mo 边缘（需截成纳米带）'), SP('硫化物等', 'NaCl', '100', 4, '2x2'), SP('硫化物等', 'LiF', '100', 4, '2x2'), SP('硫化物等', 'CaF2', '111', 9, '2x2'),
  SP('硫化物等', 'TiN', '100', 4, '2x2'), SP('硫化物等', 'TiC', '100', 4, '2x2'), SP('硫化物等', 'NbC', '100', 4, '2x2'), SP('硫化物等', 'VN', '100', 4, '2x2'), SP('硫化物等', 'NiAs', '0001', 6, '2x2'),
  // 二维材料（直接用单层，晶面固定为 001）
  SP('二维材料', 'graphene', '001', 1, '4x4', '单层'), SP('二维材料', 'hBN', '001', 1, '4x4'), SP('二维材料', 'MoS2', '001', 3, '4x4', '2H 单层'), SP('二维材料', 'WS2', '001', 3, '4x4'), SP('二维材料', 'MoSe2', '001', 3, '4x4'),
  SP('二维材料', 'WSe2', '001', 3, '4x4'), SP('二维材料', 'MoS2-1T', '001', 3, '4x4', '1T 金属相'), SP('二维材料', 'TiS2', '001', 3, '4x4'), SP('二维材料', 'SnS2', '001', 3, '4x4'), SP('二维材料', 'PtSe2', '001', 3, '4x4'),
  SP('二维材料', 'NbSe2', '001', 3, '4x4'), SP('二维材料', 'VSe2', '001', 3, '4x4'), SP('二维材料', 'Ti3C2', '001', 5, '3x3', '裸 MXene'), SP('二维材料', 'Ti2C', '001', 3, '3x3', '裸 MXene'), SP('二维材料', 'Mo2C', '001', 3, '3x3'),
].filter(p => MATERIALS[p.material]);
// 二维单层材料不需要切面：直接扩胞 + 调真空
export const TWO_D = new Set(['graphene', 'mx2', 'mx2_1t', 'mxene2', 'mxene3']);
// align：'bottom'（默认，板层在晶胞底部、真空在上方，便于放吸附分子）或 'center'
// targetSize：面内目标尺寸 [Lx, Ly]（Å），自动选扩胞倍数使边长 ≥ 目标；targetC：晶胞 c 方向总长度（Å），自动换算真空层
export function buildSurface({ bulk = null, material = null, miller = [1, 1, 1], layers = 4, size = [1, 1], vacuum = 15, fixLayers = 0, align = 'bottom', targetSize = null, targetC = null, termination = 0, ...rest } = {}) {
  let b = bulk;
  let protoKind = null, proto = null;
  if (!b) {
    const m = material ? findMaterial(material) : null;
    proto = m ? m.proto : rest.prototype;
    protoKind = PRIM_OF[proto] || null;
    b = buildBulk({ material, ...rest, primitive: !!protoKind });
  }
  if (!b.lattice) throw new Error('需要周期性体相结构');
  const hkl = parseMiller(miller);
  if (hkl.length !== 3 || hkl.some(v => !Number.isInteger(v)) || hkl.every(v => v === 0)) throw new Error('Miller 指数格式应为 [h,k,l]，如 [1,1,1]');
  const hklCell = protoKind ? millerToPrimitive(hkl, protoKind) : hkl;
  let n = Math.max(1, Math.min(60, Math.round(layers)));
  // 先算一个重复单元含几层原子，再按需重复并裁到指定层数
  const one = orient(b, hklCell, 1);
  const perRepeat = Math.max(1, layerLevels(one.atoms).length);
  // 二维单层材料沿 c 切：只取一整片（层数按片计）
  const twoD = TWO_D.has(proto) && hkl[0] === 0 && hkl[1] === 0;
  if (twoD) n = perRepeat;
  // termination：从第几个原子层开始切（改变底层 / 顶层的终止原子）
  const shift = twoD ? 0 : Math.max(0, Math.round(+termination || 0)) % perRepeat;
  const reps = Math.ceil((n + shift) / perRepeat) + 1;
  const o = orient(b, hklCell, reps);
  const lv = layerLevels(o.atoms);
  const keep = lv.slice(shift, shift + n);
  const zmax = keep[keep.length - 1].top + 1e-3, zmin = keep[0].z - 1e-3;
  let s = makeStructure(o.atoms.filter(a => a.z >= zmin && a.z <= zmax), o.lat, '');
  const thick = keep[keep.length - 1].top - keep[0].z;
  if (targetC != null && +targetC > 0) vacuum = Math.max(8, +targetC - thick);
  s = setVacuum(s, +vacuum || 15, { align: align === 'center' ? 'center' : 'bottom' });
  let [nx, ny] = (Array.isArray(size) ? size : String(size).split(/[x×,\s]+/)).map(v => Math.max(1, Math.round(+v || 1)));
  if (targetSize) {
    const [Lx, Ly] = (Array.isArray(targetSize) ? targetSize : [targetSize, targetSize]).map(Number);
    if (Lx > 0) nx = Math.max(1, Math.min(30, Math.ceil(Lx / norm(s.lattice[0]) - 0.02)));
    if (Ly > 0) ny = Math.max(1, Math.min(30, Math.ceil(Ly / norm(s.lattice[1]) - 0.02)));
  }
  if (nx * ny > 1) s = supercell(s, nx, ny, 1);
  if (fixLayers > 0 && !twoD) s = fixBottom(s, { layers: Math.min(+fixLayers, n - 1) }).structure;   // 二维单层不固定原子
  const name = material || formula(b);
  s.title = `${name}(${hkl.join('')}) ${nx}×${ny} ${n} 层 真空 ${vacuum} Å`;
  const comp = (lev) => layerFormula(s.atoms.filter(a => a.z >= lev.zmin - 1e-3 && a.z <= lev.zmax + 1e-3));
  const lv2 = layerLevels(s.atoms);
  const bot = lv2[0], top = lv2[lv2.length - 1];
  s.meta = { miller: hkl, layers: n, size: [nx, ny], vacuum: +vacuum, layersPerRepeat: perRepeat, align: align === 'center' ? 'center' : 'bottom', thickness: +thick.toFixed(3),
    termination: shift, top: comp({ zmin: top.z, zmax: top.top }), bottom: comp({ zmin: bot.z, zmax: bot.top }), twoD };
  if (twoD) s.title = `${name} 单层 ${nx}×${ny} 真空 ${(+vacuum).toFixed(1)} Å`;
  return s;
}
function layerFormula(atoms) {
  const c = {}; for (const a of atoms) c[a.el] = (c[a.el] || 0) + 1;
  return Object.entries(c).sort((p, q) => p[0].localeCompare(q[0])).map(([e, k]) => e + (k > 1 ? k : '')).join('');
}
// 列出一个晶面的不同终止方式（顶层 / 底层组成），供界面选择
export function surfaceTerminations({ material = null, bulk = null, miller = [1, 1, 1], layers = 6, ...rest } = {}) {
  const base = buildSurface({ material, bulk, miller, layers, size: [1, 1], vacuum: 10, ...rest });
  const per = base.meta.layersPerRepeat;
  if (base.meta.twoD || per <= 1) return [{ termination: 0, top: base.meta.top, bottom: base.meta.bottom, formula: formula(base) }];
  const out = [];
  for (let t = 0; t < Math.min(per, 24); t++) {
    try {
      const sl = buildSurface({ material, bulk, miller, layers, size: [1, 1], vacuum: 10, termination: t, ...rest });
      const key = sl.meta.top + '|' + sl.meta.bottom;
      if (!out.some(o => o.key === key)) out.push({ key, termination: t, top: sl.meta.top, bottom: sl.meta.bottom, formula: formula(sl), symmetric: sl.meta.top === sl.meta.bottom });
    } catch { /* */ }
  }
  return out;
}

// ---------- 掺杂 / 元素替换 ----------
// 面内到晶胞中心的最短距离（考虑周期性镜像）
function inPlaneDist(L, p, q) {
  let best = Infinity;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const t = add(scale(L[0], i), scale(L[1], j)); best = Math.min(best, Math.hypot(p[0] + t[0] - q[0], p[1] + t[1] - q[1])); }
  return best;
}
// 吸附分子的原子（0 起序号）：建模时记录在 meta.adsorbate；从文件读入时取含 C / H 的分子片段（板层原子不含 C、H 的常见情形）
export function adsorbateAtoms(s) {
  const r = s.meta?.adsorbate;
  if (Array.isArray(r) && r[1] <= s.atoms.length) return Array.from({ length: r[1] - r[0] }, (_, k) => r[0] + k);
  const ch = s.atoms.map((a, i) => (a.el === 'C' || a.el === 'H' ? i : -1)).filter(i => i >= 0);
  if (!ch.length || ch.length === s.atoms.length) return [];
  const NM = new Set(['H', 'B', 'C', 'N', 'O', 'F', 'P', 'S', 'Cl', 'Br', 'I']);
  const seen = new Set(ch), stack = [...ch];
  while (stack.length) {     // 从 C / H 出发，沿非金属之间的共价键扩展（苯酚的 O、CO 的 O、羟基 O…）
    const i = stack.pop(), a = s.atoms[i];
    s.atoms.forEach((b, j) => {
      if (seen.has(j) || !NM.has(b.el)) return;
      if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1.15 * ((RC[a.el] || 1.4) + (RC[b.el] || 1.4))) { seen.add(j); stack.push(j); }
    });
  }
  return [...seen].sort((x, y) => x - y);
}
// 顶层（最外层）某元素的原子，按离晶胞中心的面内距离从近到远排列；exclude：不参与的原子（如吸附分子）
export function surfaceSites(slab, el, { exclude = [] } = {}) {
  const ex = new Set(exclude);
  const cand = slab.atoms.map((a, i) => ({ a, i })).filter(({ a, i }) => a.el === el && !ex.has(i));
  if (!cand.length) return [];
  // 顶层 = 最外层的同类原子层（金属看全部金属，非金属看全部非金属），这样已经掺杂过的位置仍算在顶层里
  const metal = isMetal(el);
  const zLayer = Math.max(...slab.atoms.filter((a, i) => !ex.has(i) && isMetal(a.el) === metal).map(a => a.z));
  let top = cand.filter(c => c.a.z > zLayer - 0.6);
  if (!top.length) { const zMax = Math.max(...cand.map(c => c.a.z)); top = cand.filter(c => c.a.z > zMax - 0.6); }
  const L = slab.lattice, mid = L ? scale(add(L[0], L[1]), 0.5) : [0, 0, 0];
  const d = (c) => (L ? inPlaneDist(L, [c.a.x, c.a.y], mid) : Math.hypot(c.a.x - mid[0], c.a.y - mid[1]));
  return top.sort((p, q) => d(p) - d(q) || p.i - q.i).map(c => c.i);
}
// 表面掺杂：把顶层 count 个宿主原子（host，不填时金属掺杂替换金属、非金属掺杂替换阴离子）换成 element；
// 第一个取离晶胞中心最近的（吸附分子放在中心不易与镜像相互作用），多个时依次取离已选位置最远的，使掺杂原子彼此分散
export function dopeSurface(slab, { element, host = null, count = 1, exclude = [] } = {}) {
  const el = normalizeSymbol(String(element || '').trim());
  if (!Z(el)) throw new Error(`未知的掺杂元素 ${element}`);
  const ex = new Set(exclude);
  const present = [...new Set(slab.atoms.filter((a, i) => !ex.has(i)).map(a => a.el))];
  let h = host ? normalizeSymbol(String(host).trim()) : null;
  if (!h) {
    // 同类替换：金属换金属，非金属换非金属；有多种时取顶部区域（最高 2.5 Å 内）最多的那种
    const zTop = Math.max(...slab.atoms.filter((a, i) => !ex.has(i)).map(a => a.z));
    const same = present.filter(e => e !== el && isMetal(e) === isMetal(el));
    const cnt = (e) => slab.atoms.filter((a, i) => !ex.has(i) && a.el === e && a.z > zTop - 2.5).length;
    h = same.sort((p, q) => cnt(q) - cnt(p) || p.localeCompare(q))[0] || present.find(e => e !== el) || null;
  }
  if (!h || !present.includes(h)) throw new Error(`表面里没有 ${h || '可替换的'} 原子（现有元素：${present.join(' ')}）`);
  if (h === el) throw new Error(`掺杂元素与被替换元素相同（${el}）`);
  const cand = surfaceSites(slab, h, { exclude: [...ex] });
  const n = Math.max(1, Math.min(Math.round(+count || 1), cand.length));
  const L = slab.lattice;
  const P = (i) => [slab.atoms[i].x, slab.atoms[i].y];
  const pick = [cand[0]];
  while (pick.length < n) {
    let best = null, bd = -1;
    for (const c of cand) { if (pick.includes(c)) continue; const d = Math.min(...pick.map(p => (L ? inPlaneDist(L, P(c), P(p)) : Math.hypot(P(c)[0] - P(p)[0], P(c)[1] - P(p)[1])))); if (d > bd + 1e-6) { bd = d; best = c; } }
    pick.push(best);
  }
  const out = cloneStructure(slab);
  for (const i of pick) out.atoms[i].el = el;
  out.meta = { ...(slab.meta || {}), dopants: [...(slab.meta?.dopants || []), ...pick] };
  const cut = Math.round(+count || 1) > cand.length ? `顶层只有 ${cand.length} 个 ${h}，只替换了 ${cand.length} 个` : null;
  return { structure: out, atoms: pick, host: h, element: el, candidates: cand.length, warning: cut };
}

// ---------- 吸附位点 ----------
// 表面最高一层原子 → top / bridge / hollow（fcc、hcp 区分需要次表层信息）
export function adsorptionSites(slab, { tol = 0.6 } = {}) {
  const zTop = Math.max(...slab.atoms.map(a => a.z));
  const top = slab.atoms.map((a, i) => ({ ...a, i })).filter(a => a.z > zTop - tol);
  const L = slab.lattice;
  const images = [];
  for (const a of top) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const t = add(scale(L[0], i), scale(L[1], j)); images.push({ i: a.i, el: a.el, p: [a.x + t[0], a.y + t[1], a.z] }); }
  const center = scale(add(L[0], L[1]), 0.5);
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
  const byDist = (p) => [...images].sort((x, y) => d2(x.p, p) - d2(y.p, p));
  const t0 = byDist(center)[0];
  const nn = byDist(t0.p).filter(x => d2(x.p, t0.p) > 0.1).slice(0, 6);
  const dmin = Math.sqrt(d2(nn[0].p, t0.p));
  const near = nn.filter(x => Math.sqrt(d2(x.p, t0.p)) < dmin * 1.15);
  const sites = { top: { pos: t0.p, atoms: [t0.i] } };
  if (near.length) { const b = near[0]; sites.bridge = { pos: scale(add(t0.p, b.p), 0.5), atoms: [t0.i, b.i] }; }
  // hollow：t0 与两个互为近邻的近邻组成三角形；正下方次表层有原子为 hcp 位，否则为 fcc 位
  const sub2 = slab.atoms.filter(a => a.z < zTop - tol && a.z > zTop - tol - 3);
  const underAtom = (c) => sub2.some(a => { for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) { const t = add(scale(L[0], x), scale(L[1], y)); if (d2([a.x + t[0], a.y + t[1]], c) < 0.25) return true; } return false; });
  for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
    if (Math.abs(Math.sqrt(d2(near[i].p, near[j].p)) - dmin) > dmin * 0.15) continue;
    const c = scale(add(add(t0.p, near[i].p), near[j].p), 1 / 3);
    const kind = underAtom(c) ? 'hcp' : 'fcc';
    const key = 'hollow_' + kind;
    if (!sites[key]) sites[key] = { pos: c, atoms: [t0.i, near[i].i, near[j].i], kind };
  }
  // 四重空位（如 fcc(100)）：t0 与两个正交近邻
  if (!sites.hollow_fcc && !sites.hollow_hcp && near.length >= 2) {
    const a = near[0], b = near.find(x => Math.abs(dot2(sub(x.p, t0.p), sub(a.p, t0.p))) < 0.2 * dmin * dmin);
    if (b) sites.hollow = { pos: [t0.p[0] + (a.p[0] - t0.p[0] + b.p[0] - t0.p[0]) / 2, t0.p[1] + (a.p[1] - t0.p[1] + b.p[1] - t0.p[1]) / 2, t0.p[2]], atoms: [t0.i, a.i, b.i], kind: '4-fold' };
  }
  if (!sites.hollow) sites.hollow = sites.hollow_fcc || sites.hollow_hcp;
  if (!sites.hollow) delete sites.hollow;
  return sites;
}
const dot2 = (u, v) => u[0] * v[0] + u[1] * v[1];
// anchor：锚点原子序号，或 'auto'（自动：双原子分子取第一个原子，如 CO 的 C；其余取配位能力最强的杂原子，如羰基/自由基 O、sp² N、水的 O）
// orient：'keep' 保持原有取向；'down'（默认配合 auto）让锚点的孤对电子方向朝下指向表面；'flat' 分子平面平行于表面；'upright' 分子长轴竖直
// atom：吸附在指定原子正上方（0 起的序号，例如掺杂原子）；site 写元素符号（如 'Cu'）时取顶层离晶胞中心最近的该元素原子
export function placeAtSite(slab, adsorbate, { site = 'top', height = 2.0, anchor = 0, orient = null, atom = null } = {}) {
  if (atom == null && /^[A-Z][a-z]?$/.test(String(site)) && slab.atoms.some(a => a.el === site)) atom = surfaceSites(slab, site)[0];
  const sites = adsorptionSites(slab);
  const onAtom = atom != null && slab.atoms[atom] ? slab.atoms[atom] : null;
  const key = onAtom ? 'top' : { fcc: 'hollow_fcc', hcp: 'hollow_hcp' }[site] || site;
  const st = onAtom ? { pos: [onAtom.x, onAtom.y, onAtom.z], atoms: [atom], kind: `${onAtom.el}${atom + 1} 正上方` } : sites[key] || sites.top;
  // 吸附在指定原子上时，高度从该原子算起（它可能比最高层略低，如被 O 包围的金属位）
  const zTop = onAtom ? onAtom.z : Math.max(...slab.atoms.map(a => a.z));
  const out = cloneStructure(slab);
  let mol = cloneStructure(adsorbate);
  let ai = typeof anchor === 'number' ? anchor : 0;
  let why = '';
  if (anchor === 'auto') {
    const r = autoAnchor(mol);
    ai = r.i; why = r.why;
    mol = orientMolecule(mol, ai, orient || 'down', r.dir);
  } else if (orient && orient !== 'keep') mol = orientMolecule(mol, ai, orient, null);
  const anc = mol.atoms[ai] || mol.atoms[0];
  // 'flat' 时锚点取最低原子，高度指分子最低点到表面
  const zRef = orient === 'flat' ? Math.min(...mol.atoms.map(a => a.z)) : anc.z;
  const n0 = out.atoms.length;
  for (const a of mol.atoms) out.atoms.push({ el: a.el, x: st.pos[0] + a.x - anc.x, y: st.pos[1] + a.y - anc.y, z: zTop + height + a.z - zRef, fix: [false, false, false] });
  out.meta = { ...(slab.meta || {}), adsorbate: [n0, out.atoms.length] };   // 吸附分子的原子范围（之后的编辑操作用）
  out.title = `${slab.title || formula(slab)} + ${formula(adsorbate)}@${onAtom ? onAtom.el : site}${st.kind && !onAtom ? '(' + st.kind + ')' : ''}`;
  // 吸附分子的面内尺寸接近晶胞时，会与周期性镜像重叠
  const xs = mol.atoms.map(a => a.x), ys = mol.atoms.map(a => a.y);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const cellMin = Math.min(norm(slab.lattice[0]), norm(slab.lattice[1]) * Math.sin(Math.acos(Math.min(1, Math.abs(dot(slab.lattice[0], slab.lattice[1])) / norm(slab.lattice[0]) / norm(slab.lattice[1])))));
  return { structure: out, site: onAtom ? 'top' : key in sites ? key : 'top', kind: st.kind || null, onAtom: onAtom ? atom : null, available: Object.keys(sites), anchor: ai, anchorEl: anc.el, anchorWhy: why, imageWarning: span + 4 > cellMin ? `吸附分子面内尺寸约 ${span.toFixed(1)} Å，与晶胞最短边 ${cellMin.toFixed(1)} Å 相比过大，可能与周期性镜像相互作用，建议增大面内扩胞` : null };
}
function bondNeighbors(s) {
  const nb = s.atoms.map(() => []);
  for (let i = 0; i < s.atoms.length; i++) for (let j = i + 1; j < s.atoms.length; j++) {
    const d = norm(sub([s.atoms[i].x, s.atoms[i].y, s.atoms[i].z], [s.atoms[j].x, s.atoms[j].y, s.atoms[j].z]));
    if (d > 0.1 && d < 1.15 * (rcovOf(s.atoms[i].el) + rcovOf(s.atoms[j].el))) { nb[i].push(j); nb[j].push(i); }
  }
  return nb;
}
const RC = { H: 0.31, C: 0.76, N: 0.71, O: 0.66, F: 0.57, S: 1.05, P: 1.07, Cl: 1.02, Br: 1.2, I: 1.39, B: 0.84, Si: 1.11 };
const rcovOf = (el) => RC[el] || 1.4;
export function autoAnchor(mol) {
  const n = mol.atoms.length;
  const P = (i) => [mol.atoms[i].x, mol.atoms[i].y, mol.atoms[i].z];
  const c = mol.atoms.reduce((p, a) => add(p, [a.x, a.y, a.z]), [0, 0, 0]).map(v => v / Math.max(1, n));
  if (n <= 2) { const d = n === 2 ? sub(P(0), P(1)) : [0, 0, 1]; return { i: 0, why: n === 2 ? '双原子分子第一个原子' : '单原子', dir: norm(d) > 1e-6 ? scale(d, 1 / norm(d)) : [0, 0, 1] }; }
  const nb = bondNeighbors(mol);
  const rank = (i) => {
    const el = mol.atoms[i].el, k = nb[i].length, hN = nb[i].filter(j => mol.atoms[j].el === 'H').length;
    if (el === 'O' && k === 1 && hN === 0) return [10, '端基 / 自由基 O'];
    if (el === 'O' && k === 0) return [9, 'O'];
    if (el === 'N' && k === 2 && hN === 0) return [9, 'sp² N'];
    if (el === 'N' && k === 1) return [8, '腈 N'];
    if (el === 'O' && k === 2 && hN === 2) return [8, '水 O'];
    if (el === 'O' && k === 2 && hN === 1) return [7, '羟基 O'];
    if (el === 'S' && k <= 2) return [6, 'S'];
    if (el === 'N' && k === 3 && hN >= 1) return [5, '胺 N'];
    if (el === 'O' && k === 2) return [4, '醚 O'];
    if (el === 'C' && k <= 2 && hN === 0) return [3, '端基 C'];
    return [0, ''];
  };
  let best = 0, bs = -1, bw = '';
  for (let i = 0; i < n; i++) { const [sc, w] = rank(i); if (sc > bs) { bs = sc; best = i; bw = w; } }
  if (bs <= 0) { // 没有杂原子：取离质心最远的原子
    let far = 0, fd = -1; for (let i = 0; i < n; i++) { const d = norm(sub(P(i), c)); if (d > fd) { fd = d; far = i; } }
    best = far; bw = '最外侧原子';
  }
  let dir;
  const k = nb[best];
  if (k.length) { const m = k.reduce((p, j) => add(p, P(j)), [0, 0, 0]).map(v => v / k.length); dir = sub(P(best), m); }
  if (!dir || norm(dir) < 0.2) dir = sub(P(best), c);
  if (norm(dir) < 1e-6) dir = [0, 0, 1];
  return { i: best, why: bw, dir: scale(dir, 1 / norm(dir)) };
}
function rotMat(u, v) {
  const cth = dot(u, v);
  if (cth > 1 - 1e-9) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let ax = cross(u, v), ang = Math.acos(Math.max(-1, Math.min(1, cth)));
  if (norm(ax) < 1e-8) { ax = cross(u, [1, 0, 0]); if (norm(ax) < 1e-3) ax = cross(u, [0, 1, 0]); ang = Math.PI; }
  ax = scale(ax, 1 / norm(ax));
  const [x, y, z] = ax, C = Math.cos(ang), S = Math.sin(ang), t = 1 - C;
  return [[C + x * x * t, x * y * t - z * S, x * z * t + y * S], [y * x * t + z * S, C + y * y * t, y * z * t - x * S], [z * x * t - y * S, z * y * t + x * S, C + z * z * t]];
}
function applyRot(mol, R, o) {
  const m = cloneStructure(mol);
  m.atoms.forEach(a => { const p = sub([a.x, a.y, a.z], o); const q = [0, 1, 2].map(r => R[r][0] * p[0] + R[r][1] * p[1] + R[r][2] * p[2]); a.x = q[0] + o[0]; a.y = q[1] + o[1]; a.z = q[2] + o[2]; });
  return m;
}
function principalAxes(mol) {
  const n = mol.atoms.length, c = mol.atoms.reduce((p, a) => add(p, [a.x, a.y, a.z]), [0, 0, 0]).map(v => v / n);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const a of mol.atoms) { const d = sub([a.x, a.y, a.z], c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j]; }
  // 幂迭代求最大、最小特征向量
  const pw = (M) => { let v = [0.6, 0.5, 0.62]; for (let k = 0; k < 80; k++) { const w = [0, 1, 2].map(i => M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]); const L = norm(w); if (L < 1e-12) break; v = scale(w, 1 / L); } return v; };
  const vmax = pw(C);
  const tr = C[0][0] + C[1][1] + C[2][2];
  const Cs = C.map((r, i) => r.map((x, j) => (i === j ? tr - x : -x)));   // 最小特征值方向 = (tr·I − C) 的最大特征向量
  const vmin = pw(Cs);
  return { c, vmax, vmin };
}
export function orientMolecule(mol, ai, mode = 'down', dir = null) {
  const o = [mol.atoms[ai].x, mol.atoms[ai].y, mol.atoms[ai].z];
  if (mode === 'down') { const d = dir || autoAnchor(mol).dir; return applyRot(mol, rotMat(d, [0, 0, -1]), o); }
  if (mol.atoms.length < 3) return mol;
  const { vmax, vmin } = principalAxes(mol);
  if (mode === 'flat') return applyRot(mol, rotMat(scale(vmin, 1 / norm(vmin)), [0, 0, 1]), o);
  if (mode === 'upright') { let m = applyRot(mol, rotMat(scale(vmax, 1 / norm(vmax)), [0, 0, 1]), o); if (m.atoms[ai].z > Math.min(...m.atoms.map(a => a.z)) + 0.3) m = applyRot(m, rotMat([0, 0, 1], [0, 0, -1]), o); return m; }
  return mol;
}
void latticeFromParams;
