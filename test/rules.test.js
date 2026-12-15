// 输入规则库：每条规则的正反例、自动修复是否真的修好、真实文件回归集（test/corpus）、基组 / 赝势库
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRules, applyEdit, autoFixAll, selfTest } from '../src/core/rules/engine.js';
import { GAUSSIAN_RULES, gaussianSelfTestCtx, validateGaussianInput, gjf } from '../src/core/rules/gaussian.js';
import { basisCoverage, uncoveredElements, buildGenEcp, parseGaussian94, applyGenEcpToGjf, bseNameFor, lnLargeCore, ECP_CHOICES } from '../src/core/basis.js';
import { splitSteps, normalizeRoute, editRouteKw } from '../src/core/gjf.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OPTS = { nodeMemGB: 192, coresPerNode: 64 };

test('规则表：编号唯一、都有标题和级别、每条都有正反例并通过自检', () => {
  const ids = GAUSSIAN_RULES.map(r => r.id);
  assert.equal(new Set(ids).size, ids.length, '规则编号重复');
  for (const r of GAUSSIAN_RULES) { assert.ok(r.title && ['error', 'warning', 'info'].includes(r.level), r.id); assert.match(r.id, /^G-[A-Z0-9-]+$/); }
  assert.ok(GAUSSIAN_RULES.length >= 40, `规则数 ${GAUSSIAN_RULES.length}`);
  assert.deepEqual(selfTest(GAUSSIAN_RULES, gaussianSelfTestCtx), []);
});

test('自动修复：每条带修复的规则，应用修复后该问题消失，且不引入新的错误', () => {
  let n = 0;
  for (const r of GAUSSIAN_RULES) for (const bad of r.examples?.bad || []) {
    const hit = runRules([r], gaussianSelfTestCtx(bad)).find(i => i.rule === r.id && i.edit);
    if (!hit) continue;
    n++;
    const fixed = applyEdit(bad, hit.edit);
    assert.ok(!runRules([r], gaussianSelfTestCtx(fixed)).some(i => i.rule === r.id), `${r.id} 修复后仍命中：\n${fixed}`);
    const before = new Set(validateGaussianInput(bad, OPTS).filter(i => i.level === 'error').map(i => i.rule));
    const after = validateGaussianInput(fixed, OPTS).filter(i => i.level === 'error' && !before.has(i.rule));
    assert.deepEqual(after.map(i => i.rule), [], `${r.id} 修复引入了新错误`);
  }
  assert.ok(n >= 15, `可自动修复的例子 ${n}`);
  // 多个问题一次修好（用户报告的那种输入再叠加几个常见错误）
  const t = gjf({ link0: '%mem=16', route: '#p B3LYP-D3BJ/def2SVP Opt=TS Opt Solvent=Water', cm: '0 2' });
  const r = autoFixAll(t, (x) => validateGaussianInput(x, OPTS));
  assert.ok(r.applied.length >= 5, r.applied.join(' / '));
  assert.deepEqual(validateGaussianInput(r.text, OPTS).filter(i => i.level !== 'info').map(i => i.rule), []);
  assert.match(r.text, /#p B3LYP\/def2SVP Opt=\(TS,CalcFC\) EmpiricalDispersion=GD3BJ SCRF=\(SMD,Solvent=Water\) Freq/);
});

test('真实文件回归集：good 无错误无警告，bad 恰好报出标注的规则', () => {
  const dir = path.join(here, 'corpus', 'gaussian');
  let ng = 0, nb = 0;
  for (const kind of ['good', 'bad']) for (const f of fs.readdirSync(path.join(dir, kind)).filter(x => /\.(gjf|com)$/i.test(x))) {
    const t = fs.readFileSync(path.join(dir, kind, f), 'utf8');
    const expect = ((t.match(/^! expect:\s*(.*)$/m) || [])[1] || '').trim().split(/\s+/).filter(Boolean).sort();
    const allow = ((t.match(/^! allow:\s*([^(\n]*)/m) || [])[1] || '').trim().split(/\s+/).filter(Boolean);
    const got = [...new Set(validateGaussianInput(t, OPTS).filter(i => i.level !== 'info').map(i => i.rule).filter(r => !allow.includes(r)))].sort();
    assert.deepEqual(got, kind === 'good' ? [] : expect, `${kind}/${f}`);
    if (kind === 'good') ng++; else nb++;
  }
  assert.ok(ng >= 15 && nb >= 20, `good ${ng} / bad ${nb}`);
});

test('多步作业（--Link1--）：逐步检查，行号对应整个文件', () => {
  const t = fs.readFileSync(path.join(here, 'corpus', 'gaussian', 'bad', 'link1_step2_without_chk.gjf'), 'utf8');
  assert.equal(splitSteps(t).length, 2);
  const iss = validateGaussianInput(t, OPTS).filter(i => i.rule === 'G-CHK-NEEDED');
  assert.equal(iss.length, 1);
  assert.match(iss[0].msg, /^第 2 步：/);
  assert.match(t.split('\n')[iss[0].line - 1], /Geom=Check/);
});

test('路由行工具：合并、增删关键词', () => {
  assert.equal(normalizeRoute('#p B3LYP/def2SVP Opt=TS Opt=(CalcFC) Freq').route, '#p B3LYP/def2SVP Opt=(TS,CalcFC) Freq');
  assert.equal(editRouteKw('#p B3LYP/def2SVP Opt=TS Freq', 'opt', (o) => [...o, 'CalcFC']), '#p B3LYP/def2SVP Opt=(TS,CalcFC) Freq');
  assert.equal(editRouteKw('#p wB97XD/def2SVP EmpiricalDispersion=GD3 Opt', 'empiricaldispersion', () => null), '#p wB97XD/def2SVP Opt');
  assert.equal(editRouteKw('#p B3LYP/def2SVP Opt', 'freq', () => [], 'Freq'), '#p B3LYP/def2SVP Opt Freq');
});

test('基组覆盖：Gaussian 内置基组的元素范围', () => {
  assert.deepEqual(uncoveredElements('def2SVP', ['Ce', 'O', 'H', 'La', 'Hf', 'Lu']), ['Ce', 'Lu']);
  assert.deepEqual(uncoveredElements('6-31G(d)', ['Pt', 'C', 'Br']), ['Pt']);
  assert.deepEqual(uncoveredElements('cc-pVTZ', ['K', 'Ca', 'Fe']), ['K']);
  assert.deepEqual(uncoveredElements('LANL2DZ', ['He', 'Ce', 'Pt', 'Li']), ['He', 'Ce']);
  assert.deepEqual(uncoveredElements('SDD', ['Ce', 'U', 'Fr']), ['Fr']);
  assert.equal(basisCoverage('GenECP'), null);
  assert.equal(basisCoverage('my-custom-basis'), null);    // 不认识的基组不下结论
});

test('GenECP：SDD / LANL2DZ / 镧系大核 / def2（BSE）四种方案', () => {
  const els = ['Ce', 'O', 'H', 'I'];
  const sdd = buildGenEcp({ elements: els, lightBasis: 'def2SVP', choice: 'sdd' });
  assert.equal(sdd.keyword, 'GenECP');
  assert.deepEqual(sdd.heavy, ['Ce']);
  // 轻元素基组自带赝势的元素（def2 的 I）也必须写进赝势段，否则 Gaussian 不加赝势
  assert.match(sdd.text, /^H O I 0\ndef2SVP\n\*{4}\nCe 0\nSDD\n\*{4}\n\nI 0\ndef2SVP\nCe 0\nSDD$/);
  assert.equal(lnLargeCore('Ce', 3), 47); assert.equal(lnLargeCore('Ce', 4), 46); assert.equal(lnLargeCore('La', 3), 46); assert.equal(lnLargeCore('Lu', 3), 60); assert.equal(lnLargeCore('Eu', 2), 53);
  const large = buildGenEcp({ elements: ['Ce', 'Pt', 'O'], lightBasis: 'def2SVP', choice: 'ln-large', valence: { Ce: 3 } });
  assert.match(large.text, /Ce 0\nMWB47\n\*{4}/); assert.ok(large.text.includes('\n\nPt 0\ndef2SVP\nCe 0\nMWB47'), large.text);
  const lanl = buildGenEcp({ elements: ['Ce', 'Pt', 'C'], lightBasis: '6-31G(d)', choice: 'lanl2dz' });
  assert.match(lanl.text, /Pt 0\nLANL2DZ/); assert.match(lanl.text, /Ce 0\nSDD/); assert.ok(lanl.notes.some(n => /LANL2DZ 不含 Ce/.test(n)));
  const g94 = fs.readFileSync(path.join(here, 'fixtures', 'bse_def2svp_ce.g94'), 'utf8');
  const bse = parseGaussian94(g94);
  assert.ok(bse.basis.Ce.startsWith('Ce 0\n') && bse.basis.Ce.endsWith('****'));
  assert.match(bse.ecp.Ce, /^Ce 0\nCE-ECP\s+5\s+28/);
  const d2 = buildGenEcp({ elements: ['Ce', 'O'], lightBasis: 'def2TZVP', choice: 'def2', bse });
  assert.ok(d2.text.includes(bse.basis.Ce) && d2.text.includes(bse.ecp.Ce));
  assert.equal(bseNameFor('def2', 'def2TZVP'), 'def2-tzvp'); assert.equal(bseNameFor('def2', '6-311G(d,p)'), 'def2-tzvp'); assert.equal(bseNameFor('stuttgart-rsc'), 'stuttgart rsc 1997');
  for (const [k, v] of Object.entries(ECP_CHOICES)) assert.ok(v.label && v.note && v.covers.size, k);
});

test('把 .gjf 改为 GenECP 后通过全部检查', () => {
  const t = fs.readFileSync(path.join(here, 'corpus', 'gaussian', 'bad', 'user_ts_opt_twice.gjf'), 'utf8');
  const merged = autoFixAll(t, (x) => validateGaussianInput(x, OPTS), { only: ['G-DUP-KEYWORD'] }).text;
  const hit = validateGaussianInput(merged, OPTS).find(i => i.rule === 'G-BASIS-COVERAGE');
  assert.ok(hit?.genecp?.heavy.includes('Ce'));
  const gen = buildGenEcp({ elements: hit.genecp.elements, lightBasis: hit.genecp.basis, choice: 'sdd' });
  const out = applyGenEcpToGjf(merged, gen);
  assert.match(out, /#p B3LYP\/GenECP Opt=\(TS,CalcFC,NoEigenTest\) Freq/);
  assert.deepEqual(validateGaussianInput(out, OPTS).filter(i => i.level === 'error').map(i => i.rule), []);
  assert.throws(() => applyGenEcpToGjf(out, gen), /已经是 Gen/);
});
