// 稳健性测试：大模型接口异常、路径处理（含 Windows 路径）、四种软件输入矩阵、集群探测解析、性能
import test from 'node:test';
import assert from 'node:assert/strict';
import { chat, listModels, testConnection, abort, PROVIDERS } from '../src/main/llm.js';
import { joinPath, relPath, basename, dirname, safeSegment, md } from '../src/renderer/js/dom.js';
import { buildGaussianInput, validateGaussianInput, JOB_TYPES, parseGaussianLog } from '../src/core/gaussian.js';
import { buildVaspInputs, validateVaspInputs, TASKS, parseOSZICAR, parseOUTCAR } from '../src/core/vasp.js';
import { buildXtbJob, validateXtbOptions, XTB_MODES } from '../src/core/xtb.js';
import { buildMultiwfnJob, RECIPES } from '../src/core/multiwfn.js';
import { gaussianScript, vaspScript, xtbScript, multiwfnScript, DEFAULT_PROFILE, parseStatus } from '../src/core/scheduler.js';
import { parseXYZ, writeXYZ } from '../src/core/structure.js';
import { buildSurface, buildBulk } from '../src/core/crystal.js';
import { analyzeFile } from '../src/core/analyze.js';

// ---------- 假的 fetch：按脚本返回 ----------
function fakeFetch(script) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
    const r = script.shift();
    if (r instanceof Error) throw r;
    if (r?.hang) return new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    return { ok: r.status < 400, status: r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  fn.calls = calls;
  return fn;
}
const okMsg = (message) => ({ status: 200, body: { model: 'm', choices: [{ message, finish_reason: 'stop' }] } });

test('大模型：参数为对象、content 为数组、思考内容字段都能归一化', async () => {
  const f = fakeFetch([okMsg({ role: 'assistant', content: [{ type: 'text', text: '你' }, { type: 'text', text: '好' }], reasoning_content: '想', tool_calls: [{ id: 'a', function: { name: 'x', arguments: { k: 1 } } }] })]);
  const r = await chat(f, { baseUrl: 'https://api.example.com/v1/', apiKey: 'k', model: 'm', messages: [], tools: [{}] });
  assert.equal(r.message.content, '你好');
  assert.equal(r.message.reasoning_content, '想');
  assert.equal(r.message.tool_calls[0].function.arguments, '{"k":1}');
  assert.equal(f.calls[0].url, 'https://api.example.com/v1/chat/completions');
  assert.equal(f.calls[0].body.tool_choice, 'auto');
  // 地址里已经带了 /chat/completions 也不会重复
  const f2 = fakeFetch([okMsg({ content: 'ok' })]);
  await chat(f2, { baseUrl: 'https://x/v1/chat/completions', model: 'm', messages: [] });
  assert.equal(f2.calls[0].url, 'https://x/v1/chat/completions');
});

test('大模型：429/5xx/网络错误自动重试一次，401/404/余额不足给出中文说明', async () => {
  const f = fakeFetch([{ status: 503, body: 'busy' }, okMsg({ content: '好了' })]);
  assert.equal((await chat(f, { baseUrl: 'http://h', model: 'm', messages: [] })).message.content, '好了');
  const f2 = fakeFetch([new Error('ECONNRESET'), okMsg({ content: '恢复' })]);
  assert.equal((await chat(f2, { baseUrl: 'http://h', model: 'm', messages: [] })).message.content, '恢复');
  await assert.rejects(chat(fakeFetch([{ status: 401, body: { error: { message: 'bad key' } } }]), { baseUrl: 'http://h', model: 'm', messages: [] }), /API 密钥无效/);
  await assert.rejects(chat(fakeFetch([{ status: 404, body: { error: { message: 'no model' } } }]), { baseUrl: 'http://h', model: 'm', messages: [] }), /获取模型列表/);
  await assert.rejects(chat(fakeFetch([{ status: 402, body: {} }]), { baseUrl: 'http://h', model: 'm', messages: [] }), /余额不足/);
  await assert.rejects(chat(fakeFetch([{ status: 400, body: { error: { message: 'tools is not supported' } } }]), { baseUrl: 'http://h', model: 'm', messages: [] }), /不支持函数调用/);
  await assert.rejects(chat(fakeFetch([new Error('getaddrinfo ENOTFOUND x'), new Error('getaddrinfo ENOTFOUND x')]), { baseUrl: 'http://x', model: 'm', messages: [] }), /无法解析接口域名/);
  await assert.rejects(chat(fakeFetch([{ status: 200, body: { nothing: 1 } }]), { baseUrl: 'http://h', model: 'm', messages: [] }), /格式异常/);
  await assert.rejects(chat(fakeFetch([]), { baseUrl: '', model: 'm', messages: [] }), /接口地址/);
  await assert.rejects(chat(fakeFetch([]), { baseUrl: 'http://h', model: '', messages: [] }), /模型名/);
});

test('大模型：停止按钮可以中断进行中的请求；模型列表与函数调用测试', async () => {
  const f = fakeFetch([{ hang: true }]);
  const p = chat(f, { baseUrl: 'http://h', model: 'm', messages: [], reqId: 'r1' });
  setTimeout(() => abort('r1'), 30);
  await assert.rejects(p, /已停止/);
  const lm = await listModels(fakeFetch([{ status: 200, body: { data: [{ id: 'b' }, { id: 'a' }] } }]), { baseUrl: 'http://h/v1' });
  assert.deepEqual(lm, ['a', 'b']);
  const t = await testConnection(fakeFetch([okMsg({ tool_calls: [{ id: '1', function: { name: 'report_element', arguments: '{"symbol":"Fe"}' } }] })]), { baseUrl: 'http://h', model: 'm' });
  assert.equal(t.toolCalling, true); assert.deepEqual(t.toolArgs, { symbol: 'Fe' });
  const t2 = await testConnection(fakeFetch([okMsg({ content: '铁' })]), { baseUrl: 'http://h', model: 'm' });
  assert.equal(t2.toolCalling, false);
  for (const p2 of Object.values(PROVIDERS)) assert.ok('baseUrl' in p2 && 'model' in p2);
});

test('路径工具：Windows 与 Linux 路径、远程路径只用 ASCII', () => {
  assert.equal(joinPath('C:\\proj', 'calc', 'job.gjf'), 'C:\\proj\\calc\\job.gjf');
  assert.equal(joinPath('/home/a/proj/', 'x/'), '/home/a/proj/x');
  assert.equal(relPath('C:\\proj', 'C:\\proj\\calc\\job.gjf'), 'calc/job.gjf');
  assert.equal(relPath('/p', '/p/a/b'), 'a/b');
  assert.equal(basename('C:\\proj\\calc\\job.gjf'), 'job.gjf');
  assert.equal(dirname('C:\\proj\\calc\\job.gjf'), 'C:\\proj\\calc');
  assert.equal(safeSegment('H2O_opt'), 'H2O_opt');
  const a = safeSegment('水分子 优化'), b = safeSegment('苯 优化');
  assert.match(a, /^[\w.-]+$/); assert.notEqual(a, b);
  assert.ok(md('**粗** `code`\n- a\n- b').includes('<ul>'));
  assert.ok(!md('<script>alert(1)</script>').includes('<script>'));
});

test('输入矩阵：Gaussian 全部任务类型 × 常用方法，无错误', () => {
  const w = parseXYZ('3\nwater\nO 0 0 0.1173\nH 0 0.7572 -0.4692\nH 0 -0.7572 -0.4692\n');
  for (const job of Object.keys(JOB_TYPES)) for (const method of ['B3LYP', 'M062X', 'wB97XD', 'PBE1PBE']) for (const solvent of ['', 'Water']) {
    const t = buildGaussianInput(w, { job, method, basis: 'def2SVP', solvent, extraSections: job === 'scan' ? 'B 1 2 S 10 0.05' : '' });
    const err = validateGaussianInput(t).filter(i => i.level === 'error');
    assert.equal(err.length, 0, `${job}/${method}/${solvent}: ${JSON.stringify(err)}`);
  }
  // 自由基自动多重度
  const ch3 = parseXYZ('4\nCH3\nC 0 0 0\nH 1.079 0 0\nH -0.5395 0.9344 0\nH -0.5395 -0.9344 0\n');
  assert.match(buildGaussianInput(ch3, {}), /\n0 2\n/);
});

test('输入矩阵：VASP 全部任务 × 体相/表面，无错误', () => {
  const bulk = buildBulk({ material: 'Cu' }), slab = buildSurface({ material: 'Pt', miller: [1, 1, 1], layers: 4, size: [2, 2], fixLayers: 2 });
  const fe = buildBulk({ material: 'Fe' });
  for (const [s, name] of [[bulk, 'Cu'], [slab, 'Pt111'], [fe, 'Fe']]) for (const task of Object.keys(TASKS)) {
    if (task === 'relax' && name === 'Pt111') continue;     // 表面不应变胞（校验会报错，这是预期）
    const r = buildVaspInputs(s, { task, enmaxMax: 400, ivdw: 12 });
    const err = validateVaspInputs(r.files, { enmaxMax: 400 }).filter(i => i.level === 'error');
    assert.equal(err.length, 0, `${name}/${task}: ${JSON.stringify(err)}`);
  }
  const bad = buildVaspInputs(slab, { task: 'relax', enmaxMax: 400 });
  assert.ok(validateVaspInputs(bad.files, { enmaxMax: 400 }).some(i => i.level === 'error'));
});

test('输入矩阵：xTB/CREST 全部模式、Multiwfn 全部配方、四种作业脚本', () => {
  const w = parseXYZ('3\nwater\nO 0 0 0.1173\nH 0 0.7572 -0.4692\nH 0 -0.7572 -0.4692\n');
  for (const mode of Object.keys(XTB_MODES)) {
    const j = buildXtbJob(w, { mode, solvent: 'water' });
    assert.ok(j.command.includes(mode.startsWith('crest') ? 'crest' : 'xtb'));
    assert.equal(validateXtbOptions(w, { uhf: j.uhf }).filter(i => i.level === 'error').length, 0);
    const sc = xtbScript(DEFAULT_PROFILE, { command: j.command, env: j.env, crest: mode.startsWith('crest') });
    assert.match(sc, /QF_DONE/);
  }
  for (const recipe of Object.keys(RECIPES)) {
    if (recipe === 'custom') { assert.throws(() => buildMultiwfnJob({ recipe })); continue; }
    const j = buildMultiwfnJob({ recipe });
    assert.match(multiwfnScript(DEFAULT_PROFILE, { command: j.command, pre: j.pre }), /Multiwfn/);
  }
  for (const sched of ['slurm', 'pbs', 'lsf', 'none']) {
    const p = { ...DEFAULT_PROFILE, scheduler: sched };
    const g = gaussianScript(p, { input: 'job.gjf', nproc: 16, memGB: 32 });
    assert.match(g, /g16 < job\.gjf > job\.log/); assert.match(g, /code=\$\?/); assert.doesNotMatch(g, /set -e/);
    assert.match(vaspScript(p, { potcarCmd: 'cat a > POTCAR' }), /\[ -s POTCAR \] \|\| cat a > POTCAR/);
  }
  assert.equal(parseStatus('slurm', 'banner text\n123|job|RUNNING|1:00|1|32|cpu|node1\nWelcome!\n').length, 1);
});

test('性能：大 OUTCAR / 长轨迹 / 大日志在可接受时间内解析', () => {
  // 2000 个离子步的 OSZICAR + OUTCAR
  let osz = '', out = ' vasp.6.4.2\n POTCAR:    PAW_PBE Pt\n';
  for (let i = 1; i <= 2000; i++) {
    osz += `DAV:   1    -0.1E+03   -0.1E+03   -0.1E+03  1000   0.1E+03\n   ${i} F= -.38${String(1000 + i).slice(1)}E+03 E0= -.38194121E+03  d E =-.1E-02\n`;
    out += ` POSITION                                       TOTAL-FORCE (eV/Angst)\n -----------------------------------------------------------------------------------\n` +
      Array.from({ length: 40 }, (_, k) => `      0.0000      0.0000      ${k}.0000         0.0${k % 9}0000      0.010000     -0.020000`).join('\n') +
      `\n -----------------------------------------------------------------------------------\n  free  energy   TOTEN  =      -381.94121000 eV\n`;
  }
  out += ' reached required accuracy - stopping structural energy minimisation\n General timing and accounting informations for this job:\n';
  let t0 = Date.now();
  const o = parseOSZICAR(osz); const oc = parseOUTCAR(out);
  const a = analyzeFile('OUTCAR', out, { OSZICAR: osz });
  const dt = Date.now() - t0;
  assert.equal(o.steps.length, 2000); assert.ok(oc.converged); assert.ok(a.charts.length >= 1);
  assert.ok(dt < 3000, `OUTCAR ${(out.length / 1e6).toFixed(1)} MB 解析用时 ${dt} ms`);
  // 1000 帧 × 60 原子的 xyz 轨迹
  const fr = Array.from({ length: 60 }, (_, k) => ({ el: k % 3 ? 'H' : 'C', x: k, y: 0, z: 0 }));
  const traj = Array.from({ length: 1000 }, (_, i) => writeXYZ({ atoms: fr }, 'step ' + i)).join('');
  t0 = Date.now(); const frames = parseXYZ(traj, { allFrames: true });
  assert.equal(frames.length, 1000); assert.ok(Date.now() - t0 < 2000);
  // 5 MB Gaussian 日志
  let log = ' Entering Gaussian System, Link 0=g16\n #p B3LYP/def2SVP Opt\n';
  for (let i = 0; i < 3000; i++) log += ` SCF Done:  E(RB3LYP) =  -76.40${String(i).padStart(4, '0')}0000     A.U. after    8 cycles\n` + ' x'.repeat(800) + '\n';
  log += ' Normal termination of Gaussian 16\n';
  t0 = Date.now(); const g = parseGaussianLog(log);
  assert.equal(g.scf.length, 3000); assert.ok(Date.now() - t0 < 2000, 'log ' + (Date.now() - t0));
});

// 发布前自检：源码包里的 package.json 必须完整（1.0.0 曾因被打包后的精简版覆盖而无法在 Windows 上打包）
test('package.json 完整：脚本、开发依赖与打包配置都在', async () => {
  const fs = await import('node:fs');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const s of ['start', 'test', 'dist:win', 'vendor', 'build']) assert.ok(pkg.scripts?.[s], '缺少脚本 ' + s);
  for (const d of ['electron', 'electron-builder', 'monaco-editor', '3dmol', 'openchemlib', 'resedit']) assert.ok(pkg.devDependencies?.[d], '缺少开发依赖 ' + d);
  assert.ok(pkg.build?.win && pkg.build.files?.includes('src/**/*'), '缺少 build 配置');
  const bat = fs.readFileSync(new URL('../build-windows.bat', import.meta.url), 'latin1');
  assert.ok(!/[^\x00-\x7F]/.test(bat), 'build-windows.bat 应只含 ASCII');
  assert.match(bat, /\r\n/); assert.match(bat, /scripts\\build-all\.mjs/);
});
