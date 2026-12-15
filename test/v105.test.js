// 1.0.5：Gaussian route 去重与检查、CREST 结果解析、晶体原型扩充、表面预设 / 四指数 / 终止面
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeRoute, validateGaussianInput, buildGaussianInput } from '../src/core/gaussian.js';
import { parseCrestOutput } from '../src/core/xtb.js';
import { analyzeFile, detectKind } from '../src/core/analyze.js';
import { buildBulk, buildSurface, parseMiller, MATERIALS, PROTOTYPES, SURFACE_PRESETS, surfaceTerminations, millerHints } from '../src/core/crystal.js';
import { parseStructureIntent } from '../src/core/intent.js';

const fx = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');

test('route 去重：Opt=(TS,…) 写两遍会合并成一个', () => {
  const r = normalizeRoute('#p B3LYP/def2QZVP Opt=(TS,CalcFC,NoEigenTest) Freq EmpiricalDispersion=GD3BJ SCRF=(SMD,Solvent=Water) Int=UltraFine Opt=(TS,CalcFC,NoEigenTest)');
  assert.equal((r.route.match(/\bopt\b/gi) || []).length, 1);
  assert.ok(r.changed && r.merged.length >= 1);
  assert.match(r.route, /Opt=\(TS,CalcFC,NoEigenTest\)/i);
  // 不同选项合并
  const r2 = normalizeRoute('#p B3LYP/6-31G(d) Opt=TS Opt=(CalcFC,NoEigenTest) Freq');
  assert.match(r2.route, /Opt=\(TS,CalcFC,NoEigenTest\)/i);
  // 单值关键词冲突：保留后者并报告
  const r3 = normalizeRoute('#p B3LYP/6-31G(d) EmpiricalDispersion=GD3 EmpiricalDispersion=GD3BJ');
  assert.equal((r3.route.match(/EmpiricalDispersion/gi) || []).length, 1);
  assert.ok(r3.conflicts.length >= 1);
});

test('Gaussian 输入检查：重复关键词、镧系 def2、超大基组', () => {
  const gjf = `%nprocshared=8\n%mem=8GB\n#p B3LYP/def2QZVP Opt=(TS,CalcFC,NoEigenTest) Freq Int=UltraFine Opt=(TS,CalcFC,NoEigenTest)\n\nTS\n\n3 1\nCe 0 0 0\nO 2.4 0 0\nO 0 2.4 0\nO 0 0 2.4\nC 3 1 0\nC 3 2 1\nC 1 3 1\nO 4 1 1\nO 1 4 1\nO 2 2 4\n\n`;
  const iss = validateGaussianInput(gjf);
  const dup = iss.find(i => /重复/.test(i.msg));
  assert.ok(dup && dup.level === 'error' && dup.replaceRoute, '重复关键词应报错并给出修复');
  assert.equal((dup.replaceRoute.text.match(/\bopt\b/gi) || []).length, 1);
  assert.ok(iss.some(i => /def2/.test(i.msg) && /Ce/.test(i.msg) && i.genecp), '镧系 + def2 应提示 GenECP');
  // 生成器本身不会再写两遍：TS 任务 + 额外关键词里又写了 Opt / Int
  const st = { atoms: [{ el: 'O', x: 0, y: 0, z: 0 }, { el: 'H', x: 0.96, y: 0, z: 0 }, { el: 'H', x: -0.24, y: 0.93, z: 0 }] };
  const g = buildGaussianInput(st, { job: 'ts', extraRoute: 'Int=UltraFine Opt=(TS,CalcFC,NoEigenTest)', solvent: 'Water' });
  const route = g.split('\n').find(l => l.startsWith('#'));
  assert.equal((route.match(/\bopt\b/gi) || []).length, 1, route);
  assert.equal(validateGaussianInput(g).filter(i => /重复/.test(i.msg)).length, 0);
});

test('CREST 输出：识别、构象表、Boltzmann 占比与结果页指标', () => {
  const t = fx('crest.out');
  assert.equal(detectKind('job.out', t), 'crest-out');           // 文件名不是 crest.out 也能识别
  assert.equal(detectKind('crest.log', t), 'crest-out');
  const c = parseCrestOutput(t);
  assert.ok(c.normal);
  assert.equal(c.nConformers, 4);
  assert.equal(c.groups.length, 4);
  assert.ok(Math.abs(c.popLowest - 79.496) < 1e-6);
  assert.ok(Math.abs(c.eLowest + 11.38393) < 1e-6);
  assert.ok(Math.abs(c.freeEnergy + 0.742) < 1e-6);
  assert.equal(c.mtd[1], 14);
  assert.ok(c.runtimeSec > 190 && c.runtimeSec < 194);
  assert.equal(c.energies.length, 4);                             // 没有 crest.energies 时由 CREGEN 表补
  const a = analyzeFile('C2H6O_crest.out', t);
  assert.equal(a.kind, 'crest-out');
  assert.equal(a.status.tone, 'ok');
  assert.ok(a.metrics.some(m => /最低构象占比/.test(m.label)));
  assert.ok(a.charts.some(ch => /Boltzmann/.test(ch.title)));
  assert.ok(!a.issues.some(i => i.level === 'error'));
  // 未结束的 CREST
  const b = analyzeFile('crest.out', t.split('Final Geometry Optimization')[0]);
  assert.notEqual(b.status.tone, 'ok');
});

test('晶体原型扩充：配位与键长合理', () => {
  assert.ok(Object.keys(MATERIALS).length >= 350, '材料库 ≥ 350 个');
  for (const p of ['pyrite', 'nias', 'layered', 'cdi2', 'mx2_1t', 'mx2_bulk', 'graphite', 'hbn_bulk', 'l12', 'l10', 'mxene2', 'mxene3']) assert.ok(PROTOTYPES[p], p);
  const nn = (s, el, other) => {
    const L = s.lattice; const out = [];
    for (const a of s.atoms.filter(x => x.el === el)) {
      let best = [];
      for (const b of s.atoms) if (b.el === other) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const d = Math.hypot(b.x - a.x + i * L[0][0] + j * L[1][0] + k * L[2][0], b.y - a.y + i * L[0][1] + j * L[1][1] + k * L[2][1], b.z - a.z + i * L[0][2] + j * L[1][2] + k * L[2][2]);
        if (d > 0.1) best.push(d);
      }
      best.sort((p, q) => p - q); out.push(best);
    }
    return out;
  };
  const cn = (s, el, other, cut) => nn(s, el, other).map(d => d.filter(x => x < cut).length);
  const FeS2 = buildBulk({ material: 'FeS2' }); assert.equal(FeS2.atoms.length, 12); assert.deepEqual([...new Set(cn(FeS2, 'Fe', 'S', 2.5))], [6]);
  assert.ok(Math.abs(nn(FeS2, 'S', 'S')[0][0] - 2.16) < 0.05, 'S–S 哑铃约 2.16 Å');
  const lco = buildBulk({ material: 'LiCoO2' }); assert.deepEqual([...new Set(cn(lco, 'Co', 'O', 2.1))], [6]); assert.ok(Math.abs(nn(lco, 'Co', 'O')[0][0] - 1.92) < 0.03);
  const mos2 = buildBulk({ material: 'MoS2-bulk' }); assert.deepEqual([...new Set(cn(mos2, 'Mo', 'S', 2.6))], [6]); assert.ok(Math.abs(nn(mos2, 'Mo', 'S')[0][0] - 2.42) < 0.03);
  const ni = buildBulk({ material: 'NiAs' }); assert.deepEqual([...new Set(cn(ni, 'Ni', 'As', 2.6))], [6]);
  const pn = buildBulk({ material: 'Pt3Ni' }); assert.equal(pn.atoms.filter(a => a.el === 'Pt').length, 3); assert.deepEqual([...new Set(cn(pn, 'Ni', 'Pt', 2.8))], [12]);
  const ti = buildBulk({ material: 'Ti3C2' }); assert.equal(ti.atoms.length, 5); assert.ok(Math.abs(nn(ti, 'C', 'Ti')[0][0] - 2.12) < 0.05);
  const gr = buildBulk({ material: 'graphite' }); assert.ok(Math.abs(nn(gr, 'C', 'C')[0][0] - 1.42) < 0.01);
  // 所有材料都能生成，且没有重叠原子
  for (const k of Object.keys(MATERIALS)) {
    const s = buildBulk({ material: k });
    const L = s.lattice; let md = 1e9;
    for (let i = 0; i < s.atoms.length; i++) for (let j = i; j < s.atoms.length; j++) for (let p = -1; p <= 1; p++) for (let q = -1; q <= 1; q++) for (let r = -1; r <= 1; r++) {
      if (i === j && !p && !q && !r) continue;
      const A = s.atoms[i], B = s.atoms[j];
      md = Math.min(md, Math.hypot(B.x - A.x + p * L[0][0] + q * L[1][0] + r * L[2][0], B.y - A.y + p * L[0][1] + q * L[1][1] + r * L[2][1], B.z - A.z + p * L[0][2] + q * L[1][2] + r * L[2][2]));
    }
    assert.ok(md > 0.9, `${k} 最近原子距离 ${md.toFixed(2)}`);
  }
});

test('表面：四指数、晶面建议、预设、终止面、二维单层', () => {
  assert.deepEqual(parseMiller('10-10'), [1, 0, 0]);
  assert.deepEqual(parseMiller('(11-20)'), [1, 1, 0]);
  assert.deepEqual(parseMiller('0001'), [0, 0, 1]);
  assert.deepEqual(parseMiller('1-102'), [1, -1, 2]);
  assert.throws(() => parseMiller('1011'), /i = −\(h\+k\)/);
  assert.ok(millerHints('Ru').includes('0001'));
  assert.ok(millerHints('TiO2').includes('110'));
  assert.ok(SURFACE_PRESETS.length >= 120, `预设 ${SURFACE_PRESETS.length}`);
  for (const p of SURFACE_PRESETS) {
    const s = buildSurface({ material: p.material, miller: p.miller, layers: p.layers, size: p.size.split('x').map(Number) });
    assert.ok(s.atoms.length > 0, p.material + p.miller);
  }
  const ru = buildSurface({ material: 'Ru', miller: '0001', layers: 4, size: [2, 2] });
  assert.equal(ru.atoms.length, 16);
  const zno = buildSurface({ material: 'ZnO', miller: '10-10', layers: 8 });
  assert.equal(zno.meta.top, zno.meta.bottom);                     // 非极性面上下组成相同
  const ce = surfaceTerminations({ material: 'CeO2', miller: '111', layers: 9 });
  assert.ok(ce.length >= 2);
  const sym = ce.find(t => t.symmetric);
  assert.ok(sym && sym.top === 'O' && sym.bottom === 'O', 'CeO2(111) 有 O 终止的对称切法');
  const s2 = buildSurface({ material: 'CeO2', miller: '111', layers: 9, termination: sym.termination });
  assert.equal(s2.meta.top, 'O');
  // 默认（termination 0）保持旧行为
  const s0 = buildSurface({ material: 'CeO2', miller: '111', layers: 9 });
  assert.equal(s0.meta.termination, 0);
  const mo = buildSurface({ material: 'MoS2', miller: '001', layers: 7, size: [3, 3] });
  assert.equal(mo.atoms.length, 27);                               // 二维：只取一整片
  assert.ok(mo.meta.twoD);
});

test('描述解析：四指数、二维材料、对称终止', () => {
  assert.equal(parseStructureIntent('ZnO(10-10) 表面吸附水').args.miller, '10-10');
  assert.equal(parseStructureIntent('Ru 表面 4 层').args.miller, '0001');
  assert.equal(parseStructureIntent('MoS2 表面吸附 H2O').args.miller, '001');
  assert.equal(parseStructureIntent('CeO2(111) 表面，上下对称').args.termination, 'symmetric');
  assert.equal(parseStructureIntent('钴酸锂 104 表面').args.material, 'LiCoO2');
  assert.equal(parseStructureIntent('黄铁矿 100 表面').args.material, 'FeS2');
});
