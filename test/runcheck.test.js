// “能不能跑起来”：提交前检查与一键修复、超算上的程序检查、作业失败诊断
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launchLine, gaussianLine, programOf, replaceExe, runChecks, applyPatch, bestNcore, envLinesOf, envCheckScript, parseEnvCheck, exeCandidates, failureProbeCommand, diagnoseFailure, GAMMA_KPOINTS } from '../src/core/runcheck.js';
import { vaspScript, gaussianScript } from '../src/core/scheduler.js';
import { parseResources } from '../src/core/ascii.js';
import { patrolReport } from '../src/core/patrol.js';

const noBash = process.platform === 'win32' || spawnSync('bash', ['-c', 'true']).status !== 0;
const EXE = { vasp_std: 'vasp_std', vasp_gam: 'vasp_gam', vasp_ncl: 'vasp_ncl', mpirun: 'mpirun', gaussian: 'g16' };
// 用户实际的作业：#BSUB -n 24、ptile 24，却写了 mpirun -np 48；module 提供的是 vasp 而不是 vasp_std
const USER_SCRIPT = ['#!/bin/bash', '#BSUB -J C2H4O4_aimd', '#BSUB -q normal', '#BSUB -n 24', '#BSUB -R "span[ptile=24]"', '#BSUB -W 72:00', '#BSUB -o C2H4O4_aimd-%J.out', '#BSUB -e C2H4O4_aimd-%J.err',
  '', 'cd "${LS_SUBCWD:-$PWD}"', 'module load vasp-5.3.5', '[ -s POTCAR ] || { cat /x/O/POTCAR /x/C/POTCAR /x/H/POTCAR > POTCAR.qf.tmp && mv -f POTCAR.qf.tmp POTCAR; } || { rm -f POTCAR.qf.tmp; false; }',
  'mpirun -np 48 vasp_std > vasp.out 2>&1', 'echo "QF_DONE $?"', ''].join('\n');
const INCAR = 'SYSTEM = C2H4O4\nPREC = Normal\nENCUT = 400\nISPIN = 2\nMAGMOM = 10*0.6\nISMEAR = 0\nSIGMA = 0.05\nIBRION = 0\nNSW = 40000\nPOTIM = 0.5\nNCORE = 32   ! parallel\nLREAL = .FALSE.\n';
const KPOINTS = 'K-points for slab\n0\nGamma\n  2 2 1\n  0 0 0\n';
const POSCAR = 'C2H4O4\n1.0\n  15.0 0.0 0.0\n  0.0 15.0 0.0\n  0.0 0.0 15.0\nO C H\n4 2 4\nCartesian\n'
  + ['7.59 8.67 9.06', '8.90 7.10 8.40', '6.20 7.30 6.90', '8.40 9.60 6.50', '7.60 7.90 8.00', '7.20 8.40 6.90', '6.40 8.10 9.50', '9.40 7.60 7.90', '5.90 7.60 6.10', '8.70 9.90 7.30'].map(l => '  ' + l).join('\n') + '\n';
const files = (over = {}) => ({ 'C2H4O4_aimd.sh': USER_SCRIPT, INCAR, KPOINTS, POSCAR, ...over });
const check = (f) => runChecks(f, { script: 'C2H4O4_aimd.sh', res: parseResources(f['C2H4O4_aimd.sh'], 'lsf'), exeNames: EXE });

test('启动行解析：程序名、-np、各种 mpirun 写法', () => {
  assert.deepEqual((({ launcher, np, exe }) => ({ launcher, np, exe }))(launchLine(USER_SCRIPT)), { launcher: 'mpirun', np: 48, exe: 'vasp_std' });
  assert.equal(launchLine('mpiexec.hydra -genv I_MPI_DEBUG 5 -n 32 -ppn 16 /opt/vasp/bin/vasp_gam > vasp.out').exe, '/opt/vasp/bin/vasp_gam');
  assert.equal(launchLine('  /usr/bin/mpirun --bind-to core -x OMP_NUM_THREADS=1 -np 8 vasp > out').exe, 'vasp');
  assert.equal(launchLine('srun --mpi=pmi2 vasp_std > vasp.out 2>&1').exe, 'vasp_std');
  assert.equal(launchLine('# mpirun -np 4 vasp\necho hi'), null);
  const g = gaussianLine(gaussianScript({ scheduler: 'lsf', coresPerNode: 8, modules: {} }, { input: 'a.gjf' }));
  assert.equal(g.exe, 'g16');
  assert.deepEqual((({ exe, key }) => ({ exe, key }))(programOf(USER_SCRIPT, 'vasp', EXE)), { exe: 'vasp_std', key: 'vasp_std' });
  assert.equal(programOf('mpirun -np 4 vasp-gamma > o', 'vasp', EXE).key, 'vasp_gam');
  assert.equal(programOf('mpirun -np 4 vasp-soc > o', 'vasp', EXE).key, 'vasp_ncl');
  assert.equal(replaceExe(USER_SCRIPT, 'vasp', 'vasp').split('\n')[12], 'mpirun -np 48 vasp > vasp.out 2>&1');
  assert.match(replaceExe('g16 < a.gjf > a.log', 'gaussian', '/opt/g09/g09'), /^\/opt\/g09\/g09 < a\.gjf > a\.log$/);
});

test('用户的作业：-np 48 与申请 24 核不一致、NCORE=32 不能整除、分子用了 2×2×1 k 点、分子 ISPIN=2', () => {
  const iss = check(files());
  const np = iss.find(i => /-np 48 大于/.test(i.msg));
  assert.equal(np.level, 'error'); assert.equal(np.patch.label, '改为 -np 24');
  const nc = iss.find(i => /NCORE = 32 不能整除/.test(i.msg));
  assert.equal(nc.level, 'error'); assert.match(nc.msg, /每组进程数 24/); assert.equal(nc.patch.set.NCORE, 8);
  const kp = iss.find(i => /孤立分子/.test(i.msg));
  assert.equal(kp.level, 'warning'); assert.equal(kp.patch.text, GAMMA_KPOINTS);
  const sp = iss.find(i => /ISPIN = 2/.test(i.msg));
  assert.equal(sp.level, 'info');
  assert.ok(iss.find(i => /vasp_gam/.test(i.msg)), '分子 + vasp_std → 建议 Γ 点专用版');
  // 一键修复后再检查：只剩“改用 vasp_gam / ISPIN”这类建议
  let f = files();
  for (const i of iss.filter(x => x.level !== 'info')) f[i.patch.file] = applyPatch(f[i.patch.file], i.patch);
  assert.match(f['C2H4O4_aimd.sh'], /^mpirun -np 24 vasp_std > vasp\.out 2>&1$/m);
  assert.match(f.INCAR, /^NCORE = 8   ! parallel$/m);
  assert.equal(f.KPOINTS, GAMMA_KPOINTS);
  assert.deepEqual(check(f).filter(i => i.level !== 'info'), []);
  f.INCAR = applyPatch(f.INCAR, sp.patch);
  assert.match(f.INCAR, /^ISPIN = 1$/m); assert.doesNotMatch(f.INCAR, /MAGMOM/);
});

test('并行参数：NCORE 选择、KPAR、NPAR；-np 小于申请核数；vasp_gam 配多个 k 点', () => {
  assert.equal(bestNcore(24, 24), 8); assert.equal(bestNcore(28, 28), 7); assert.equal(bestNcore(40, 40), 8); assert.equal(bestNcore(12, 24), 6); assert.equal(bestNcore(7), 7); assert.equal(bestNcore(11, 22), 1);
  const s32 = USER_SCRIPT.replace('-np 48', '-np 32').replace(/-n 24/, '-n 32').replace('ptile=24', 'ptile=32');
  const k = check(files({ 'C2H4O4_aimd.sh': s32, INCAR: 'KPAR = 3\nNCORE = 4\n' }));
  assert.ok(k.find(i => /KPAR = 3 不能整除进程数 32/.test(i.msg) && i.patch.set.KPAR === 2));
  assert.ok(!k.find(i => /NCORE/.test(i.msg)), '32 / KPAR 2 = 16，NCORE 4 可以整除');
  const n = check(files({ 'C2H4O4_aimd.sh': s32, INCAR: 'NPAR = 5\n' }));
  assert.ok(n.find(i => /NPAR = 5 不能整除/.test(i.msg) && i.patch.set.NCORE === 8 && i.patch.remove[0] === 'NPAR'));
  assert.equal(applyPatch('ENCUT = 450\nNPAR = 5\n\n', { kind: 'incar', set: { NCORE: 8 }, remove: ['NPAR'] }), 'ENCUT = 450\nNCORE = 8\n\n');
  const lo = check(files({ 'C2H4O4_aimd.sh': USER_SCRIPT.replace('-np 48', '-np 12'), INCAR: 'ENCUT = 450\n' }));
  assert.equal(lo.find(i => /-np 12 小于申请的 24 核/.test(i.msg)).level, 'warning');
  const gam = check(files({ 'C2H4O4_aimd.sh': USER_SCRIPT.replace('-np 48 vasp_std', '-np 24 vasp_gam'), INCAR: 'ENCUT = 450\n', POSCAR: POSCAR.replace(/15\.0 0\.0 0\.0/, '5.0 0.0 0.0') }));
  const g = gam.find(i => /Γ 点专用版，但 KPOINTS 是 2×2×1/.test(i.msg));
  assert.equal(g.level, 'error'); assert.match(applyPatch(USER_SCRIPT.replace('-np 48 vasp_std', '-np 24 vasp_gam'), g.patch), /mpirun -np 24 vasp_std >/);
  // 生成的脚本本身是一致的：不报任何错
  const ok = vaspScript({ scheduler: 'lsf', partition: 'normal', coresPerNode: 28, nodes: 1, modules: { vasp: '' } }, { name: 'x' });
  assert.deepEqual(runChecks({ 'job.sh': ok, INCAR: 'ENCUT = 450\nNCORE = 7\n', KPOINTS: 'a\n0\nMonkhorst\n 4 4 1\n 0 0 0\n', POSCAR: POSCAR.replace(/15\.0 0\.0 0\.0/, '5.0 0.0 0.0') }, { script: 'job.sh', res: parseResources(ok, 'lsf'), exeNames: EXE }), []);
});

test('超算上检查程序：环境行提取、检查脚本、候选排序（module 提供 vasp / vasp-gamma，主目录里另有 vasp_std）', () => {
  assert.deepEqual(envLinesOf(USER_SCRIPT), ['module load vasp-5.3.5']);
  assert.deepEqual(envLinesOf('#!/bin/bash\n#BSUB -n 4\nsource /etc/profile\nmodule purge\n# module load old\nml intel/2019u5\nexport OMP_NUM_THREADS=1\ncd x\nmpirun -np 4 vasp_std\nmodule load after\n'),
    ['source /etc/profile', 'module purge', 'ml intel/2019u5', 'export OMP_NUM_THREADS=1']);
  const out = ['@@ENV', 'Loading vasp-5.3.5', '@@CHECK', '@@MISS vasp_std', '@@HAS mpirun /share/apps/intel/2018u4/bin/mpirun', '@@CMDS', 'vasp', 'vasp-gamma', 'vasp-soc', 'vasp-vtst', 'vaspkit',
    '@@ALT', '/share/home/u/software/vasp.5.4.4/bin/vasp_gam', '/share/home/u/software/vasp.5.4.4/bin/vasp_std', '/share/home/u/software/vasp.6.2.1/bin/vasp_std', '@@MODS', 'vasp-5.3.5', 'vasp/6.4.1(D)'].join('\n');
  const e = parseEnvCheck(out);
  assert.deepEqual(e.missing, ['vasp_std']); assert.equal(e.has.mpirun, '/share/apps/intel/2018u4/bin/mpirun');
  assert.deepEqual(e.mods, ['vasp-5.3.5', 'vasp/6.4.1']); assert.deepEqual(e.envOut, ['Loading vasp-5.3.5']);
  const c = exeCandidates('vasp_std', e);
  assert.equal(c.recommended, 'vasp');
  assert.deepEqual(c.list.map(x => x.name), ['vasp', 'vasp-vtst', 'vasp-gamma', 'vasp-soc']);
  assert.equal(c.list[0].role, '标准版'); assert.equal(c.list[2].role, 'Γ 点专用版');
  assert.deepEqual(c.alts.map(x => x.name), ['/share/home/u/software/vasp.5.4.4/bin/vasp_std', '/share/home/u/software/vasp.6.2.1/bin/vasp_std']);
  assert.equal(exeCandidates('vasp_gam', e).recommended, 'vasp-gamma');
  assert.equal(exeCandidates('vasp_ncl', e).recommended, 'vasp-soc');
});

test('在 bash 里实际运行程序检查脚本（模拟 module：source 一个改 PATH 的环境脚本）', { skip: noBash }, () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qf-env-')));
  const bin = path.join(home, 'apps', 'vasp535', 'bin'); fs.mkdirSync(bin, { recursive: true });
  for (const n of ['vasp', 'vasp-gamma']) { fs.writeFileSync(path.join(bin, n), '#!/bin/bash\n'); fs.chmodSync(path.join(bin, n), 0o755); }
  fs.writeFileSync(path.join(home, 'apps', 'vasp535', 'env.sh'), `export PATH=${bin}:$PATH\necho "vasp 5.3.5 loaded"\n`);
  const alt = path.join(home, 'software', 'vasp.5.4.4', 'bin'); fs.mkdirSync(alt, { recursive: true });
  fs.writeFileSync(path.join(alt, 'vasp_std'), '#!/bin/bash\n'); fs.chmodSync(path.join(alt, 'vasp_std'), 0o755);
  const script = USER_SCRIPT.replace('module load vasp-5.3.5', 'source ~/apps/vasp535/env.sh');
  const r = spawnSync('bash', ['-c', envCheckScript(envLinesOf(script), ['vasp_std', 'mpirun'])], { cwd: home, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home }, timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const e = parseEnvCheck(r.stdout);
  assert.ok(e.missing.includes('vasp_std'));
  assert.deepEqual(e.envOut, ['vasp 5.3.5 loaded']);
  const c = exeCandidates('vasp_std', e);
  assert.equal(c.recommended, 'vasp');
  assert.deepEqual(c.alts.map(x => x.name), [path.join(alt, 'vasp_std')]);
});

test('作业失败诊断：用户的 execvp 报错（48 个进程）、module、运行库、POTCAR、进程数、退出码', () => {
  const user = ['@@LS', 'C2H4O4_aimd-21088743.err', 'C2H4O4_aimd-21088743.out', 'C2H4O4_aimd.sh', 'INCAR', 'KPOINTS', 'POSCAR', 'POTCAR', 'vasp.out',
    '@@F C2H4O4_aimd-21088743.out', 'Sender: LSF System', 'Exited with exit code 255.', 'QF_DONE 255',
    '@@F vasp.out', ...Array.from({ length: 48 }, () => '[proxy:0:0@c01n05] HYDU_create_process (../../utils/launch/launch.c:825): execvp error on file vasp_std (No such file or directory)'), '@@COUNT 48'].join('\n');
  const d = diagnoseFailure(user);
  assert.equal(d.code, 'exe'); assert.equal(d.title, '找不到程序 vasp_std'); assert.equal(d.exit, 255); assert.equal(d.count, 48);
  assert.match(d.fix, /vasp、vasp-gamma/);
  assert.equal(diagnoseFailure('/var/spool/job.sh: line 12: mpirun: command not found\nQF_DONE 127').title, '找不到 MPI 启动命令 mpirun');
  assert.equal(diagnoseFailure("ModuleCmd_Load.c(213):ERROR:105: Unable to locate a modulefile for 'vasp/6.9'\nQF_DONE 127").title, 'module 加载失败：vasp/6.9');
  assert.equal(diagnoseFailure('Lmod has detected the following error:  The following module(s) are unknown: "vasp/9"').code, 'module');
  assert.equal(diagnoseFailure('vasp_std: error while loading shared libraries: libmkl_intel_lp64.so: cannot open shared object file: No such file or directory').title, '缺少运行库 libmkl_intel_lp64.so');
  assert.equal(diagnoseFailure('There are not enough slots available in the system to satisfy the 48 slots').code, 'slots');
  assert.equal(diagnoseFailure('POTCAR not found\nQF_DONE 1').code, 'potcar');
  assert.equal(diagnoseFailure('TERM_RUNLIMIT: job killed after reaching LSF run time limit.').code, 'time');
  assert.equal(diagnoseFailure('forrtl: severe (174): SIGSEGV, segmentation fault occurred').code, 'crash');
  assert.deepEqual(diagnoseFailure('some output\nQF_DONE 3'), { code: 'exit', title: '程序异常退出（退出码 3）', fix: '看 vasp.out（或主日志）和调度系统输出文件末尾的报错', exit: 3, count: null, files: [] });
  assert.equal(diagnoseFailure('all good\nQF_DONE 0'), null);
  assert.match(failureProbeCommand({ id: '21088743', remoteDir: '/w/d', software: 'vasp', mainLog: 'OUTCAR' }), /\*21088743\*\.out/);
});

test('巡检：程序已退出（QF_DONE 非零）时直接判为出错并说明原因，而不是“程序可能刚启动”', () => {
  const raw = ['@@NOW 1765000000', '@@STAT 2900 1765000000 vasp.out', '@@JOB', '#BSUB -n 24', '#BSUB -W 72:00',
    '@@SCHED C2H4O4_aimd-21088743.out', 'Exited with exit code 255.', 'QF_DONE 255',
    '@@VERR', 'execvp error on file vasp_std (No such file or directory)', '@@TAIL', 'execvp error on file vasp_std (No such file or directory)'].join('\n');
  const R = patrolReport({ id: '21088743', software: 'vasp', mainLog: 'OUTCAR', remoteDir: '/w', script: 'C2H4O4_aimd.sh', elapsed: '13 second(s)' }, raw, { now: 1765000000000 });
  assert.equal(R.kind, 'error');
  assert.match(R.stage, /程序已退出（退出码 255）：找不到程序 vasp_std/);
  assert.ok(R.alerts.some(a => a.level === 'error' && /找不到程序 vasp_std/.test(a.msg)));
});
