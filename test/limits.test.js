// 提交被拒（核数超过上限等）的识别、队列限制查询与解析、核数建议、作业脚本改写
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isCoreLimitError, explainSubmitError, limitsProbeScript, parseLimits, suggestCores, totalCap, setScriptCores, capGaussianNproc } from '../src/core/limits.js';
import { vaspScript, gaussianScript, readJobScript } from '../src/core/scheduler.js';
import { makeFakeCluster } from './mock-sshd.js';

const noBash = process.platform === 'win32' || spawnSync('bash', ['-c', 'true']).status !== 0;
const LSF = { scheduler: 'lsf', partition: 'normal', coresPerNode: 40, nodes: 1, walltime: '24:00:00', modules: { vasp: '' } };

test('识别“核数超过上限”：用户实际遇到的 LSF 报错，以及 Slurm / PBS 的同类报错', () => {
  assert.ok(isCoreLimitError('Too many tasks requested. Job not submitted.'));
  assert.ok(isCoreLimitError('Too many processors requested. Job not submitted.'));
  assert.ok(isCoreLimitError('sbatch: error: Batch job submission failed: Requested node configuration is not available'));
  assert.ok(isCoreLimitError('sbatch: error: More processors requested than permitted'));
  assert.ok(isCoreLimitError('qsub: Job exceeds queue resource limits MSG=cannot satisfy queue max ncpus requirement'));
  assert.ok(!isCoreLimitError('Job <7101> is submitted to queue <normal>.'));
  assert.ok(!isCoreLimitError(''));
});

test('常见提交错误翻译成中文说明与处理办法', () => {
  const c = explainSubmitError('lsf', 'Too many tasks requested. Job not submitted.');
  assert.equal(c.kind, 'cores'); assert.match(c.fix, /bqueues -l 队列名/);
  assert.equal(explainSubmitError('lsf', 'gpu: No such queue. Job not submitted.').kind, 'queue');
  assert.equal(explainSubmitError('slurm', 'sbatch: error: invalid partition specified: cpu2\nsbatch: error: Batch job submission failed: Invalid partition name specified').kind, 'queue');
  assert.equal(explainSubmitError('lsf', 'User cannot use the queue. Job not submitted.').kind, 'access');
  assert.equal(explainSubmitError('slurm', 'sbatch: error: Batch job submission failed: Requested time limit is invalid (missing or exceeds some limit)').kind, 'time');
  assert.equal(explainSubmitError('lsf', 'MEMLIMIT: The value is greater than the queue limit').kind, 'memory');
  assert.equal(explainSubmitError('lsf', 'something else entirely'), null);
});

test('解析 LSF 队列限制：TASKLIMIT 取最大值、JL/U、bhosts 每节点核数（排除不可用节点）、可用队列', () => {
  const out = [
    '##QUEUE normal',
    '##BQL',
    'QUEUE: normal', '  -- default queue', '',
    'PARAMETERS/STATISTICS',
    'PRIO NICE STATUS          MAX JL/U JL/P JL/H NJOBS  PEND   RUN SSUSP USUSP  RSV PJOBS',
    ' 30   20  Open:Active       -   64    -    -     0     0     0     0     0    0     0',
    '', ' TASKLIMIT', ' 1  4  56', '', 'USERS: all', 'HOSTS:  hg_cpu/',
    '##BHOSTS',
    'HOST_NAME          STATUS       JL/U    MAX  NJOBS    RUN  SSUSP  USUSP    RSV',
    'c01n01             ok              -     28      0      0      0      0      0',
    'c01n02             closed_Full     -     28     28     28      0      0      0',
    'c01n03             ok              -     28      0      0      0      0      0',
    'fat01              unavail         -     96      0      0      0      0      0',
    '##QUEUES',
    'normal           30  Open:Active       -    -    -    -     0     0     0     0',
    'short            40  Open:Active       -    -    -    -     0     0     0     0',
    'old              10  Closed:Inact      -    -    -    -     0     0     0     0',
  ].join('\n');
  const l = parseLimits('lsf', out);
  assert.equal(l.queue, 'normal');
  assert.equal(l.taskMax, 56);
  assert.equal(l.userMax, 64);
  assert.equal(l.queueMax, null);
  assert.equal(l.hostSlots, 28); assert.equal(l.hostSlotsMax, 28); assert.equal(l.hostCount, 3);
  assert.deepEqual(l.queues, ['normal', 'short']);
  assert.equal(totalCap(l), 56);
  // PROCLIMIT（老版本 LSF）只有一个数
  assert.equal(parseLimits('lsf', '##QUEUE q\n##BQL\n PROCLIMIT\n 24\n').taskMax, 24);
});

test('解析 Slurm 分区与 PBS 队列限制', () => {
  const s = parseLimits('slurm', '##QUEUE cpu\n##SINFO\n64|10|7-00:00:00|up\n64|2|7-00:00:00|up\n##SPART\nMaxNodes=2\nMaxCPUsPerNode=UNLIMITED\nTotalCPUs=768\n##QUEUES\ncpu*|up\ngpu|up\ndebug|down\n');
  assert.equal(s.hostSlots, 64); assert.equal(s.hostCount, 12); assert.equal(s.maxNodes, 2); assert.equal(s.taskMax, 128);
  assert.deepEqual(s.queues, ['cpu', 'gpu']);
  const p = parseLimits('pbs', '##QUEUE batch\n##PBSQ\n    resources_max.ncpus = 48\n    resources_max.nodes = 2\n##QUEUES\nbatch 0 0 yes yes\n');
  assert.equal(p.taskMax, 48); assert.equal(p.maxNodes, 2);
});

test('核数建议：不超过队列上限和节点实际核数，优先单节点；什么都查不到时降一档', () => {
  // 用户的情况：lshosts 报 40 核，但队列每个作业最多 28 核
  assert.deepEqual(suggestCores({ taskMax: 28, hostSlots: 40, hostSlotsMax: 40, hostCount: 2 }, { nodes: 1, cores: 40 }), { nodes: 1, cores: 28, total: 28, known: true });
  // 节点实际只有 32 个槽（超线程把 ncpus 算成了 64）
  assert.deepEqual(suggestCores({ hostSlots: 32, hostSlotsMax: 32, hostCount: 10 }, { nodes: 1, cores: 64 }), { nodes: 1, cores: 32, total: 32, known: true });
  // 2 × 32 超过 48 → 1 × 32
  assert.deepEqual(suggestCores({ taskMax: 48, hostSlotsMax: 32, hostCount: 10 }, { nodes: 2, cores: 32 }), { nodes: 1, cores: 32, total: 32, known: true });
  // 4 × 24 超过 72 → 3 × 24
  assert.deepEqual(suggestCores({ taskMax: 72, hostSlotsMax: 24, hostCount: 10 }, { nodes: 4, cores: 24 }), { nodes: 3, cores: 24, total: 72, known: true });
  // 查不到任何限制
  assert.deepEqual(suggestCores({}, { nodes: 1, cores: 40 }), { nodes: 1, cores: 36, total: 36, known: false });
  assert.deepEqual(suggestCores({}, { nodes: 2, cores: 32 }), { nodes: 1, cores: 32, total: 32, known: false });
});

test('改写作业脚本核数：LSF 的 -n / ptile 与 mpirun -np 一起改，其余内容不变', () => {
  const s = vaspScript({ ...LSF, potcarRoot: '/x' }, { name: 'C2H4O4_aimd', potcarCmd: 'cat /x/O/POTCAR > POTCAR' });
  assert.match(s, /#BSUB -n 40\n#BSUB -R "span\[ptile=40\]"/); assert.match(s, /mpirun -np 40 vasp_std/);
  const t = setScriptCores(s, { nodes: 1, cores: 28 });
  assert.match(t, /^#BSUB -n 28$/m); assert.match(t, /^#BSUB -R "span\[ptile=28\]"$/m); assert.match(t, /^mpirun -np 28 vasp_std > vasp\.out 2>&1$/m);
  assert.equal(t.replace(/28/g, '40'), s);
  const r = readJobScript(t); assert.equal(r.cores, 28); assert.equal(r.nodes, 1);
  // 换队列
  assert.match(setScriptCores(s, { nodes: 1, cores: 28, queue: 'short' }), /^#BSUB -q short$/m);
  // 两节点
  const u = setScriptCores(s, { nodes: 2, cores: 24 });
  assert.match(u, /^#BSUB -n 48$/m); assert.match(u, /span\[ptile=24\]/); assert.match(u, /mpirun -np 48 /);
  // Slurm 与自定义 mpirun 命令（mpiexec.hydra -n）
  const sl = vaspScript({ scheduler: 'slurm', partition: 'cpu', coresPerNode: 64, nodes: 2, exe: { mpirun: 'mpiexec.hydra', vasp_std: 'vasp_std' }, modules: { vasp: '' } }, { name: 'x' }).replace('mpiexec.hydra -np', 'mpiexec.hydra -n');
  const sl2 = setScriptCores(sl, { nodes: 1, cores: 32 });
  assert.match(sl2, /^#SBATCH -N 1$/m); assert.match(sl2, /^#SBATCH --ntasks-per-node=32$/m); assert.match(sl2, /mpiexec\.hydra -n 32 vasp_std/);
  // Gaussian（单节点多线程）
  const g = setScriptCores(gaussianScript(LSF, { input: 'a.gjf' }), { nodes: 1, cores: 16 });
  assert.match(g, /^#BSUB -n 16$/m); assert.match(g, /span\[ptile=16\]/);
});

test('Gaussian %nprocshared 超过新核数时一并调小', () => {
  assert.equal(capGaussianNproc('%nprocshared=40\n%mem=80GB\n#p opt\n', 28), '%nprocshared=28\n%mem=80GB\n#p opt\n');
  assert.equal(capGaussianNproc('%NProc=16\n#p opt\n', 28), '%NProc=16\n#p opt\n');
  assert.equal(capGaussianNproc('#p opt\n', 28), '#p opt\n');
});

test('在 bash 里实际运行查询脚本（模拟 LSF：TASKLIMIT 28、每节点 32 槽、一个节点不可用），并确认 bsub 会拒收超限作业', { skip: noBash }, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qf-lim-')));
  const cl = makeFakeCluster(root, { scheduler: 'lsf' });
  fs.writeFileSync(path.join(root, 'lsf_tasklimit'), '28');
  fs.writeFileSync(path.join(root, 'lsf_hostslots'), '32');
  const env = { PATH: `${cl.bin}:${process.env.PATH}`, HOME: cl.home };
  const run = (s) => spawnSync('bash', ['-c', s], { cwd: cl.home, encoding: 'utf8', env, timeout: 60000 });
  const r = run(limitsProbeScript('lsf', ''));
  assert.equal(r.status, 0, r.stderr);
  const l = parseLimits('lsf', r.stdout);
  assert.equal(l.queue, 'normal');        // 没指定队列 → 用 bparams 里的默认队列
  assert.equal(l.taskMax, 28); assert.equal(l.hostSlots, 32); assert.equal(l.hostCount, 2);
  assert.deepEqual(l.queues, ['normal', 'short']);
  assert.deepEqual(suggestCores(l, { nodes: 1, cores: 40 }), { nodes: 1, cores: 28, total: 28, known: true });
  // 指定队列名（带特殊字符也能正确转义）
  assert.equal(parseLimits('lsf', run(limitsProbeScript('lsf', "short")).stdout).queue, 'short');
  // bsub：40 核被拒，28 核通过
  const s40 = vaspScript(LSF, { name: 't40' }).replace(/mpirun[^\n]*/, 'echo run');
  fs.writeFileSync(path.join(cl.home, 'j40.sh'), s40);
  fs.writeFileSync(path.join(cl.home, 'j28.sh'), setScriptCores(s40, { nodes: 1, cores: 28 }));
  const b40 = run('bsub < j40.sh');
  assert.match(b40.stderr, /Too many tasks requested/); assert.ok(isCoreLimitError(b40.stdout + b40.stderr));
  assert.match(run('bsub < j28.sh').stdout, /Job <\d+> is submitted/);
});
