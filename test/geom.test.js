// 几何参数编辑（GaussView 式：键长 / 键角 / 二面角，端点固定 / 只动原子 / 动基团）与 Gaussian 冻结、ModRedundant
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStructure } from '../src/core/structure.js';
import * as G from '../src/core/geomedit.js';
import { rewriteStructureFile, gjfConstraints, addGjfConstraint, removeGjfConstraint, gjfParams, patchGjf } from '../src/core/inputedit.js';

const ETOH = `9
ethanol
C   -0.0480   1.4220   0.0000
C    0.0000   0.0000   0.0000
O    1.3500  -0.4400   0.0000
H   -1.0790   1.7740   0.0000
H    0.4580   1.8090   0.8850
H    0.4580   1.8090  -0.8850
H   -0.5200  -0.3800   0.8850
H   -0.5200  -0.3800  -0.8850
H    1.3900  -1.4000   0.0000`;
const s = parseStructure('e.xyz', ETOH);
const same = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-9;
const bonds = (st) => { const adj = G.adjacency(st); const out = []; adj.forEach((n, i) => n.forEach(j => { if (j > i) out.push([i, j, G.measureBond(st, i, j)]); })); return out; };

test('键长：固定一端、移动基团；基团内的键长不变', () => {
  const r = G.setBond(s, 1, 2, 1.5, { mode1: 'fixed', mode2: 'group' });
  assert.ok(Math.abs(G.measureBond(r.structure, 1, 2) - 1.5) < 1e-6);
  assert.ok(same(r.structure.atoms[1], s.atoms[1]), '固定端不动');
  assert.ok(same(r.structure.atoms[0], s.atoms[0]));
  assert.ok(Math.abs(G.measureBond(r.structure, 2, 8) - G.measureBond(s, 2, 8)) < 1e-9, 'O–H 随基团平移，键长不变');
  // 只移动原子：O 动、H9 不动
  const r2 = G.setBond(s, 1, 2, 1.5, { mode1: 'fixed', mode2: 'atom' });
  assert.ok(same(r2.structure.atoms[8], s.atoms[8]));
  // 两端都移动：各移一半，中点不变
  const r3 = G.setBond(s, 1, 2, 1.6, { mode1: 'group', mode2: 'group' });
  const mid = (st) => [(st.atoms[1].x + st.atoms[2].x) / 2, (st.atoms[1].y + st.atoms[2].y) / 2];
  assert.ok(Math.abs(mid(r3.structure)[0] - mid(s)[0]) < 1e-9 && Math.abs(mid(r3.structure)[1] - mid(s)[1]) < 1e-9);
  assert.throws(() => G.setBond(s, 1, 2, 1.5, { mode1: 'fixed', mode2: 'fixed' }), /固定/);
});

test('键角：顶点不动，转动基团时其他键长都不变', () => {
  const before = bonds(s);
  for (const [m1, m3] of [['fixed', 'group'], ['group', 'fixed'], ['group', 'group']]) {
    const r = G.setAngle(s, 0, 1, 2, 121.5, { mode1: m1, mode3: m3 });
    assert.ok(Math.abs(G.measureAngle(r.structure, 0, 1, 2) - 121.5) < 1e-6, `${m1}/${m3}`);
    assert.ok(same(r.structure.atoms[1], s.atoms[1]), '顶点不动');
    for (const [i, j, d] of before) assert.ok(Math.abs(G.measureBond(r.structure, i, j) - d) < 1e-6, `键 ${i + 1}-${j + 1} 不变`);
  }
  assert.throws(() => G.setAngle(s, 0, 1, 2, 180), /0–180/);
});

test('二面角：绕中心键转动基团，键长键角都不变；正负角度都能到达', () => {
  const before = bonds(s);
  for (const target of [60, -60, 179, -179, 0, 90]) {
    for (const [m1, m4] of [['fixed', 'group'], ['group', 'fixed'], ['group', 'group'], ['atom', 'fixed']]) {
      const r = G.setDihedral(s, 3, 0, 1, 2, target, { mode1: m1, mode4: m4 });
      const got = G.measureDihedral(r.structure, 3, 0, 1, 2);
      assert.ok(Math.abs(G.wrap(got - target)) < 1e-6, `${target} ${m1}/${m4} 得到 ${got}`);
      assert.ok(same(r.structure.atoms[0], s.atoms[0]) && same(r.structure.atoms[1], s.atoms[1]), '中心键两原子不动');
      if (m1 !== 'atom') for (const [i, j, d] of before) assert.ok(Math.abs(G.measureBond(r.structure, i, j) - d) < 1e-6);
    }
  }
  // 固定端：fixed 一侧所有原子不动
  const r = G.setDihedral(s, 3, 0, 1, 2, 60, { mode1: 'fixed', mode4: 'group' });
  for (const q of [0, 3, 4, 5]) assert.ok(same(r.structure.atoms[q], s.atoms[q]));
});

test('环上：无法整体移动时退回只动原子并给出提示；分子片段与镜像', () => {
  // 苯环（平面六边形）+ 1 个 H
  const ring = Array.from({ length: 6 }, (_, k) => `C ${(1.39 * Math.cos(k * Math.PI / 3)).toFixed(5)} ${(1.39 * Math.sin(k * Math.PI / 3)).toFixed(5)} 0`);
  const bz = parseStructure('b.xyz', `7\nbz\n${ring.join('\n')}\nH 2.48 0 0`);
  const r = G.setBond(bz, 0, 1, 1.45, { mode1: 'fixed', mode2: 'group' });
  assert.ok(r.warnings.some(w => /环/.test(w)));
  assert.ok(Math.abs(G.measureBond(r.structure, 0, 1) - 1.45) < 1e-6);
  const r2 = G.setBond(bz, 0, 6, 1.2, { mode1: 'fixed', mode2: 'group' });
  assert.equal(r2.warnings.length, 0);
  assert.deepEqual(G.fragmentOf(bz, [6]).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6]);
  // 两个分子：片段只含一个
  const two = parseStructure('w.xyz', '6\nw2\nO 0 0 0\nH 0 0.76 0.59\nH 0 -0.76 0.59\nO 5 0 0\nH 5 0.76 0.59\nH 5 -0.76 0.59');
  assert.deepEqual(G.fragmentOf(two, [4]).sort(), [3, 4, 5]);
  const m = G.mirror(s);
  assert.ok(Math.abs(G.measureDihedral(m.structure, 3, 0, 1, 2) + G.measureDihedral(s, 3, 0, 1, 2)) < 1e-6 || Math.abs(Math.abs(G.measureDihedral(s, 3, 0, 1, 2)) - 180) < 1e-6);
  const c = G.addAtCentroid(bz, [0, 1, 2, 3, 4, 5], 'Fe');
  assert.equal(c.structure.atoms.length, 8);
  assert.ok(Math.hypot(c.structure.atoms[7].x, c.structure.atoms[7].y) < 1e-6);
});

const GJF = `%chk=a.chk
#p B3LYP/def2SVP Opt Freq

water

0 1
 O    0.000000    0.000000    0.117300
 H    0.000000    0.757200   -0.469200
 H    0.000000   -0.757200   -0.469200

`;

test('Gaussian 冻结标记 -1：读取、写回、往返不变', () => {
  const st = parseStructure('w.gjf', GJF);
  st.atoms[0].fix = [true, true, true];
  const out = rewriteStructureFile('w.gjf', GJF, st);
  const lines = out.split('\n').filter(l => /^\s*[OH]\s/.test(l));
  assert.match(lines[0], /^\s*O\s+-1\s/);
  assert.match(lines[1], /^\s*H\s+0\s/);
  const back = parseStructure('w.gjf', out);
  assert.deepEqual(back.atoms[0].fix, [true, true, true]);
  assert.ok(!back.atoms[1].fix?.some(Boolean));
  assert.ok(Math.abs(back.atoms[1].y - 0.7572) < 1e-6, '坐标列没有因为冻结码错位');
  // 全部解冻：冻结码列去掉
  back.atoms.forEach(a => { a.fix = [false, false, false]; });
  const plain = rewriteStructureFile('w.gjf', out, back);
  assert.ok(!/\s-1\s/.test(plain) && !/^\s*O\s+0\s+0\.0/m.test(plain.replace(/^\s*O\s+0\.0/m, '')));
});

test('ModRedundant：加冻结 / 扫描行，路由行自动加 Opt=ModRedundant，删除后恢复', () => {
  let t = addGjfConstraint(GJF, G.modRedundantLine([0, 1], 'F'));
  assert.match(t, /Opt=ModRedundant/);
  assert.deepEqual(gjfConstraints(t), ['B 1 2 F']);
  t = addGjfConstraint(t, G.modRedundantLine([1, 0, 2], 'F'));
  t = addGjfConstraint(t, 'B 1 2 F');                    // 重复行不再追加
  assert.deepEqual(gjfConstraints(t), ['B 1 2 F', 'A 2 1 3 F']);
  assert.equal(parseStructure('w.gjf', t).atoms.length, 3, '约束段不会被当成坐标');
  assert.equal(gjfParams(t).job, 'optfreq', '只有冻结时仍是“优化+频率”');
  const sc = addGjfConstraint(GJF, G.modRedundantLine([0, 1], 'S', { steps: 10, step: 0.05 }));
  assert.match(sc, /B 1 2 S 10 0\.050/);
  assert.equal(gjfParams(sc).job, 'scan');
  // 已有 Opt=(TS,CalcFC) 时合并进括号
  const ts = addGjfConstraint(GJF.replace('Opt Freq', 'Opt=(TS,CalcFC,NoEigenTest) Freq'), 'B 1 2 F');
  assert.match(ts, /Opt=\(TS,CalcFC,NoEigenTest,ModRedundant\)/);
  // 删除
  const t2 = removeGjfConstraint(t, 'B 1 2 F');
  assert.deepEqual(gjfConstraints(t2), ['A 2 1 3 F']);
  // 换方法时约束段与 ModRedundant 保留
  const p = patchGjf(t, { method: 'M062X' });
  assert.deepEqual(gjfConstraints(p), ['B 1 2 F', 'A 2 1 3 F']);
  assert.match(p, /ModRedundant/i);
  // 结构写回后约束段保留
  const st = parseStructure('w.gjf', t); st.atoms[2].x = 0.1;
  assert.deepEqual(gjfConstraints(rewriteStructureFile('w.gjf', t, st)), ['B 1 2 F', 'A 2 1 3 F']);
});
