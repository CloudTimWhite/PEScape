// 1.0.3：晶体库扩充（尖晶石 / 刚玉 / 锐钛矿 / 赤铜矿）、板层在底部、按 Å 尺寸扩胞、吸附取向、多组分体系、离子识别、fchk / cube、结果页头部
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import OCLmod from 'openchemlib';
import { buildBulk, buildSurface, placeAtSite, findMaterial, MATERIALS, autoAnchor } from '../src/core/crystal.js';
import { moleculeFromSmiles, lookupName } from '../src/core/molecule.js';
import { assembleComplex, parseIon, ionUnpaired, reactiveSites } from '../src/core/complex.js';
import { parseStructureIntent } from '../src/core/intent.js';
import { closeContacts, distance, parseFCHK, parseCubeAtoms, parseXYZ, writeXYZ, elementCounts, setVacuum, makeStructure } from '../src/core/structure.js';
import { analyzeFile } from '../src/core/analyze.js';
const OCL = OCLmod.default || OCLmod; OCL.Resources.registerFromNodejs();

// 每种元素的最近邻配位数（按 2.6 Å 截断）
function coordination(s, el, other, cut = 2.6) {
  const L = s.lattice; const out = new Set();
  s.atoms.forEach((a, i) => {
    if (a.el !== el) return;
    let n = 0;
    s.atoms.forEach((b, j) => { if (b.el !== other) return; for (let p = -1; p <= 1; p++) for (let q = -1; q <= 1; q++) for (let r = -1; r <= 1; r++) {
      const t = [0, 1, 2].map(k => p * L[0][k] + q * L[1][k] + r * L[2][k]);
      const d = Math.hypot(b.x + t[0] - a.x, b.y + t[1] - a.y, b.z + t[2] - a.z); if (d > 0.1 && d < cut) n++; } });
    out.add(n);
  });
  return [...out].sort();
}

test('材料库：Co3O4 尖晶石（56 原子，四面体 / 八面体配位）', () => {
  const s = buildBulk({ material: 'Co3O4' });
  assert.equal(s.atoms.length, 56);
  assert.deepEqual(elementCounts(s).cnt, { Co: 24, O: 32 });
  assert.equal(closeContacts(s).length, 0);
  // O 周围 4 个 Co；Co 有 4 配位（四面体）和 6 配位（八面体）两种
  assert.deepEqual(coordination(s, 'O', 'Co', 2.2), [4]);
  assert.deepEqual(coordination(s, 'Co', 'O', 2.2), [4, 6]);
  assert.equal(buildBulk({ material: 'Co3O4', primitive: true }).atoms.length, 14);
  assert.ok(findMaterial('四氧化三钴') == null || findMaterial('Co3O4'));
});
test('材料库：刚玉、锐钛矿、赤铜矿与中文别名', () => {
  const al = buildBulk({ material: 'Al2O3' });
  assert.equal(al.atoms.length, 30); assert.deepEqual(coordination(al, 'Al', 'O', 2.1), [6]);
  const an = buildBulk({ material: 'TiO2-anatase' });
  assert.equal(an.atoms.length, 12); assert.deepEqual(coordination(an, 'Ti', 'O', 2.1), [6]);
  const cu = buildBulk({ material: 'Cu2O' });
  assert.deepEqual(coordination(cu, 'Cu', 'O', 2.0), [2]);
  assert.ok(Object.keys(MATERIALS).length >= 180, '材料库应扩充到 180 种以上，当前 ' + Object.keys(MATERIALS).length);
  assert.equal(parseStructureIntent('四氧化三钴 (110) 表面').args.material, 'Co3O4');
  assert.equal(parseStructureIntent('锐钛矿 101 面吸附水').args.material, 'TiO2-anatase');
  assert.equal(parseStructureIntent('赤铁矿 001 表面').args.material, 'Fe2O3');
});

test('表面：板层放在晶胞底部，真空在上方；按 Å 尺寸自动扩胞', () => {
  const s = buildSurface({ material: 'Pt', miller: '111', layers: 4, size: [3, 3], vacuum: 15 });
  const zs = s.atoms.map(a => a.z);
  assert.ok(Math.min(...zs) < 1.0, '底层应靠近 z=0，实际 ' + Math.min(...zs));
  assert.ok(s.lattice[2][2] - Math.max(...zs) > 14.5, '上方真空应约为 15 Å');
  const c = buildSurface({ material: 'Pt', miller: '111', align: 'center', vacuum: 15 });
  assert.ok(Math.min(...c.atoms.map(a => a.z)) > 7, '居中时上下各一半真空');
  const t = buildSurface({ material: 'TiO2-anatase', miller: '001', layers: 4, targetSize: [20, 20], targetC: 20 });
  assert.ok(Math.hypot(...t.lattice[0]) >= 19.9 && Math.hypot(...t.lattice[1]) >= 19.9);
  assert.ok(Math.abs(t.lattice[2][2] - 20) < 0.2, 'c 方向总长应为 20 Å，实际 ' + t.lattice[2][2]);
  assert.deepEqual(setVacuum(makeStructure([{ el: 'C', x: 0, y: 0, z: 3 }], [[3, 0, 0], [0, 3, 0], [0, 0, 3]]), 10, { align: 'bottom' }).atoms[0].z, 0.5);
});

test('描述解析：“苯酚自由基吸附在 TiO2 晶胞 001 晶面，20*20*20 埃米”', () => {
  const r = parseStructureIntent('苯酚自由基吸附在TiO2晶胞001晶面，TiO2为20*20*20埃米');
  assert.equal(r.kind, 'surface');
  assert.equal(r.args.material, 'TiO2'); assert.equal(r.args.miller, '001'); assert.equal(r.args.ads, '苯酚自由基');
  assert.deepEqual(r.args.targetSize, [20, 20]); assert.equal(r.args.targetC, 20);
  assert.equal(r.args.size, undefined, '20*20 不能当成扩胞倍数');
  assert.ok(r.notes.some(n => /锐钛矿/.test(n)));
  assert.equal(parseStructureIntent('Pt(111) 3x3 四层表面').args.size, '3x3');
  assert.equal(parseStructureIntent('CO 吸附在 Cu(100) 2x2 表面').args.ads, 'CO');
});

test('吸附取向：苯氧自由基 O 朝下、水 O 朝下、CO 的 C 朝下', () => {
  const slab = buildSurface({ material: 'Pt', miller: '111', size: [4, 4], layers: 3 });
  const top = Math.max(...slab.atoms.map(a => a.z));
  for (const [name, el] of [['苯酚自由基', 'O'], ['水', 'O'], ['CO', 'C']]) {
    const mol = moleculeFromSmiles(OCL, lookupName(name)).structure;
    const r = placeAtSite(slab, mol, { site: 'top', height: 2.0, anchor: 'auto' });
    const ads = r.structure.atoms.slice(slab.atoms.length);
    const low = ads.reduce((p, a) => (a.z < p.z ? a : p));
    assert.equal(low.el, el, `${name} 最低的原子应为 ${el}`);
    assert.ok(Math.abs(low.z - top - 2.0) < 0.05);
  }
  assert.equal(moleculeFromSmiles(OCL, lookupName('苯酚自由基')).multiplicity, 2);
  const flat = placeAtSite(slab, moleculeFromSmiles(OCL, lookupName('苯')).structure, { anchor: 'auto', orient: 'flat', height: 2.5 }).structure.atoms.slice(slab.atoms.length).filter(a => a.el === 'C');
  assert.ok(Math.max(...flat.map(a => a.z)) - Math.min(...flat.map(a => a.z)) < 0.2, '平躺时苯环碳原子在同一高度');
  assert.equal(autoAnchor(moleculeFromSmiles(OCL, '[C-]#[O+]').structure).i, 0);
});

test('离子识别与未成对电子', () => {
  assert.deepEqual(parseIon('Ce4+'), { el: 'Ce', charge: 4 });
  assert.deepEqual(parseIon('高价金属Ce4+'), { el: 'Ce', charge: 4 });
  assert.deepEqual(parseIon('Fe(III)'), { el: 'Fe', charge: 3 });
  assert.deepEqual(parseIon('Cu²⁺'), { el: 'Cu', charge: 2 });
  assert.deepEqual(parseIon('Cl-'), { el: 'Cl', charge: -1 });
  assert.deepEqual(parseIon('四价铈离子'), { el: 'Ce', charge: 4 });
  assert.equal(parseIon('咖啡因'), null);
  assert.equal(ionUnpaired('Ce', 4), 0); assert.equal(ionUnpaired('Ce', 3), 1);
  assert.equal(ionUnpaired('Fe', 3), 5); assert.equal(ionUnpaired('Cu', 2), 1); assert.equal(ionUnpaired('Zn', 2), 0);
});

test('多组分：“咖啡因与 Ce4+ 的反应过渡态”同时包含两者，离子靠在羰基 O 上', () => {
  const r0 = parseStructureIntent('我想做咖啡因与高价金属Ce4+之间的反应的过渡态搜索');
  assert.equal(r0.kind, 'complex'); assert.equal(r0.args.ts, true);
  assert.deepEqual(r0.args.components.map(c => c.name || c.ion.el), ['咖啡因', 'Ce']);
  const caf = moleculeFromSmiles(OCL, lookupName('咖啡因')).structure;
  const sites = reactiveSites(caf);
  assert.equal(sites[0].el, 'O');
  const r = assembleComplex([{ structure: caf, label: '咖啡因', multiplicity: 1 }, { ion: { el: 'Ce', charge: 4 }, label: 'Ce4+', structure: makeStructure([{ el: 'Ce', x: 0, y: 0, z: 0 }]) }], { mode: 'reaction', ts: true });
  assert.equal(r.structure.atoms.length, caf.atoms.length + 1);
  assert.equal(r.charge, 4); assert.equal(r.multiplicity, 1);
  const ce = r.structure.atoms.findIndex(a => a.el === 'Ce');
  const dO = Math.min(...r.structure.atoms.map((a, i) => (a.el === 'O' ? distance(r.structure, i, ce) : 99)));
  assert.ok(dO > 2.0 && dO < 2.7, 'Ce–O 距离 ' + dO);
  assert.equal(closeContacts(r.structure).length, 0);
  assert.ok(r.notes.some(n => /TS|过渡态/.test(n)));
  // 写出 / 读回 xyz 保留电荷与多重度
  const back = parseXYZ(writeXYZ(r.structure, 'caffeine + Ce4+'));
  assert.equal(back.charge, 4); assert.equal(back.multiplicity, 1);
});
test('多组分：Fe3+ 六水合（八面体、高自旋 6 重态）与 Ce4+ 八水合', () => {
  const p = parseStructureIntent('Fe3+ 与 6 个水');
  assert.equal(p.args.mode, 'solvate'); assert.equal(p.args.components[1].count, 6);
  const w = moleculeFromSmiles(OCL, 'O').structure;
  const r = assembleComplex([{ ion: { el: 'Fe', charge: 3 }, label: 'Fe3+', structure: makeStructure([{ el: 'Fe', x: 0, y: 0, z: 0 }]) }, { structure: w, label: '水', count: 6 }]);
  assert.equal(r.structure.atoms.length, 19); assert.equal(r.charge, 3); assert.equal(r.multiplicity, 6);
  assert.equal(closeContacts(r.structure).length, 0);
  const ds = r.structure.atoms.map((a, i) => (a.el === 'O' ? distance(r.structure, 0, i) : null)).filter(Boolean);
  assert.equal(ds.length, 6); assert.ok(ds.every(d => d > 1.9 && d < 2.2));
  const ce = assembleComplex([{ ion: { el: 'Ce', charge: 4 }, label: 'Ce4+', structure: makeStructure([{ el: 'Ce', x: 0, y: 0, z: 0 }]) }, { structure: w, label: '水', count: 8 }]);
  assert.equal(closeContacts(ce.structure).length, 0); assert.equal(ce.charge, 4);
});

test('fchk / cube 读取结构', () => {
  const fchk = `water
SP        RB3LYP                                                      def2SVP
Charge                                     I                0
Multiplicity                               I                1
Atomic numbers                             I   N=           3
           8           1           1
Current cartesian coordinates              R   N=           9
  0.00000000E+00  0.00000000E+00  2.21000000E-01 -0.00000000E+00  1.43000000E+00
 -8.84000000E-01  0.00000000E+00 -1.43000000E+00 -8.84000000E-01
Number of symbols in /Mol/                 I                0
`;
  const s = parseFCHK(fchk);
  assert.deepEqual(s.atoms.map(a => a.el), ['O', 'H', 'H']);
  assert.ok(Math.abs(distance(s, 0, 1) - 0.956) < 0.01);
  const cube = `Multiwfn cube\n Electron density\n    3   -2.0  -2.0  -2.0\n    2    2.0   0.0   0.0\n    2    0.0   2.0   0.0\n    2    0.0   0.0   2.0\n    8    8.0   0.0   0.0   0.0\n    1    1.0   0.0   1.43  -0.88\n    1    1.0   0.0  -1.43  -0.88\n 0.1 0.2\n 0.3 0.4\n 0.1 0.2\n 0.3 0.4\n`;
  const c = parseCubeAtoms(cube);
  assert.equal(c.structure.atoms.length, 3); assert.deepEqual(c.grid, [2, 2, 2]);
});

test('结果页头部：状态与关键指标', () => {
  const a = analyzeFile('opt_freq.log', fs.readFileSync(new URL('./fixtures/opt_freq.log', import.meta.url), 'utf8'));
  assert.equal(a.label, 'Gaussian 输出'); assert.equal(a.software, 'gaussian');
  assert.equal(a.status.tone, 'ok');
  assert.ok(a.metrics.some(m => m.label === '最终 SCF 能量'));
  assert.ok(a.metrics.some(m => m.label === '虚频' && m.value === '0'));
  const bad = analyzeFile('scf_fail.log', fs.readFileSync(new URL('./fixtures/scf_fail.log', import.meta.url), 'utf8'));
  assert.equal(bad.status.tone, 'error');
  const v = analyzeFile('OUTCAR', fs.readFileSync(new URL('./fixtures/OUTCAR', import.meta.url), 'utf8'));
  assert.equal(v.software, 'vasp'); assert.ok(v.metrics.length >= 1);
});
