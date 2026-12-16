// 运行中巡检：用真实 bash 在临时目录上执行巡检命令（与超算上执行的完全相同），检查“到哪一步 + 提醒”
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { patrolCommand, patrolReport, elapsedSeconds, walltimeSeconds, parsePatrolOutput } from '../src/core/patrol.js';

// 下面标了 { skip: WIN } 的测试要用 bash 模拟 Linux 超算（假程序、chmod、Linux 路径），Windows 上跳过；Ubuntu 上的 CI 会完整运行
const WIN = process.platform === 'win32' ? '需要 Linux bash 模拟超算，Windows 上跳过' : false;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qf-patrol-'));
const run = (j) => execFileSync('bash', ['-c', patrolCommand(j)], { encoding: 'utf8' });
const write = (dir, files) => { for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t); };
const ago = (dir, name, sec) => { const t = new Date(Date.now() - sec * 1000); fs.utimesSync(path.join(dir, name), t, t); };

const gHead = (route) => ` Entering Gaussian System, Link 0=g16\n ----------------------------------------------------------------------\n ${route}\n ----------------------------------------------------------------------\n 1/14=-1,18=20,19=15,26=3,38=1/1,3;\n`;
const conv = (f, ok = 'NO') => ` Item               Value     Threshold  Converged?\n Maximum Force            ${f.toFixed(6)}     0.000450     ${ok}\n RMS     Force            ${(f / 3).toFixed(6)}     0.000300     ${ok}\n Maximum Displacement     ${(f * 4).toFixed(6)}     0.001800     NO\n RMS     Displacement     ${(f * 2).toFixed(6)}     0.001200     NO\n`;
function gOpt(n, { max = 100, energies = null, forces = null, link = 'l502' } = {}) {
  let s = gHead('#p B3LYP/def2SVP Opt Freq');
  for (let k = 1; k <= n; k++) {
    s += ` (Enter /opt/g16/l502.exe)\n Cycle   1  Pass 1  IDiag  1:\n SCF Done:  E(RB3LYP) =  ${(energies ? energies[k - 1] : -230.1 - k * 1e-3).toFixed(10)}     A.U. after   12 cycles\n`;
    s += conv(forces ? forces[k - 1] : 0.05 / k);
    s += ` (Enter /opt/g16/l103.exe)\n Step number  ${k} out of a maximum of  ${max}\n`;
  }
  s += ` (Enter /opt/g16/${link}.exe)\n Cycle   1  Pass 1  IDiag  1:\n Cycle   2  Pass 1  IDiag  1:\n`;
  return s;
}

test('时间解析：Slurm / PBS / LSF 的已用时间和时长上限', () => {
  assert.equal(elapsedSeconds('1-02:03:04'), 93784);
  assert.equal(elapsedSeconds('02:03:04'), 7384);
  assert.equal(elapsedSeconds('3:04'), 184);
  assert.equal(elapsedSeconds('4521 s'), 4521);
  assert.equal(elapsedSeconds(''), null);
  assert.equal(walltimeSeconds('2-00:00:00'), 172800);
  assert.equal(walltimeSeconds('72:00:00'), 259200);
  assert.equal(walltimeSeconds('72:00', 'lsf'), 259200);
  assert.equal(walltimeSeconds('90'), 5400);
});

test('巡检命令只读：不含 POTCAR、不写文件、不删除', () => {
  for (const software of ['gaussian', 'vasp', 'xtb', 'multiwfn']) {
    const c = patrolCommand({ id: '123', software, remoteDir: "/home/u/calc/a b'c", mainLog: software === 'vasp' ? 'OUTCAR' : 'job.log' });
    assert.ok(!/POTCAR/i.test(c), software);
    assert.ok(!/\b(rm|mv|cp|chmod|sed -i|touch|tee|truncate|qdel|scancel|bkill)\b/.test(c), software);
    assert.ok(!/(^|[^2&])>\s*[^&]/.test(c.replace(/2>\/dev\/null/g, '').replace(/'[^']*'/g, "''")), '没有输出重定向：' + software);
  }
});

test('Gaussian：几何优化进行中，给出步数、收敛判据与时长提醒', { skip: WIN }, () => {
  const d = tmp();
  write(d, { 'job.log': gOpt(12), 'job.sh': '#!/bin/bash\n#SBATCH -J h2o\n#SBATCH -t 02:00:00\n' });
  const j = { id: '4242', software: 'gaussian', remoteDir: d, mainLog: 'job.log', elapsed: '01:50:00', scheduler: 'slurm', state: 'running' };
  const R = patrolReport(j, run(j), { intervalMin: 10 });
  assert.equal(R.kind, 'opt');
  assert.match(R.stage, /第 1\/2 个子任务/);
  assert.match(R.stage, /几何优化第 12 步（上限 100）/);
  assert.match(R.stage, /收敛判据 0\/4/);
  assert.ok(R.metrics.some(([k, v]) => k === '当前 SCF 迭代' && /2 次/.test(v)));
  assert.ok(R.metrics.some(([k, v]) => k === '当前程序段' && /l502/.test(v)));
  assert.ok(R.alerts.some(a => a.key === 'walltime-90' && a.level === 'warn'));
  assert.ok(!R.alerts.some(a => a.key === 'stale'));
  assert.ok(R.series.y.length === 12);
});

test('Gaussian：振荡、接近最大步数', { skip: WIN }, () => {
  const d = tmp();
  const e = Array.from({ length: 20 }, (_, k) => -230.1 + (k % 2 ? 2e-5 : -2e-5));
  const f = Array.from({ length: 20 }, (_, k) => 0.002 + (k % 2) * 1e-4);
  write(d, { 'job.log': gOpt(20, { max: 24, energies: e, forces: f }) });
  const j = { id: '1', software: 'gaussian', remoteDir: d, mainLog: 'job.log', state: 'running' };
  const R = patrolReport(j, run(j));
  const keys = R.alerts.map(a => a.key);
  assert.ok(keys.includes('g-osc'), keys.join(','));
  assert.ok(keys.includes('g-maxstep'), keys.join(','));
});

test('Gaussian：Opt Freq 的第二步频率计算，长时间不输出时只做提示', { skip: WIN }, () => {
  const d = tmp();
  const log = gOpt(5) + conv(0.0001, 'YES') + ' Optimization completed.\n Normal termination of Gaussian 16 at Mon Dec 14.\n Link1:  Proceeding to internal job step number  2.\n' + gHead('#P Geom=AllCheck Guess=TCheck SCRF=Check GenChk RB3LYP/def2SVP Freq') + ' SCF Done:  E(RB3LYP) =  -230.1100000000     A.U. after    1 cycles\n (Enter /opt/g16/l1002.exe)\n';
  write(d, { 'job.log': log });
  ago(d, 'job.log', 3 * 3600);
  const j = { id: '2', software: 'gaussian', remoteDir: d, mainLog: 'job.log', state: 'running' };
  const R = patrolReport(j, run(j));
  assert.equal(R.kind, 'freq');
  assert.match(R.stage, /第 2\/2 个子任务 · 频率计算中 · l1002/);
  const st = R.alerts.find(a => a.key === 'stale');
  assert.ok(st && st.level === 'info', '频率（CPHF）阶段长时间不输出只是提示');
});

test('Gaussian：报错终止 → 错误提醒并给出处理建议', { skip: WIN }, () => {
  const d = tmp();
  write(d, { 'job.log': gHead('#p B3LYP/6-31G(d) SP') + fs.readFileSync(new URL('./fixtures/scf_fail.log', import.meta.url), 'utf8') });
  const j = { id: '3', software: 'gaussian', remoteDir: d, mainLog: 'job.log', state: 'running' };
  const R = patrolReport(j, run(j));
  assert.equal(R.kind, 'error');
  assert.ok(R.alerts.some(a => a.level === 'error' && /SCF 不收敛/.test(a.msg)), JSON.stringify(R.alerts));
});

const oszIon = (n, ne, e0) => Array.from({ length: ne }, (_, k) => `DAV:  ${k + 1}    -0.12E+03   -0.1E-03   -0.1E-03   880   0.1E-01`).join('\n') + `\n   ${n} F= -.1${e0}E+03 E0= -.1${e0}E+03  d E =-.1E-02  mag=     2.0001\n`;
test('VASP：结构弛豫——离子步、受力（扣除固定原子）、NELM 未收敛', { skip: WIN }, () => {
  const d = tmp();
  let osz = '       N       E                     dE             d eps       ncg     rms          rms(c)\n';
  [12, 40, 15, 13, 11].forEach((ne, k) => { osz += oszIon(k + 1, ne, 2345 - k); });
  osz += 'DAV:   1    -0.12E+03   -0.1E-03   -0.1E-03   880   0.1E-01\nDAV:   2    -0.12E+03   -0.1E-03   -0.1E-03   880   0.1E-01\n';
  const forceBlock = (fs3) => ` POSITION                                       TOTAL-FORCE (eV/Angst)\n -----------------------------------------------------------------------------------\n${fs3.map(f => `      0.00000      0.00000      0.00000        ${f.join('      ')}`).join('\n')}\n -----------------------------------------------------------------------------------\n    total drift:                                0.000000      0.000000      0.000000\n`;
  const outcar = ' vasp.6.3.0\n   number of dos      NEDOS =    301   number of ions     NIONS =      3\n' + forceBlock([[0.5, 0, 0], [0.1, 0.1, 0], [0, 0, 0.3]]) + '      LOOP+:  cpu time    100.00: real time    120.00\n' + forceBlock([[2.0, 0, 0], [0.05, 0.02, 0], [0, 0, 0.08]]) + '      LOOP+:  cpu time    100.00: real time    180.00\n';
  const poscar = 'slab\n1.0\n5 0 0\n0 5 0\n0 0 20\nPt O\n1 2\nSelective dynamics\nDirect\n0 0 0 F F F\n0.5 0.5 0.1 T T T\n0.5 0.5 0.2 T T T\n';
  write(d, { OSZICAR: osz, OUTCAR: outcar, POSCAR: poscar, INCAR: 'SYSTEM = slab\nNSW = 6\nIBRION = 2\nEDIFFG = -0.02\nNELM = 40 # max\nISPIN = 2\n', 'vasp.out': ' running on 4 total cores\n' });
  const j = { id: '9', software: 'vasp', remoteDir: d, mainLog: 'OUTCAR', state: 'running' };
  const R = patrolReport(j, run(j));
  assert.equal(R.kind, 'relax');
  assert.match(R.stage, /结构优化第 6 个离子步（NSW=6）/);
  assert.match(R.stage, /最大受力 0\.080 eV\/Å（目标 0\.02）/, '固定的 Pt 原子受力 2.0 不计入');
  assert.match(R.stage, /本步第 2 个电子步/);
  assert.ok(R.alerts.some(a => a.key === 'v-nelm' && /第 2 个离子步/.test(a.msg)));
  assert.ok(R.alerts.some(a => a.key === 'v-nsw-2'));
  assert.ok(R.metrics.some(([k, v]) => k === '每个离子步耗时' && /2 分钟|150 秒/.test(v)));
  assert.ok(R.metrics.some(([k]) => k === '总磁矩'));
});

test('VASP：AIMD——进度、温度、按速度估算剩余时间与时长不足提醒', { skip: WIN }, () => {
  const d = tmp();
  let osz = '';
  for (let n = 1; n <= 200; n++) osz += `DAV:   1    -0.12E+03   -0.1E-03   -0.1E-03   880   0.1E-01\n   ${n} T=   ${(300 + (n % 7)).toFixed(0)}. E= -.10E+03 F= -.11E+03 E0= -.11E+03  EK= 0.1E+01 SP= 0.0E+00 SK= 0.0E+00\n`;
  write(d, { OSZICAR: osz, OUTCAR: ' NIONS =      3\n', INCAR: 'IBRION = 0\nNSW = 5000\nTEBEG = 300\nPOTIM = 1\n', 'job.sh': '#!/bin/bash\n#BSUB -W 10:00\n#BSUB -J md\n' });
  const j = { id: '77', software: 'vasp', remoteDir: d, mainLog: 'OUTCAR', state: 'running', elapsed: '3600 second(s)', scheduler: 'lsf' };
  const now = Date.now();
  const R = patrolReport(j, run(j), { now, hist: [{ t: now - 3600e3, n: 100, kind: 'md' }] });   // 1 小时 100 步
  assert.equal(R.kind, 'md');
  assert.match(R.stage, /分子动力学第 200\/5000 步 · T = \d+ K（设定 300 K）/);
  assert.ok(Math.abs(R.progress - 0.04) < 1e-9);
  assert.ok(R.eta > 47 * 3600 && R.eta < 49 * 3600, String(R.eta));
  assert.ok(R.alerts.some(a => a.key === 'eta-wall'), '剩余 9 小时不够跑完 4800 步');
  assert.ok(!R.alerts.some(a => a.key === 'v-md-T'));
});

test('通用：日志长时间未更新、调度系统输出里的内存超限、主日志还没生成', { skip: WIN }, () => {
  const d = tmp();
  write(d, { 'job.log': gOpt(3), 'h2o-555.err': 'slurmstepd: error: Detected 1 oom-kill event(s) in StepId=555.batch.\n' });
  ago(d, 'job.log', 2 * 3600);
  const j = { id: '555', software: 'gaussian', remoteDir: d, mainLog: 'job.log', state: 'running' };
  const R = patrolReport(j, run(j), { intervalMin: 10 });
  assert.ok(R.alerts.some(a => a.key === 'stale' && a.level === 'warn' && /2 小时/.test(a.msg)));
  assert.ok(R.alerts.some(a => a.level === 'error' && /内存不足/.test(a.msg)));
  assert.equal(R.alerts[0].level, 'error', '错误排在最前面');
  const d2 = tmp();
  const j2 = { id: '556', software: 'gaussian', remoteDir: d2, mainLog: 'job.log', state: 'running', elapsed: '00:30:00' };
  const R2 = patrolReport(j2, run(j2));
  assert.equal(R2.kind, 'starting');
  assert.ok(R2.alerts.some(a => a.key === 'nolog'));
  const R3 = patrolReport({ ...j2, remoteDir: path.join(d2, 'nope') }, run({ ...j2, remoteDir: path.join(d2, 'nope') }));
  assert.equal(R3.kind, 'nodir');
  assert.equal(parsePatrolOutput('@@NOW 5\n@@STAT 10 20 a b.log\n').stat['a b.log'].mtime, 20);
});

test('xTB / CREST：优化步与构象搜索阶段', { skip: WIN }, () => {
  const d = tmp();
  write(d, { 'xtb.out': ' ........................................................................\n .............................. CYCLE    1 ..............................\n          | TOTAL ENERGY               -5.070000000000 Eh   |\n .............................. CYCLE    2 ..............................\n          | TOTAL ENERGY               -5.070544440612 Eh   |\n' });
  const j = { id: '5', software: 'xtb', remoteDir: d, mainLog: 'xtb.out', state: 'running' };
  const R = patrolReport(j, run(j));
  assert.equal(R.kind, 'opt'); assert.match(R.stage, /第 2 步/);
  write(d, { 'crest.out': '       C R E S T\n Starting Meta-Dynamics (MTD) simulations\n *MTD   1 completed*\n *MTD   2 completed*\n' });
  const R2 = patrolReport({ ...j, mainLog: 'crest.out' }, run({ ...j, mainLog: 'crest.out' }));
  assert.equal(R2.kind, 'crest'); assert.match(R2.stage, /已完成 2 段元动力学/);
});
