// 1.0.4：金属离子配位层 + 显式水（第一 / 第二层）、刚体整理、溶剂描述解析、羧酸去质子、计算文件名自定义
import test from 'node:test';
import assert from 'node:assert/strict';
import OCLmod from 'openchemlib';
import { moleculeFromSmiles, lookupName, applyEdits } from '../src/core/molecule.js';
import { assembleComplex, donorSets, deprotonateAcids, cleanClusters, coordinationNumber } from '../src/core/complex.js';
import { parseStructureIntent } from '../src/core/intent.js';
import { closeContacts, distance, makeStructure, parseXYZ } from '../src/core/structure.js';
const OCL = OCLmod.default || OCLmod; OCL.Resources.registerFromNodejs();
const mol = (n) => moleculeFromSmiles(OCL, lookupName(n) || n).structure;
const ion = (el, q) => ({ ion: { el, charge: q }, label: `${el}${q}+`, structure: makeStructure([{ el, x: 0, y: 0, z: 0 }]) });
const metalO = (s, el, cut = 2.8) => { const m = s.atoms.findIndex(a => a.el === el); return s.atoms.map((a, i) => (a.el === 'O' ? distance(s, m, i) : 99)).filter(d => d < cut); };

test('描述解析：“乙醛酸与Ce(IV)反应的结构，周围要有好多的水”', () => {
  const r = parseStructureIntent('乙醛酸与Ce(IV)反应的结构，周围要有好多的水');
  assert.equal(r.kind, 'complex');
  assert.deepEqual(r.args.components, [{ name: '乙醛酸', count: 1 }, { ion: { el: 'Ce', charge: 4 }, count: 1 }, { name: '水', count: 12, solvent: true }]);
  assert.equal(parseStructureIntent('乙醛酸与Ce(IV)反应，在水溶液中').args.components[2].count, 8);
  assert.equal(parseStructureIntent('咖啡因与Ce4+，加 10 个水').args.components.length, 3);
  assert.equal(lookupName('乙醛酸'), 'O=CC(=O)O');
});

test('Ce(IV) + 乙醛酸 + 12 个水：两齿螯合、8 配位、第二层水、没有重叠', () => {
  const r = assembleComplex([{ structure: mol('乙醛酸'), label: '乙醛酸' }, ion('Ce', 4), { structure: mol('O'), label: '水', count: 12 }], { mode: 'reaction' });
  assert.equal(r.structure.atoms.length, 1 + 7 + 36);
  assert.equal(r.charge, 4); assert.equal(r.multiplicity, 1);
  assert.equal(closeContacts(r.structure).length, 0);
  const first = metalO(r.structure, 'Ce', 2.75);
  assert.equal(first.length, 8, 'Ce 第一配位层应有 8 个 O：' + first.map(d => d.toFixed(2)));
  assert.ok(first.every(d => d > 2.2 && d < 2.7));
  assert.ok(r.placed.some(p => /两齿螯合/.test(p)) && r.placed.some(p => /第二层/.test(p)));
  // 第二层水与别的分子形成氢键：每个第二层水的 O 到某个 H 在 1.6–2.3 Å
  const s = r.structure, frag = s.fragments;
  const second = [...new Set(frag)].filter(k => k > 0 && !s.atoms.some((a, i) => frag[i] === k && a.el === 'O' && distance(s, 0, i) < 2.75));
  const hb = second.filter(k => s.atoms.some((a, i) => frag[i] === k && a.el === 'O' && s.atoms.some((b, j) => frag[j] !== k && b.el === 'H' && distance(s, i, j) > 1.5 && distance(s, i, j) < 2.4)));
  assert.ok(hb.length >= second.length - 2, `第二层 ${second.length} 个水中有 ${hb.length} 个形成氢键`);
});

test('去质子：乙醛酸 → 乙醛酸根，电荷 +3', () => {
  const d = deprotonateAcids(mol('乙醛酸'));
  assert.equal(d.removed, 1); assert.equal(d.structure.atoms.length, 6);
  const r = assembleComplex([{ structure: mol('乙醛酸'), label: '乙醛酸' }, ion('Ce', 4), { structure: mol('O'), label: '水', count: 6 }], { deprotonate: true });
  assert.equal(r.charge, 3);
  assert.ok(r.notes.some(n => /去质子/.test(n)));
});

test('配位数、两齿位点', () => {
  assert.equal(coordinationNumber('Ce', 4), 8); assert.equal(coordinationNumber('Fe', 3), 6); assert.equal(coordinationNumber('Pd', 2), 4);
  const ox = donorSets(mol('草酸'));
  assert.equal(ox[0].atoms.length, 2);
  const en = donorSets(mol('乙二胺'));
  assert.equal(en[0].atoms.length, 2);
  const r = assembleComplex([ion('Cu', 2), { structure: mol('乙二胺'), label: '乙二胺', count: 2 }, { structure: mol('O'), label: '水', count: 2 }]);
  assert.equal(closeContacts(r.structure).length, 0);
  const cu = r.structure.atoms.findIndex(a => a.el === 'Cu');
  const nN = r.structure.atoms.filter((a, i) => a.el === 'N' && distance(r.structure, cu, i) < 2.3).length;
  assert.ok(nN >= 2, '乙二胺的 N 配位到 Cu：' + nN);
});

test('整理多分子体系：重叠的两个水分子被推开，分子内部几何不变', () => {
  const w = mol('O');
  const atoms = [...w.atoms.map(a => ({ ...a })), ...w.atoms.map(a => ({ ...a, z: a.z + 2.3 }))];
  const s = makeStructure(atoms);
  const r = cleanClusters(s);
  assert.equal(r.fragments, 2);
  assert.ok(distance(r.structure, 0, 3) > 2.55, 'O–O 推开到氢键距离：' + distance(r.structure, 0, 3));
  assert.ok(Math.abs(distance(r.structure, 3, 4) - distance(w, 0, 1)) < 1e-6, 'O–H 键长保持');
  const e = applyEdits(s, [{ op: 'clean_clusters' }]);
  assert.equal(closeContacts(e.structure).length, 0);
});

test('Fe3+ 六水合与 xyz 往返', () => {
  const r = assembleComplex([ion('Fe', 3), { structure: mol('O'), label: '水', count: 6 }]);
  const d = metalO(r.structure, 'Fe');
  assert.equal(d.length, 6); assert.ok(d.every(x => x > 1.85 && x < 2.2), d.join(','));
  assert.equal(parseXYZ(`1\nx charge=3 multiplicity=6\nFe 0 0 0\n`).multiplicity, 6);
});

test('新建计算：输入文件名、作业脚本名可以自定义', async () => {
  // calc.js 依赖界面模块之外的纯函数，这里直接测试生成器
  const { gaussianScript } = await import('../src/core/scheduler.js');
  const sc = gaussianScript({}, { input: 'water_test.gjf', name: 'water_test', nproc: 4 });
  assert.match(sc, /< water_test\.gjf > water_test\.log/);
  assert.match(sc, /formchk water_test\.chk water_test\.fchk/);
});
