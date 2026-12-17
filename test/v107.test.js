// 1.0.7：自动探测集群环境识别自己安装的 xTB / CREST；检测结果 → 加载命令；作业脚本补环境行；启动页与品牌资源
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { detectCommand, parseDetect, envFromDetect, injectEnv, profilePatch } from '../src/core/tools.js';
import { buildSurface, dopeSurface, placeAtSite, surfaceSites, adsorbateAtoms } from '../src/core/crystal.js';
import { applyEdits } from '../src/core/molecule.js';
import { makeStructure, closeContacts, elementCounts } from '../src/core/structure.js';
import { parseStructureIntent, parseDoping } from '../src/core/intent.js';

// 下面标了 { skip: WIN } 的测试要用 bash 模拟 Linux 超算（假程序、chmod、Linux 路径），Windows 上跳过；Ubuntu 上的 CI 会完整运行
const WIN = process.platform === 'win32' ? '需要 Linux bash 模拟超算，Windows 上跳过' : false;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (p = 'qf-v107-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const exe = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, '#!/bin/bash\n' + body); fs.chmodSync(p, 0o755); };
const NONE = { modules: { xtb: '', crest: '' }, exe: { xtb: 'xtb-not-in-path-qf', crest: 'crest-not-in-path-qf' } };
const detect = (prof, dir, home) => parseDetect(execFileSync('bash', ['-c', detectCommand(prof, dir)], { encoding: 'utf8', env: { ...process.env, HOME: home } }));
// 截图里的布局：登录后进入 ~/BMZ，xtb 官方包解压后在 stage/bin，crest 在 crest/crest
const userLayout = (H) => {
  exe(`${H}/BMZ/xtb-6.8.0/stage/bin/xtb`, 'echo "      * xtb version 6.8.0 (a1b2c3) compiled by"\n');
  fs.mkdirSync(`${H}/BMZ/xtb-6.8.0/stage/share/xtb`, { recursive: true });
  exe(`${H}/BMZ/crest-3.0.2/crest/crest`, 'echo "       Version 3.0.2, Mon Oct 21 2024"\n');
};

test('检测：装在“登录后进入的目录”或主目录下一层都能找到；给出参数目录；同时有多个版本时用最新的', { skip: WIN }, () => {
  const H = tmp();
  userLayout(H);
  exe(`${H}/BMZ/xtb-6.7.1/xtb-dist/bin/xtb`, 'echo "xtb version 6.7.1"\n');
  for (const dir of [`${H}/BMZ`, '~', `${H}/elsewhere`]) {
    const r = detect(NONE, dir, H);
    assert.equal(r.xtb.ok, true, dir); assert.equal(r.xtb.where, 'dir');
    assert.equal(r.xtb.path, `${H}/BMZ/xtb-6.8.0/stage/bin/xtb`);
    assert.equal(r.xtb.share, `${H}/BMZ/xtb-6.8.0/stage/share/xtb`);
    assert.equal(r.xtb.more, 1);
    assert.equal(r.crest.ok, true); assert.equal(r.crest.path, `${H}/BMZ/crest-3.0.2/crest/crest`);
  }
  assert.deepEqual(fs.readdirSync(`${H}/BMZ`).sort(), ['crest-3.0.2', 'xtb-6.7.1', 'xtb-6.8.0'], '版本检查不在安装目录里留下文件');
});

test('检测：较新的版本无法运行（GLIBC）时改用能运行的旧版本；conda 环境与路径含空格也能找到', { skip: WIN }, () => {
  const H = tmp('qf v107 ');
  exe(`${H}/soft/xtb-6.8.0/bin/xtb`, "echo \"/lib64/libc.so.6: version \\`GLIBC_2.34' not found\" >&2; exit 1\n");
  exe(`${H}/soft/xtb-6.6.1/bin/xtb`, 'echo "xtb version 6.6.1"\n');
  exe(`${H}/miniconda3/envs/chem/bin/crest`, 'echo "Version 3.0.1"\n');
  const r = detect(NONE, '~', H);
  assert.equal(r.xtb.path, `${H}/soft/xtb-6.6.1/bin/xtb`); assert.equal(r.xtb.ok, true);
  assert.equal(r.crest.path, `${H}/miniconda3/envs/chem/bin/crest`); assert.equal(r.crest.ok, true);
  const env = envFromDetect(r, NONE);
  assert.equal(env.modules.xtb, `export PATH="${H}/soft/xtb-6.6.1/bin:$PATH"`);
  // 生成的命令在 bash 里真的能找到这两个程序
  const out = execFileSync('bash', ['-c', `${env.modules.crest}; command -v xtb; command -v crest`], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), [`${H}/soft/xtb-6.6.1/bin/xtb`, `${H}/miniconda3/envs/chem/bin/crest`]);
});

test('检测结果 → 加载命令：只处理“装在目录里但加载命令找不到”的；已能用的不改', { skip: WIN }, () => {
  const H = tmp();
  userLayout(H);
  const r = detect(NONE, `${H}/BMZ`, H);
  const env = envFromDetect(r, NONE);
  assert.deepEqual(env.tools, ['xtb', 'crest']);
  assert.equal(env.modules.xtb, `export PATH=${H}/BMZ/xtb-6.8.0/stage/bin:$PATH; export XTBPATH=${H}/BMZ/xtb-6.8.0/stage/share/xtb`);
  assert.equal(env.modules.crest, `${env.modules.xtb}; export PATH=${H}/BMZ/crest-3.0.2/crest:$PATH`);
  // 写入之后再检测：加载命令能找到，结论变成“已在环境中”，不再需要修改
  const r2 = detect({ modules: env.modules, exe: env.exe }, `${H}/BMZ`, H);
  assert.equal(r2.xtb.where, 'env'); assert.equal(r2.crest.where, 'env');
  assert.equal(envFromDetect(r2, { modules: env.modules }), null);
  assert.equal(envFromDetect({ xtb: { ok: false }, crest: { ok: false } }, NONE), null);
  // 只有 crest 装在目录里：crest 的环境带上现有的 xtb 加载命令
  const only = envFromDetect({ xtb: { ok: true, where: 'env', path: '/usr/bin/xtb' }, crest: { ok: true, where: 'dir', path: '/h/crest-3.0.2/crest/crest' } }, { modules: { xtb: 'module load xtb/6.6', crest: '' } });
  assert.deepEqual(only.tools, ['crest']);
  assert.equal(only.modules.crest, 'module load xtb/6.6; export PATH=/h/crest-3.0.2/crest:$PATH');
  assert.equal(profilePatch({ xtb: { dir: '/h/x/bin', share: null } }, {}).modules.xtb, 'export PATH=/h/x/bin:$PATH');
});

test('已生成的作业脚本补环境行：放在 cd 工作目录之后；已有时不重复', () => {
  const sh = '#!/bin/bash\n#SBATCH -J opt\n#SBATCH -N 1\n\ncd "${SLURM_SUBMIT_DIR:-$PWD}"\n\nxtb water.xyz --opt > xtb.out\necho "QF_DONE $?"\n';
  const env = 'export PATH=/h/xtb/bin:$PATH';
  const out = injectEnv(sh, env);
  const L = out.split('\n');
  assert.equal(L[L.findIndex(l => l.startsWith('cd ')) + 1], env);
  assert.equal(injectEnv(out, env), out);
  assert.equal(injectEnv(sh, ''), sh);
  // 没有 cd 行：放在调度指令之后
  const L2 = injectEnv('#!/bin/bash\n#PBS -N a\n\nxtb a.xyz\n', env).split('\n');
  assert.ok(L2.indexOf(env) > L2.indexOf('#PBS -N a') && L2.indexOf(env) < L2.indexOf('xtb a.xyz'));
});

test('自动探测集群环境：识别自己安装的 xTB / CREST 并填写加载命令；不再清空能用的或自己写的命令', { skip: WIN }, async () => {
  globalThis.window = globalThis.window || { qf: {} }; globalThis.document = globalThis.document || { documentElement: { dataset: {} } };
  const { detectScript, parseDetect: clusterDetect } = await import('../src/renderer/js/cluster.js');
  const H = tmp();
  userLayout(H);
  const run = (profile, dir) => clusterDetect(execFileSync('bash', ['-c', detectScript(profile, dir)], { encoding: 'utf8', env: { ...process.env, HOME: H }, cwd: H }), profile);
  // 截图里的情况：xTB / CREST 加载为空（或默认的 module load xtb），没有 xtb 模块
  const p0 = { modules: { gaussian: 'source /opt/g16/bsd/g16.profile', vasp: 'module load vasp-5.3.5', xtb: '', crest: 'module load crest' }, exe: { xtb: 'xtb', crest: 'crest' } };
  const r = run(p0, `${H}/BMZ`);
  assert.match(r.profile.modules.xtb, new RegExp(`^export PATH=${H}/BMZ/xtb-6\\.8\\.0/stage/bin:\\$PATH; export XTBPATH=`));
  assert.match(r.profile.modules.crest, /crest-3\.0\.2\/crest:\$PATH$/);
  assert.equal(r.profile.modules.gaussian, 'source /opt/g16/bsd/g16.profile', '自己写的 source 命令保留');
  assert.equal(r.profile.modules.vasp, '', '找不到的模块仍按原规则清空');
  const note = (k) => r.notes.find(n => n.startsWith(k + '：'));
  assert.match(note('xTB'), /xTB：已安装在 .*xtb-6\.8\.0\/stage\/bin（6\.8\.0），已填写加载命令/);
  assert.match(note('CREST'), /CREST：已安装在 .*crest-3\.0\.2\/crest（3\.0\.2）/);
  assert.equal(note('Gaussian'), 'Gaussian：保留你填写的加载命令');
  // 再探测一次：命令已能用，原样保留（以前会被清空）
  const r2 = run(r.profile, `${H}/BMZ`);
  assert.equal(r2.profile.modules.xtb, r.profile.modules.xtb);
  assert.equal(r2.profile.modules.crest, r.profile.modules.crest);
  assert.match(r2.notes.find(n => /xTB：/.test(n)), /xTB：可用 .*stage\/bin\/xtb（6\.8\.0）/);
  // 安装被删掉之后：自己写的命令找不到程序，清空并提示可以一键安装
  fs.rmSync(`${H}/BMZ`, { recursive: true });
  const r3 = run(r.profile, '~');
  assert.equal(r3.profile.modules.xtb, ''); assert.equal(r3.profile.modules.crest, '');
  assert.match(r3.notes.find(n => /xTB：/.test(n)), /xTB：未找到（.*一键安装/);
});

// ---------- 表面掺杂 / 元素替换 / 吸附在掺杂原子上 ----------
const phenoxy = () => makeStructure([{ el: 'O', x: 0, y: 0, z: 1.27 }, { el: 'C', x: 0, y: 0, z: 0 }, { el: 'C', x: 1.21, y: 0, z: -0.7 }, { el: 'C', x: -1.21, y: 0, z: -0.7 }, { el: 'H', x: 2.15, y: 0, z: -0.2 }, { el: 'H', x: -2.15, y: 0, z: -0.2 }]);

test('表面掺杂：Co3O4(001) 2×2 顶层离中心最近的 Co 换成 Cu；多个掺杂彼此分散；非金属掺杂替换阴离子', () => {
  const s = buildSurface({ material: 'Co3O4', miller: [0, 0, 1], layers: 4, size: [2, 2] });
  const d = dopeSurface(s, { element: 'Cu' });
  assert.equal(d.host, 'Co'); assert.equal(d.atoms.length, 1); assert.equal(d.structure.atoms[d.atoms[0]].el, 'Cu');
  const zTopMetal = Math.max(...s.atoms.filter(a => a.el === 'Co').map(a => a.z));
  assert.ok(s.atoms[d.atoms[0]].z > zTopMetal - 0.6, '替换的是最外层的 Co');
  assert.equal(elementCounts(d.structure).cnt.Cu, 1); assert.equal(elementCounts(d.structure).cnt.Co, elementCounts(s).cnt.Co - 1);
  assert.deepEqual(d.structure.meta.dopants, d.atoms);
  // 再掺一个：仍在同一层，离第一个最远
  const d2 = dopeSurface(d.structure, { element: 'Cu' });
  assert.ok(Math.abs(s.atoms[d2.atoms[0]].z - s.atoms[d.atoms[0]].z) < 0.6);
  assert.equal(d2.structure.meta.dopants.length, 2);
  const two = dopeSurface(s, { element: 'Ni', count: 2 });
  const [p, q] = two.atoms.map(i => s.atoms[i]);
  assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > 3, '两个掺杂原子彼此分散');
  const t = buildSurface({ material: 'TiO2', miller: [1, 1, 0], layers: 6, size: [2, 1] });
  assert.equal(dopeSurface(t, { element: 'N' }).host, 'O');
  assert.equal(dopeSurface(t, { element: 'N', host: 'Ti' }).host, 'Ti');
  assert.throws(() => dopeSurface(t, { element: 'Cu', host: 'Pt' }), /没有 Pt/);
  assert.throws(() => dopeSurface(t, { element: 'Xx' }), /未知/);
});

test('吸附在掺杂原子正上方：锚点 O 到 Cu 的距离等于设定高度，没有原子重叠；记录吸附分子范围', () => {
  const s = buildSurface({ material: 'Co3O4', miller: [0, 0, 1], layers: 4, size: [2, 2] });
  const d = dopeSurface(s, { element: 'Cu' });
  const r = placeAtSite(d.structure, phenoxy(), { atom: d.atoms[0], anchor: 'auto', orient: 'down', height: 1.95 });
  const cu = r.structure.atoms[d.atoms[0]], o = r.structure.atoms[r.structure.meta.adsorbate[0] + r.anchor];
  assert.equal(r.anchorEl, 'O'); assert.equal(r.onAtom, d.atoms[0]);
  assert.ok(Math.abs(Math.hypot(o.x - cu.x, o.y - cu.y, o.z - cu.z) - 1.95) < 1e-6);
  assert.equal(closeContacts(r.structure).length, 0);
  assert.deepEqual(adsorbateAtoms(r.structure), [s.atoms.length, s.atoms.length + 1, s.atoms.length + 2, s.atoms.length + 3, s.atoms.length + 4, s.atoms.length + 5]);
  // 位点写元素符号：放在顶层离中心最近的该元素原子上
  const r2 = placeAtSite(d.structure, phenoxy(), { site: 'Cu', anchor: 'auto', height: 2 });
  assert.equal(r2.onAtom, d.atoms[0]);
  assert.equal(surfaceSites(d.structure, 'Cu')[0], d.atoms[0]);
});

test('编辑操作 dope / place_on（不需要原子序号）；从文件读入时按 C / H 找吸附分子', () => {
  const s = buildSurface({ material: 'Co3O4', miller: [0, 0, 1], layers: 4, size: [2, 2] });
  const r = placeAtSite(s, phenoxy(), { site: 'top', anchor: 'auto', height: 2 });
  const file = JSON.parse(JSON.stringify(r.structure)); delete file.meta;        // 模拟保存后重新打开（没有建模记录）
  assert.equal(adsorbateAtoms(file).length, 6);
  const e = applyEdits(file, [{ op: 'dope', element: 'Cu', host: 'Co' }, { op: 'place_on', target: 'dopant', height: 2.0 }]);
  assert.match(e.log[0], /个 Co 中离中心最近的 1 个换成 Cu/);
  assert.match(e.log[1], /6 个原子移到 Cu\d+ 正上方（锚点 O\d+，高度 2\.00 Å）/);
  const cu = e.structure.atoms[e.structure.meta.dopants[0]];
  const o = e.structure.atoms.filter(a => a.el === 'O').sort((a, b) => b.z - a.z)[0];
  assert.ok(Math.abs(o.z - cu.z - 2.0) < 1e-6 && Math.hypot(o.x - cu.x, o.y - cu.y) < 1e-6);
  assert.equal(e.structure.atoms.length, file.atoms.length);
  // 选择器 "dopant" / "adsorbate"
  assert.equal(applyEdits(e.structure, [{ op: 'replace', atoms: 'dopant', element: 'Ni' }]).structure.atoms.filter(a => a.el === 'Ni').length, 1);
  assert.throws(() => applyEdits(file, [{ op: 'place_on', target: 'dopant' }]), /dopant/);
  assert.throws(() => applyEdits(phenoxy(), [{ op: 'dope', element: 'N' }]), /周期性/);
});

test('描述解析：掺杂、替换、吸附在掺杂原子上；“金属”不再被当成 Au，吸附物不带“我想做”', () => {
  const r = parseStructureIntent('我想做苯酚自由基吸附在Co3O4得001晶面上，Co3O4上掺杂一个氮原子金属原子（Cu）苯酚自由基吸附在Cu上');
  assert.equal(r.kind, 'surface');
  assert.deepEqual({ m: r.args.material, mi: r.args.miller, ads: r.args.ads, d: r.args.dopant, site: r.args.site }, { m: 'Co3O4', mi: '001', ads: '苯酚自由基', d: { element: 'Cu', host: null, count: 1 }, site: 'dopant' });
  assert.equal(r.args.size, '2x2');
  const r2 = parseStructureIntent('Pt(111) 3x3 表面，把一个 Pt 换成 Ni，CO 吸附在 Ni 上');
  assert.deepEqual([r2.args.material, r2.args.size, r2.args.ads, r2.args.site, r2.args.dopant.host, r2.args.dopant.element], ['Pt', '3x3', 'CO', 'dopant', 'Pt', 'Ni']);
  assert.deepEqual(parseStructureIntent('用 N 取代 TiO2(110) 表面上的 O').args.dopant, { element: 'N', host: 'O', count: 1 });
  assert.equal(parseStructureIntent('N 掺杂 TiO2(110) 表面').args.dopant.element, 'N');
  assert.equal(parseStructureIntent('在 CeO2(111) 上掺入 2 个 Zr').args.dopant.count, 2);
  const cn = parseStructureIntent('铜掺杂的四氧化三钴(001)表面，苯酚自由基吸附在铜上');
  assert.deepEqual([cn.args.material, cn.args.dopant.element, cn.args.site, cn.args.ads], ['Co3O4', 'Cu', 'dopant', '苯酚自由基']);
  // 1.0.6 的两个问题：“吸附在锐钛矿…”把“在锐钛矿”当成吸附物、因此晶相也识别错
  const an = parseStructureIntent('苯酚自由基吸附在锐钛矿 TiO2 (001) 面，20×20×20 Å');
  assert.deepEqual([an.args.material, an.args.ads], ['TiO2-anatase', '苯酚自由基']);
  // 没有掺杂的描述不受影响
  assert.equal(parseDoping('Pt(111) 表面吸附 CO'), null);
  assert.equal(parseStructureIntent('Pt(111) 表面吸附 CO').args.dopant, undefined);
  assert.equal(parseStructureIntent('金(111)表面').args.material, 'Au');
});

// ---------- 选项目录：每个方法 / 基组 / 溶剂 / VASP 泛函都能生成通过检查的输入 ----------
test('Gaussian 选项目录：104 种方法、60 种基组、180 余种溶剂；每一项生成的输入都没有错误', async () => {
  const { GAUSSIAN_METHODS, GAUSSIAN_BASIS, GAUSSIAN_SOLVENTS, methodInfo, methodBasisToken } = await import('../src/core/catalog.js');
  const { buildGaussianInput, validateGaussianInput, METHODS, BASIS_SETS, SOLVENTS } = await import('../src/core/gaussian.js');
  const water = makeStructure([{ el: 'O', x: 0, y: 0, z: 0.117 }, { el: 'H', x: 0, y: 0.757, z: -0.469 }, { el: 'H', x: 0, y: -0.757, z: -0.469 }]);
  assert.ok(METHODS.length >= 100 && BASIS_SETS.length >= 55 && SOLVENTS.length >= 180, `${METHODS.length} / ${BASIS_SETS.length} / ${SOLVENTS.length}`);
  for (const list of [METHODS, BASIS_SETS, SOLVENTS]) assert.equal(new Set(list.map(x => x.toLowerCase())).size, list.length, '没有重复项');
  const errs = (t) => validateGaussianInput(t, {}).filter(i => i.level === 'error').map(i => i.msg);
  for (const m of METHODS) {
    const t = buildGaussianInput(water, { method: m, basis: 'def2SVP', job: 'optfreq' });
    const route = t.split('\n').find(l => l.startsWith('#'));
    const info = methodInfo(m);
    assert.deepEqual(errs(t), [], `${m}：${route}`);
    if (info.noBasis) assert.ok(!route.includes('/'), `${m} 不写基组：${route}`);
    if (info.composite) assert.ok(!/\bOpt\b|\bFreq\b/.test(route), `${m} 不加任务关键词：${route}`);
    if (info.noDisp) assert.ok(!/EmpiricalDispersion/.test(route), `${m} 不自动加色散：${route}`);
  }
  for (const b of BASIS_SETS.filter(x => !/^gen/i.test(x))) assert.deepEqual(errs(buildGaussianInput(water, { method: 'B3LYP', basis: b })), [], b);
  // 溶剂：表里的每一个都不触发“溶剂名不在 Gaussian 溶剂表”
  for (const sv of SOLVENTS) {
    const issues = validateGaussianInput(buildGaussianInput(water, { solvent: sv }), {});
    assert.ok(!issues.some(i => i.id === 'G-SOLVENT-NAME'), sv);
  }
  assert.equal(methodBasisToken('UB3LYP', 'def2SVP'), 'UB3LYP/def2SVP');
  assert.equal(methodBasisToken('PM7', 'def2SVP'), 'PM7');
  assert.ok(GAUSSIAN_SOLVENTS[0].items.some(x => x.v === 'Water' && x.d === '水'));
  assert.ok(GAUSSIAN_METHODS.flatMap(g => g.items).every(x => typeof x.d === 'string') && GAUSSIAN_BASIS.length >= 6);
});

test('参数面板改方法：换成 PM6 去掉基组、换回 B3LYP 补上基组；能读出不带基组的方法', async () => {
  const { patchGjf, gjfParams } = await import('../src/core/inputedit.js');
  const g0 = '%nprocshared=8\n%mem=8GB\n#p B3LYP/def2TZVP Opt Freq EmpiricalDispersion=GD3BJ\n\nwater\n\n0 1\nO 0 0 0.117\nH 0 0.757 -0.469\nH 0 -0.757 -0.469\n\n';
  const g1 = patchGjf(g0, { method: 'PM6' });
  assert.match(g1, /^#p PM6 Opt Freq$/m);
  assert.deepEqual([gjfParams(g1).method, gjfParams(g1).basis], ['PM6', '']);
  const g2 = patchGjf(g1, { method: 'B3LYP' });
  assert.match(g2, /^#p B3LYP\/def2SVP Opt Freq/m);
  const g3 = patchGjf(g0, { method: 'M062X' });
  assert.match(g3, /^#p M062X\/def2TZVP Opt Freq$/m, 'Minnesota 泛函不保留 D3(BJ)');
});

test('VASP 泛函：每一种都写出完整的一组标签、能从 INCAR 认回来；非局域 vdW 泛函不再加 IVDW；xTB 湿正辛醇关键词', async () => {
  const { VASP_FUNCTIONALS, vaspFunctionalOf } = await import('../src/core/catalog.js');
  const { buildINCAR, parseINCAR, validateVaspInputs } = await import('../src/core/vasp.js');
  const { ALPB_SOLVENTS } = await import('../src/core/xtb.js');
  const si = { lattice: [[5.43, 0, 0], [0, 5.43, 0], [0, 0, 5.43]], atoms: [{ el: 'Si', x: 0, y: 0, z: 0 }, { el: 'Si', x: 1.36, y: 1.36, z: 1.36 }] };
  for (const [k, f] of Object.entries(VASP_FUNCTIONALS)) {
    const r = buildINCAR(si, { gga: k, task: 'static', ivdw: 12 });
    const tags = parseINCAR(r.text).tags;
    assert.equal(vaspFunctionalOf(tags), k, `${k} 能从 INCAR 认回来`);
    for (const [tk, tv] of Object.entries(f.tags)) if (tv == null) assert.ok(!(tk in tags), `${k} 不写 ${tk}`); else assert.ok(tk in tags, `${k} 写 ${tk}`);
    assert.equal('IVDW' in tags, !!f.d3 && !f.vdw, `${k} 的 IVDW（只加给 VASP 有 D3 参数的泛函）`);
    const bad = validateVaspInputs({ INCAR: r.text }).filter(i => i.level === 'error');
    assert.deepEqual(bad.map(i => i.msg), [], k);
  }
  assert.ok(ALPB_SOLVENTS.includes('woctanol') && !ALPB_SOLVENTS.includes('octanolwet'));
  assert.equal(ALPB_SOLVENTS.length, 24);
});
