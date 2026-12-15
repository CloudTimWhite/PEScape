// 1.0.6：xTB 预优化（作业与结果读取、约束对）、CREST QCG（作业、结果解析）、生成输入经过规则库
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import OCLmod from 'openchemlib';
import { xtbPreoptJob, readPreoptResult, buildXtbJob, validateXtbOptions, parseCrestOutput, XTB_MODES, WATER_XYZ } from '../src/core/xtb.js';
import { analyzeFile, detectKind } from '../src/core/analyze.js';
import { assembleComplex } from '../src/core/complex.js';
import { moleculeFromSmiles, lookupName } from '../src/core/molecule.js';
import { makeStructure, parseXYZ, writeXYZ, distance } from '../src/core/structure.js';
import { buildGaussianInput, JOB_TYPES } from '../src/core/gaussian.js';
import { validateGaussianInput } from '../src/core/rules/gaussian.js';
const OCL = OCLmod.default || OCLmod; OCL.Resources.registerFromNodejs();
const fx = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const water = parseXYZ(WATER_XYZ);

test('xTB 预优化：命令行参数、约束文件、结果读取', () => {
  const s = Object.assign(parseXYZ('4\nCH3\nC 0 0 0\nH 1.079 0 0\nH -0.5395 0.9344 0\nH -0.5395 -0.9344 0\n'), { charge: 0, multiplicity: 2 });
  const j = xtbPreoptJob(s, { charge: 0, uhf: 1, solvent: 'water', pairs: [{ i: 0, j: 1 }, { i: 1, j: 0 }, { i: 2, j: 2 }] });
  assert.deepEqual(j.args.slice(0, 9), ['qf_pre.xyz', '--opt', 'normal', '--gfn', '2', '--chrg', '0', '--uhf', '1']);
  assert.ok(j.args.includes('--alpb') && j.args.includes('--input'));
  assert.equal(j.constrained, 1);                                   // 重复与自身对去掉
  assert.match(j.files.xcontrol, /\$constrain\n {2}force constant=0\.5\n {2}distance: 1, 2, auto\n\$end/);
  assert.throws(() => xtbPreoptJob({ atoms: s.atoms, lattice: [[5, 0, 0], [0, 5, 0], [0, 0, 5]] }), /分子体系/);
  // 结果：保留电荷 / 多重度，给出平均位移
  const moved = writeXYZ({ atoms: s.atoms.map(a => ({ ...a, x: a.x + 0.1 })) }, 'opt');
  const r = readPreoptResult(s, '   * xtb version 6.7.1\n          | TOTAL ENERGY               -3.712345678 Eh   |\n   *** GEOMETRY OPTIMIZATION CONVERGED AFTER 7 ITERATIONS ***\n normal termination of xtb\n', moved);
  assert.equal(r.structure.multiplicity, 2); assert.ok(Math.abs(r.rmsd - 0.1) < 1e-6); assert.ok(Math.abs(r.energy + 3.712345678) < 1e-9); assert.ok(r.converged);
  assert.throws(() => readPreoptResult(s, '[ERROR] SCC did not converge', null), /没有生成 xtbopt/);
  assert.throws(() => readPreoptResult(s, '', WATER_XYZ), /原子数/);
});

test('多组分组装返回全局原子序号的约束对（供 xTB 预优化保持反应 / 配位距离）', () => {
  const mol = (n) => moleculeFromSmiles(OCL, lookupName(n) || n).structure;
  const r = assembleComplex([{ structure: mol('乙醛酸'), label: '乙醛酸' }, { ion: { el: 'Ce', charge: 4 }, label: 'Ce4+', structure: makeStructure([{ el: 'Ce', x: 0, y: 0, z: 0 }]) }, { structure: mol('O'), label: '水', count: 6 }], { mode: 'reaction', ts: true });
  assert.ok(r.pairs.length >= 3);
  for (const p of r.pairs) {
    assert.ok(p.i >= 0 && p.j >= 0 && p.i < r.structure.atoms.length && p.j < r.structure.atoms.length);
    assert.ok(Math.abs(distance(r.structure, p.i, p.j) - p.d) < 0.6, `约束对 ${p.i}-${p.j} 距离与目标相差太大`);
  }
  assert.ok(r.pairs.some(p => r.structure.atoms[p.i].el === 'Ce' || r.structure.atoms[p.j].el === 'Ce'));
});

test('CREST QCG：作业命令、溶剂文件、输出路径、校验', () => {
  assert.ok(XTB_MODES.crest_qcg);
  const j = buildXtbJob(water, { mode: 'crest_qcg', nsolv: 12, charge: 0, solvent: 'water', qcgEnsemble: true, nproc: 16 });
  assert.match(j.command, /^crest mol\.xyz --qcg solvent\.xyz --nsolv 12 --gfn2 --chrg 0 --uhf 0 --alpb water --ensemble --T 16 > crest\.out 2>&1$/);
  assert.equal(j.files['solvent.xyz'], WATER_XYZ);
  assert.ok(j.outputs.includes('grow/cluster.xyz') && j.outputs.includes('ensemble/crest_best.xyz'));
  assert.equal(j.log, 'crest.out');
  assert.ok(validateXtbOptions(water, { mode: 'crest_qcg', nsolv: 0 }).some(i => i.level === 'error'));
  assert.ok(validateXtbOptions(water, { mode: 'crest_qcg', nsolv: 80, gfn: 2 }).some(i => /很慢/.test(i.msg)));
  const ce = makeStructure([{ el: 'Ce', x: 0, y: 0, z: 0 }]);
  assert.ok(validateXtbOptions(ce, { mode: 'crest_qcg', nsolv: 10, gfn: 'ff' }).some(i => /GFN-FF/.test(i.msg)));
});

test('CREST QCG 输出：识别为团簇、加入溶剂数、系综', () => {
  const t = fx('crest_qcg.out');
  const c = parseCrestOutput(t);
  assert.deepEqual({ n: c.qcg.nsolv, grown: c.qcg.grown, ens: c.qcg.ensemble, taken: c.qcg.taken, G: c.qcg.G }, { n: 12, grown: true, ens: true, taken: 10, G: -113.01234567 });
  assert.equal(detectKind('crest.out', t), 'crest-out');
  const cluster = writeXYZ({ atoms: [...water.atoms, ...water.atoms.map(a => ({ ...a, z: a.z + 3 }))] }, 'cluster');
  const a = analyzeFile('crest.out', t, { 'grow/cluster.xyz': cluster });
  assert.equal(a.label, 'CREST QCG 显式溶剂团簇');
  assert.ok(a.metrics.some(m => m.label === '显式溶剂分子' && m.value === '12'));
  assert.equal(a.structure.atoms.length, 6);
  assert.match(a.summary, /已加入 12 个溶剂分子/);
  assert.ok(a.issues.some(i => /第一溶剂层/.test(i.fix || '')));
  // 普通 CREST 不受影响
  assert.equal(parseCrestOutput(fx('crest.out')).qcg, undefined);
});

test('生成器输出全部通过规则库（任务 × 方法 × 溶剂 × 开闭壳层）', () => {
  const ch3 = parseXYZ('4\nCH3\nC 0 0 0\nH 1.079 0 0\nH -0.5395 0.9344 0\nH -0.5395 -0.9344 0\n');
  for (const s of [water, ch3]) for (const job of Object.keys(JOB_TYPES)) for (const method of ['B3LYP', 'M062X', 'wB97XD', 'PBE1PBE', 'CAM-B3LYP']) for (const solvent of ['', 'Water', 'n,n-DiMethylFormamide']) {
    const t = buildGaussianInput(s, { job, method, basis: 'def2SVP', solvent, extraSections: job === 'scan' ? 'B 1 2 S 10 0.05' : '', extraRoute: job === 'ts' ? 'Opt=(TS,CalcFC,NoEigenTest)' : '' });
    const bad = validateGaussianInput(t, { nodeMemGB: 192, coresPerNode: 64 }).filter(i => i.level !== 'info');
    assert.deepEqual(bad.map(i => i.rule + ' ' + i.msg), [], `${s.atoms.length} 原子 ${job}/${method}/${solvent}`);
  }
});

test('虚原子（Bq / X / C-Bq）不算进结构，也不影响电子数与行号', async () => {
  const { parseGJF } = await import('../src/core/structure.js');
  const { gjfLayout } = await import('../src/core/gjf.js');
  const t = '%mem=8GB\n#p B3LYP/def2SVP NMR\n\nnics\n\n0 1\nC 0 0 -0.528\nO 0 0 0.674\nBq 0 0 2.5\nH 0 0.94 -1.112\nC-Bq 0 0 4\nH 0 -0.94 -1.112\nX 0 0 6\n\n';
  const g = parseGJF(t);
  assert.equal(g.structure.atoms.length, 4); assert.equal(g.ghosts, 3);
  const lay = gjfLayout(t);
  assert.deepEqual(lay.atoms.map(i => t.split('\n')[i].trim()[0]), ['C', 'O', 'H', 'H']); assert.equal(lay.ghost.length, 3);
  assert.deepEqual(validateGaussianInput(t).filter(i => i.level === 'error'), []);
});
