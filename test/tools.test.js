// xTB / CREST 检测与安装后的环境设置、GitHub 安装包选择、本机 Multiwfn 运行
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { detectCommand, parseDetect, profilePatch, describe } from '../src/core/tools.js';
import { pickAsset, localPackage } from '../src/main/tools.js';
import { runMultiwfn, checkMultiwfn } from '../src/main/local.js';

// 下面标了 { skip: WIN } 的测试要用 bash 模拟 Linux 超算（假程序、chmod、Linux 路径），Windows 上跳过；Ubuntu 上的 CI 会完整运行
const WIN = process.platform === 'win32' ? '需要 Linux bash 模拟超算，Windows 上跳过' : false;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qf-tools-'));
const exe = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, '#!/bin/bash\n' + body); fs.chmodSync(p, 0o755); };

test('检测：环境里没有、安装目录里有；找到但无法运行时给出原因', { skip: WIN }, () => {
  const D = tmp();
  exe(path.join(D, 'xtb-6.7.1/xtb-dist/bin/xtb'), 'echo "      * xtb version 6.7.1 (edcfbbe) compiled by"\n');
  exe(path.join(D, 'crest-3.0.2/crest/crest'), "printf '%s\\n' \"/lib64/libc.so.6: version \\\`GLIBC_2.34' not found\" >&2; exit 1\n");
  const prof = { modules: { xtb: 'module load nothing-here', crest: '' }, exe: { xtb: 'xtb-not-in-path-qf', crest: 'crest-not-in-path-qf' } };
  const out = execFileSync('bash', ['-c', detectCommand(prof, D)], { encoding: 'utf8', cwd: os.tmpdir() });
  const r = parseDetect(out);
  assert.equal(r.dir, D); assert.ok(r.dirOk);
  assert.equal(r.xtb.ok, true); assert.equal(r.xtb.where, 'dir');
  assert.match(r.xtb.path, /xtb-6\.7\.1\/xtb-dist\/bin\/xtb$/);
  assert.match(r.xtb.version, /xtb version 6\.7\.1/);
  assert.equal(r.crest.ok, false);
  assert.match(r.crest.problem, /GLIBC_2\.34/);
  assert.match(describe(r.crest), /无法运行/);
  assert.match(describe(r.xtb), /已安装在目录中/);
  // 版本检查在临时目录里做，不会在安装目录或家目录里留下文件
  assert.deepEqual(fs.readdirSync(D).sort(), ['crest-3.0.2', 'xtb-6.7.1']);
});

test('检测：加载命令（export PATH）之后能找到；~ 展开为主目录', { skip: WIN }, () => {
  const D = tmp();
  exe(path.join(D, 'bin/xtb'), 'echo "xtb version 6.6.1"\n');
  const prof = { modules: { xtb: `export PATH=${D}/bin:$PATH`, crest: '' }, exe: { xtb: 'xtb', crest: 'crest-not-in-path-qf' } };
  const r = parseDetect(execFileSync('bash', ['-c', detectCommand(prof, '~')], { encoding: 'utf8' }));
  assert.equal(r.xtb.ok, true); assert.equal(r.xtb.where, 'env'); assert.equal(r.xtb.path, `${D}/bin/xtb`);
  assert.equal(r.dir, os.homedir());
  assert.equal(r.crest.ok, false); assert.equal(describe(r.crest), '没有找到');
});

test('安装后的环境设置：crest 也能找到 xtb 与参数文件', () => {
  const done = { xtb: { dir: '/home/u/xtb-6.7.1/xtb-dist/bin', share: '/home/u/xtb-6.7.1/xtb-dist/share/xtb' }, crest: { dir: '/home/u/crest-3.0.2/crest' } };
  const p = profilePatch(done, { modules: { xtb: 'module load xtb', crest: 'module load crest' } });
  assert.equal(p.modules.xtb, 'export PATH=/home/u/xtb-6.7.1/xtb-dist/bin:$PATH; export XTBPATH=/home/u/xtb-6.7.1/xtb-dist/share/xtb');
  assert.equal(p.modules.crest, p.modules.xtb + '; export PATH=/home/u/crest-3.0.2/crest:$PATH');
  // 只装 crest：保留原来的 xtb 加载命令
  const p2 = profilePatch({ crest: done.crest }, { modules: { xtb: 'module load xtb/6.6', crest: '' } });
  assert.equal(p2.modules.crest, 'module load xtb/6.6; export PATH=/home/u/crest-3.0.2/crest:$PATH');
  // 只装 xtb：crest 的环境加上新的 xtb
  const p3 = profilePatch({ xtb: done.xtb }, { modules: { xtb: 'module load xtb', crest: 'module load crest' } });
  assert.match(p3.modules.crest, /^module load crest; export PATH=\/home\/u\/xtb-6\.7\.1/);
  // 生成的行只含 ASCII（作业脚本要求）
  for (const v of [...Object.values(p.modules), ...Object.values(p2.modules), ...Object.values(p3.modules)]) assert.ok(/^[\x20-\x7e]*$/.test(v));
});

test('GitHub 发布包选择：xtb 选 Linux x86_64，crest 默认 Intel 版、可选 GNU 版', () => {
  const xrel = { tag_name: 'v6.7.1', assets: ['xtb-6.7.1-source.tar.xz', 'xtb-6.7.1-linux-x86_64.tar.xz', 'xtb-6.7.1-windows-x86_64.zip'].map(name => ({ name })) };
  assert.equal(pickAsset('xtb', xrel).name, 'xtb-6.7.1-linux-x86_64.tar.xz');
  const crel = { assets: ['crest-gnu-12-ubuntu-latest.tar.xz', 'crest-intel-2023.1.0-ubuntu-latest.tar.xz', 'Source code.tar.gz'].map(name => ({ name })) };
  assert.equal(pickAsset('crest', crel).name, 'crest-intel-2023.1.0-ubuntu-latest.tar.xz');
  assert.equal(pickAsset('crest', crel, 'gnu').name, 'crest-gnu-12-ubuntu-latest.tar.xz');
  assert.equal(pickAsset('xtb', { assets: [{ name: 'notes.txt' }] }), null);
  const d = tmp(); const f = path.join(d, 'xtb-6.7.1-linux-x86_64.tar.xz'); fs.writeFileSync(f, 'x');
  const lp = localPackage(f); assert.equal(lp.tool, 'xtb'); assert.equal(lp.version, '6.7.1');
  const f2 = path.join(d, 'crest-intel-2023.1.0-ubuntu-latest.tar.xz'); fs.writeFileSync(f2, 'x');
  assert.equal(localPackage(f2).version, 'local', '编译器版本号不当作 CREST 版本');
  assert.throws(() => localPackage(path.join(d)), /不是文件/);
});

test('本机 Multiwfn：只运行名为 Multiwfn 的程序；命令序列从标准输入读入，输出写入 multiwfn.out', { skip: WIN }, async () => {
  const d = tmp();
  const bin = path.join(d, 'bin', 'Multiwfn');
  exe(bin, 'echo " Multiwfn -- A Multifunctional Wavefunction Analyzer"\necho " Version 3.8(dev), release date: 2025"\necho "args: $*"\necho "path: $Multiwfnpath"\nwhile read -r l; do echo "cmd: $l"; done\necho " Atom    1(O )   Hirshfeld charge:   -0.3300"\n');
  const calc = path.join(d, 'calc'); fs.mkdirSync(calc); fs.writeFileSync(path.join(calc, 'job.fchk'), 'fake');
  const ck = await checkMultiwfn(bin);
  assert.equal(ck.ok, true); assert.match(ck.version, /3\.8/);
  assert.equal((await checkMultiwfn('/bin/ls')).ok, false, '不是 Multiwfn 的程序不运行');
  const prog = [];
  const r = await runMultiwfn({ exe: bin, cwd: calc, file: 'job.fchk', input: '7\n11\n1\nn\n0\nq\n', threads: 4, reqId: 't1' }, (p) => prog.push(p));
  assert.equal(r.code, 0);
  const out = fs.readFileSync(path.join(calc, 'multiwfn.out'), 'utf8');
  assert.match(out, /args: job\.fchk -nt 4/);
  assert.match(out, new RegExp('path: ' + path.dirname(bin).replace(/[/\\]/g, '.')));
  assert.match(out, /cmd: 7\ncmd: 11\ncmd: 1\ncmd: n\ncmd: 0\ncmd: q/);
  assert.throws(() => runMultiwfn({ exe: bin, cwd: calc, file: '-nt', input: '' }), /不合法/);
  assert.throws(() => runMultiwfn({ exe: bin, cwd: calc, file: 'none.fchk', input: '' }), /找不到波函数文件 none\.fchk/);
  // 上级目录中的波函数（向导“项目中的 Gaussian 计算目录”生成的 ../job.fchk）
  const sub = path.join(calc, 'mwfn_adch'); fs.mkdirSync(sub);
  const r2 = await runMultiwfn({ exe: bin, cwd: sub, file: '../job.fchk', input: 'q\n', threads: 2 });
  assert.equal(r2.code, 0);
  assert.match(fs.readFileSync(path.join(sub, 'multiwfn.out'), 'utf8'), new RegExp('args: \\.\\.' + (path.sep === '/' ? '/' : '.') + 'job\\.fchk -nt 2'));
});

test('自动探测调度系统：LSF 集群同时有 qsub 兼容命令时判断为 LSF（qsub 直接调用可能段错误）', async () => {
  globalThis.window = globalThis.window || { qf: {} }; globalThis.document = globalThis.document || { documentElement: { dataset: {} } };
  const { parseDetect: clusterDetect } = await import('../src/renderer/js/cluster.js');
  const base = ['##HOST', 'login1', '##MODULES', '##WHICH', '##POTCAR', '##CPU', '40', '187'];
  const lsf = clusterDetect([...base, '##SCHED', 'qsub', 'bsub', '##LSID', 'IBM Spectrum LSF Standard 10.1', '##SINFO', '##LSFQ', 'normal 30 Open:Active', '##PBSQ'].join('\n'), {});
  assert.equal(lsf.profile.scheduler, 'lsf'); assert.match(lsf.notes[0], /同时找到/);
  const slurm = clusterDetect([...base, '##SCHED', 'sbatch', 'qsub', '##SINFO', 'cpu*|64|256000|7-00:00:00|up|10', '##LSFQ', '##PBSQ'].join('\n'), {});
  assert.equal(slurm.profile.scheduler, 'slurm');
  const pbs = clusterDetect([...base, '##SCHED', 'qsub', '##SINFO', '##LSFQ', '##PBSQ', 'batch 0 0 yes yes'].join('\n'), {});
  assert.equal(pbs.profile.scheduler, 'pbs');
});
