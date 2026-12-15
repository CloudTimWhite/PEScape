// 建模模块测试：SMILES→3D、名称库、晶体原型、表面、吸附位点、结构编辑、MOL/PDB 解析
import test from 'node:test';
import assert from 'node:assert/strict';
import OCLmod from 'openchemlib';
import { moleculeFromSmiles, lookupName, COMMON, applyEdits } from '../src/core/molecule.js';
import { buildBulk, buildSurface, adsorptionSites, placeAtSite, MATERIALS, findMaterial, parseMiller } from '../src/core/crystal.js';
import { closeContacts, distance, formula, latticeParams, parseMOL, parsePDB, parseXYZ, detectSlab, bonds } from '../src/core/structure.js';

const OCL = OCLmod.default || OCLmod;
OCL.Resources.registerFromNodejs();

const angle = (s, i, j, k) => {
  const a = s.atoms[i], b = s.atoms[j], c = s.atoms[k];
  const u = [a.x - b.x, a.y - b.y, a.z - b.z], v = [c.x - b.x, c.y - b.y, c.z - b.z];
  return Math.acos((u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / Math.hypot(...u) / Math.hypot(...v)) * 180 / Math.PI;
};

test('SMILES → 3D：键长键角合理，带电与自由基', () => {
  const w = moleculeFromSmiles(OCL, 'O');
  assert.equal(w.structure.atoms.length, 3);
  const O = w.structure.atoms.findIndex(a => a.el === 'O');
  const H = w.structure.atoms.map((a, i) => (a.el === 'H' ? i : -1)).filter(i => i >= 0);
  assert.ok(Math.abs(distance(w.structure, O, H[0]) - 0.96) < 0.05);
  assert.ok(Math.abs(angle(w.structure, H[0], O, H[1]) - 104.5) < 5);
  const bz = moleculeFromSmiles(OCL, 'c1ccccc1');
  assert.equal(formula(bz.structure), 'C6H6');
  const cc = bz.structure.atoms.map((a, i) => i).filter(i => bz.structure.atoms[i].el === 'C');
  const d = bonds(bz.structure).filter(([i, j]) => cc.includes(i) && cc.includes(j)).map(([i, j]) => distance(bz.structure, i, j));
  assert.equal(d.length, 6);
  for (const x of d) assert.ok(Math.abs(x - 1.39) < 0.03, 'C–C ' + x);
  const nh4 = moleculeFromSmiles(OCL, '[NH4+]');
  assert.equal(nh4.charge, 1); assert.equal(nh4.multiplicity, 1);
  const ch3 = moleculeFromSmiles(OCL, '[CH3]');
  assert.equal(ch3.multiplicity, 2);
  assert.equal(moleculeFromSmiles(OCL, 'O=O').multiplicity, 3);
  // 一批常用分子都能生成且没有过近原子
  for (const name of ['乙醇', '咖啡因', '阿司匹林', '葡萄糖', '吡啶', '甘氨酸', '二氧化碳', '一氧化碳', '尿素']) {
    const r = moleculeFromSmiles(OCL, lookupName(name));
    assert.equal(closeContacts(r.structure).length, 0, name);
  }
  assert.throws(() => moleculeFromSmiles(OCL, 'C1CC('), /SMILES/);
});

test('名称库：中英文都能查到', () => {
  assert.equal(lookupName('苯'), 'c1ccccc1');
  assert.equal(lookupName('Benzene'), 'c1ccccc1');
  assert.equal(lookupName('不存在的分子'), null);
  assert.ok(Object.keys(COMMON).length > 100);
});

test('晶体原型：材料库全部可建、无过近原子、原胞正确', () => {
  for (const k of Object.keys(MATERIALS)) {
    const b = buildBulk({ material: k });
    assert.equal(closeContacts(b).length, 0, k);
  }
  assert.equal(buildBulk({ material: 'NaCl' }).atoms.length, 8);
  assert.equal(buildBulk({ material: 'Cu', primitive: true }).atoms.length, 1);
  assert.equal(buildBulk({ material: 'Si', primitive: true }).atoms.length, 2);
  assert.equal(buildBulk({ prototype: 'perovskite', elements: ['Ba', 'Zr', 'O'], a: 4.19 }).atoms.length, 5);
  assert.equal(findMaterial('二氧化钛').key, 'TiO2');
  assert.throws(() => buildBulk({ material: 'Unobtainium' }), /材料库/);
  assert.deepEqual(parseMiller('(111)'), [1, 1, 1]);
  assert.deepEqual(parseMiller('1,-1,0'), [1, -1, 0]);
});

test('表面：fcc(111)/(100)/(110)、hcp(0001)、氧化物，层数与层间距正确', () => {
  const pt = buildSurface({ material: 'Pt', miller: [1, 1, 1], layers: 4, size: [3, 3], vacuum: 15, fixLayers: 2 });
  assert.equal(pt.atoms.length, 36);
  const p = latticeParams(pt.lattice);
  assert.ok(Math.abs(p.a - 3 * 3.924 / Math.SQRT2) < 1e-3);
  const zs = [...new Set(pt.atoms.map(a => +a.z.toFixed(2)))].sort((a, b) => a - b);
  assert.equal(zs.length, 4);
  assert.ok(Math.abs(zs[1] - zs[0] - 3.924 / Math.sqrt(3)) < 0.02);
  assert.equal(pt.atoms.filter(a => a.fix?.[0]).length, 18);
  assert.ok(detectSlab(pt).isSlab);
  const cu100 = buildSurface({ material: 'Cu', miller: '100', layers: 4, size: [2, 2] });
  assert.equal(cu100.atoms.length, 16);
  assert.ok(Math.abs(latticeParams(cu100.lattice).gamma - 90) < 1e-6);
  const cu110 = buildSurface({ material: 'Cu', miller: [1, 1, 0], layers: 4 });
  assert.ok(Math.abs(latticeParams(cu110.lattice).gamma - 90) < 1e-6);
  const ru = buildSurface({ material: 'Ru', miller: [0, 0, 1], layers: 4, size: [2, 2] });
  assert.equal(ru.atoms.length, 16);
  let n = 0;
  for (const m of Object.keys(MATERIALS)) for (const hkl of [[1, 0, 0], [1, 1, 0], [1, 1, 1]]) {
    const s = buildSurface({ material: m, miller: hkl, layers: 5, size: [2, 2] });
    assert.equal(closeContacts(s).length, 0, `${m}(${hkl.join('')})`); n++;
  }
  assert.ok(n > 200);
});

test('吸附位点：fcc/hcp 空位区分，放置后无过近原子', () => {
  const pt = buildSurface({ material: 'Pt', miller: [1, 1, 1], layers: 4, size: [3, 3] });
  const st = adsorptionSites(pt);
  assert.ok(st.top && st.bridge && st.hollow_fcc && st.hollow_hcp);
  const co = parseXYZ('2\nCO\nC 0 0 0\nO 0 0 1.128\n');
  for (const site of ['top', 'bridge', 'fcc', 'hcp']) {
    const r = placeAtSite(pt, co, { site, height: 1.9 });
    assert.equal(r.structure.atoms.length, 38);
    assert.equal(closeContacts(r.structure).length, 0, site);
  }
  const cu = buildSurface({ material: 'Cu', miller: [1, 0, 0], layers: 4, size: [2, 2] });
  assert.equal(adsorptionSites(cu).hollow.kind, '4-fold');
});

test('结构编辑：删除、替换、添加、平移、旋转、改键长、固定', () => {
  const w = moleculeFromSmiles(OCL, 'CCO').structure;
  const r = applyEdits(w, [{ op: 'replace', atoms: [1], element: 'Si' }, { op: 'delete', atoms: ['H'] }, { op: 'set_charge', value: 0 }]);
  assert.equal(r.structure.atoms.filter(a => a.el === 'Si').length, 1);
  assert.equal(r.structure.atoms.length, 3);
  assert.ok(!r.structure.atoms.some(a => a.el === 'H'));
  const h2o = moleculeFromSmiles(OCL, 'O').structure;
  const O = h2o.atoms.findIndex(a => a.el === 'O') + 1, H = h2o.atoms.findIndex(a => a.el === 'H') + 1;
  const e = applyEdits(h2o, [{ op: 'set_distance', atom1: O, atom2: H, distance: 1.2 }]);
  assert.ok(Math.abs(distance(e.structure, O - 1, H - 1) - 1.2) < 1e-6);
  const rot = applyEdits(h2o, [{ op: 'rotate', atoms: 'all', axis: [0, 0, 1], angle: 90 }]);
  assert.ok(Math.abs(distance(rot.structure, O - 1, H - 1) - distance(h2o, O - 1, H - 1)) < 1e-9);
  assert.throws(() => applyEdits(h2o, [{ op: 'delete', atoms: [99] }]), /超出范围/);
  assert.throws(() => applyEdits(h2o, [{ op: 'explode' }]), /未知编辑操作/);
  const slab = buildSurface({ material: 'Cu', miller: [1, 1, 1], layers: 3, size: [2, 2] });
  const f = applyEdits(slab, [{ op: 'fix_bottom', layers: 1 }, { op: 'add', element: 'O', near: slab.atoms.length, distance: 1.8 }]);
  assert.equal(f.structure.atoms.filter(a => a.fix?.[0]).length, 4);
  assert.equal(f.structure.atoms.length, 13);
});

test('MOL/SDF 与 PDB 解析', () => {
  const sdf = `benzene\n  test\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 O   0  0  0  0  0  0\n    0.9600    0.0000    0.0000 H   0  0\n   -0.2400    0.9300    0.0000 H   0  0\n  1  2  1  0\n  1  3  1  0\nM  CHG  1   1  -1\nM  END\n$$$$\n`;
  const m = parseMOL(sdf);
  assert.equal(m.atoms.length, 3); assert.equal(m.charge, -1);
  const pdb = 'CRYST1   10.000   10.000   10.000  90.00  90.00  90.00 P 1\nATOM      1  O   HOH A   1       0.000   0.000   0.000  1.00  0.00           O\nATOM      2  H1  HOH A   1       0.960   0.000   0.000  1.00  0.00           H\n';
  const p = parsePDB(pdb);
  assert.equal(p.atoms.length, 2); assert.ok(p.lattice);
});
