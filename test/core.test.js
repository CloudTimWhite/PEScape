import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../src/core/structure.js';
import * as G from '../src/core/gaussian.js';
import * as V from '../src/core/vasp.js';
import * as X from '../src/core/xtb.js';
import * as M from '../src/core/multiwfn.js';
import * as Q from '../src/core/scheduler.js';
import { analyzeFile, detectKind } from '../src/core/analyze.js';

const fx = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');

test('XYZ 读写往返', () => {
  const s = S.parseXYZ(fx('water.xyz'));
  assert.equal(s.atoms.length, 3);
  assert.equal(S.formula(s), 'H2O');
  const back = S.parseXYZ(S.writeXYZ(s));
  assert.ok(Math.abs(back.atoms[1].y - 0.7572) < 1e-6);
  assert.equal(S.bonds(s).length, 2);
});

test('POSCAR 解析、表面识别、固定底层、写回', () => {
  const s = S.parsePOSCAR(fx('POSCAR'));
  assert.equal(s.atoms.length, 8);
  assert.equal(S.detectSlab(s).isSlab, true);
  const fixed = S.fixBottom(s, { layers: 1 });
  assert.equal(fixed.nFixed, 4);
  const out = S.writePOSCAR(fixed.structure);
  assert.match(out.text, /Selective dynamics/);
  const again = S.parsePOSCAR(out.text);
  assert.equal(again.atoms.filter(a => a.fix[0]).length, 4);
  assert.ok(Math.abs(again.atoms[4].z - s.atoms[4].z) < 1e-6);
});

test('CIF 对称展开去重', () => {
  const s = S.parseCIF(fx('p1bar.cif'));
  assert.equal(s.atoms.length, 5); // Zn 在反演中心不重复；O、C 各 2 个
  const lp = S.latticeParams(s.lattice);
  assert.ok(Math.abs(lp.beta - 100) < 1e-6 && Math.abs(lp.a - 5) < 1e-9);
});

test('Gaussian 输入生成与校验', () => {
  const s = S.parseXYZ(fx('water.xyz'));
  const txt = G.buildGaussianInput(s, { method: 'B3LYP', basis: 'def2SVP', job: 'optfreq', solvent: 'Water' });
  assert.match(txt, /#p B3LYP\/def2SVP Opt Freq EmpiricalDispersion=GD3BJ SCRF=\(SMD,Solvent=Water\)/);
  assert.match(txt, /\n0 1\n/);
  const issues = G.validateGaussianInput(txt);
  assert.equal(issues.filter(i => i.level === 'error').length, 0, JSON.stringify(issues));
  // 甲基自由基写成多重度 1 → 错误
  const bad = G.validateGaussianInput(fx('ch3.gjf'));
  assert.ok(bad.some(i => i.level === 'error' && /多重度/.test(i.msg)));
  // wB97XD 不应再加 GD3BJ
  const w = G.buildGaussianInput(s, { method: 'wB97XD', basis: 'def2TZVP', job: 'sp' });
  assert.doesNotMatch(w, /EmpiricalDispersion/);
  // 重元素 + Pople 基组
  const pt = S.makeStructure([{ el: 'Pt', x: 0, y: 0, z: 0 }, { el: 'C', x: 0, y: 0, z: 1.9 }, { el: 'O', x: 0, y: 0, z: 3.05 }]);
  const iss = G.validateGaussianInput(G.buildGaussianInput(pt, { basis: '6-31G(d)', job: 'opt' }));
  assert.ok(iss.some(i => /不覆盖元素：Pt/.test(i.msg)));
});

test('Gaussian 日志解析与诊断', () => {
  const p = G.parseGaussianLog(fx('opt_freq.log'));
  assert.equal(p.normal, 2);
  assert.equal(p.scf.length, 2);
  assert.equal(p.converged, true);
  assert.equal(p.freqs.length, 3);
  assert.equal(p.nImag, 0);
  assert.ok(Math.abs(p.thermo.g + 76.40529) < 1e-6);
  assert.deepEqual(G.parseGaussianLog(fx('opt_freq.log')).ir, [70.1234, 2.3456, 45.6789]);
  const geo = S.parseGaussianLogGeometries(fx('opt_freq.log'));
  assert.equal(geo.length, 2);
  const d = G.diagnoseGaussianLog(fx('scf_fail.log'));
  assert.ok(d.issues.some(i => /SCF 不收敛/.test(i.title)));
  assert.equal(d.parsed.error.link, 'l502');
});

test('Gaussian：! 注释行（AI 标识）不影响解析与校验', () => {
  const w = S.parseXYZ(fx('water.xyz'));
  const t = G.buildGaussianInput(w, { aiGenerated: true, source: 'water.xyz', solvent: 'Water' });
  assert.match(t, /^! \[AI-generated\]/);
  const iss = G.validateGaussianInput(t);
  assert.equal(iss.filter(i => i.level === 'error').length, 0, JSON.stringify(iss));
  assert.ok(!iss.some(i => /%mem/.test(i.msg)));
  assert.equal(S.parseGJF(t).structure.atoms.length, 3);
});

test('VASP 输入生成：弛豫 / 表面 / AIMD', () => {
  const slab = S.parsePOSCAR(fx('POSCAR'));
  const r = V.buildVaspInputs(slab, { task: 'relax-fixcell', ivdw: 12, fixLayers: 1, enmaxMax: 230.283 });
  assert.match(r.files.INCAR, /ISIF\s+= 2/);
  assert.match(r.files.INCAR, /LDIPOL\s+= \.TRUE\./);
  assert.match(r.files.INCAR, /ISPIN\s+= 1/);        // Pt 默认不开自旋
  assert.doesNotMatch(r.files.INCAR, /MAGMOM/);
  const fe = S.parseXYZ('2\nLattice="2.87 0 0 0 2.87 0 0 0 2.87"\nFe 0 0 0\nFe 1.435 1.435 1.435\n');
  const rf = V.buildVaspInputs(fe, { task: 'relax' });
  assert.match(rf.files.INCAR, /ISPIN\s+= 2/);
  assert.match(rf.files.INCAR, /MAGMOM\s+= 2\*4/);
  const rs = V.buildVaspInputs(slab, { task: 'relax-fixcell', ispin: 2 });
  assert.match(rs.files.INCAR, /MAGMOM\s+= 8\*1/);
  assert.equal(r.mesh[2], 1);
  assert.match(r.files.POSCAR, /Selective dynamics/);
  assert.deepEqual(r.potcar.names, ['Pt']);
  // 先写临时文件、成功才替换：缺元素时不留下空的或不完整的 POTCAR
  assert.match(r.potcar.command, /^\{ cat .*\/Pt\/POTCAR > POTCAR\.qf\.tmp && mv -f POTCAR\.qf\.tmp POTCAR; \} \|\| \{ rm -f POTCAR\.qf\.tmp; false; \}$/);
  const iss = V.validateVaspInputs(r.files, { enmaxMax: 230.283 });
  assert.equal(iss.filter(i => i.level === 'error').length, 0, JSON.stringify(iss));
  const md = V.buildVaspInputs(slab, { task: 'aimd', aimd: { temperature: 500, steps: 2000 } });
  assert.match(md.files.INCAR, /IBRION\s+= 0/);
  assert.match(md.files.INCAR, /TEBEG\s+= 500/);
  assert.match(md.files.INCAR, /MDALGO\s+= 2/);
  // 低 ENCUT 报错
  const low = V.validateVaspInputs({ ...r.files, INCAR: r.files.INCAR.replace(/ENCUT\s+= \d+/, 'ENCUT     = 200') }, { enmaxMax: 400 });
  assert.ok(low.some(i => i.level === 'error' && /ENCUT/.test(i.msg)));
  // MAGMOM 个数不对
  const mm = V.validateVaspInputs({ ...rs.files, INCAR: rs.files.INCAR.replace(/MAGMOM\s+= .*/, 'MAGMOM = 3*1') });
  assert.ok(mm.some(i => /MAGMOM 有 3 个值/.test(i.msg)));
  // 表面体系变胞 → 错误
  const vc = V.validateVaspInputs({ ...r.files, INCAR: r.files.INCAR.replace(/ISIF\s+= 2/, 'ISIF = 3') });
  assert.ok(vc.some(i => i.level === 'error' && /变胞/.test(i.msg)));
});

test('VASP 结果解析与诊断', () => {
  const os = V.parseOSZICAR(fx('OSZICAR'));
  assert.equal(os.steps.length, 3);
  assert.ok(Math.abs(os.steps[2].E0 + 381.93867) < 1e-6);
  const oc = V.parseOUTCAR(fx('OUTCAR'));
  assert.equal(oc.converged, true);
  assert.equal(oc.finished, true);
  assert.equal(oc.toten.length, 2);
  assert.ok(Math.abs(oc.maxForce[1] - 0.01) < 1e-3);
  const d = V.diagnoseVasp({ outcar: 'ZBRENT: fatal error in bracketing\n' });
  assert.ok(d.issues.some(i => /ZBRENT/.test(i.title)));
  const g = V.parseEnmaxGrep('   TITEL  = PAW_PBE Pt 04Feb2005\n   ENMAX  =  230.283; ENMIN  =  172.712 eV\n   ENMAX  =  400.000; ENMIN  =  300.000 eV');
  assert.equal(g.max, 400);
});

test('xTB / CREST 命令与解析', () => {
  const s = S.parseXYZ(fx('water.xyz'));
  const j = X.buildXtbJob(s, { mode: 'opt', solvent: 'water', nproc: 4 });
  assert.match(j.command, /^xtb mol\.xyz --gfn 2 --opt normal --chrg 0 --uhf 0 --alpb water -P 4 --json > xtb\.out/);
  const c = X.buildXtbJob(s, { mode: 'crest', nproc: 8 });
  assert.match(c.command, /^crest mol\.xyz --gfn2 --chrg 0 --uhf 0 --ewin 6 --T 8/);
  assert.ok(X.validateXtbOptions(s, { charge: 0, uhf: 1 }).some(i => i.level === 'error'));
  const p = X.parseXtbOutput(fx('xtb.out'));
  assert.ok(Math.abs(p.energy + 5.070544440612) < 1e-12);
  assert.equal(p.converged, true);
  assert.equal(p.nIter, 6);
});

test('Multiwfn 配方与解析', () => {
  const j = M.buildMultiwfnJob({ recipe: 'adch', wavefunction: 'h2o.fchk', fromChk: 'h2o.chk' });
  assert.equal(j.files['mwfn_cmds.txt'], '7\n11\n1\nn\n0\nq\n');
  assert.match(j.command, /^Multiwfn h2o\.fchk -nt 8 < mwfn_cmds\.txt > multiwfn\.out/);
  const p = M.parseMultiwfnOutput(fx('multiwfn.out'));
  assert.equal(p.charges.length, 3);
  assert.ok(Math.abs(p.charges.reduce((a, c) => a + c.q, 0)) < 1e-6);
});

test('调度器脚本与状态解析', () => {
  const sc = Q.gaussianScript({ scheduler: 'slurm', partition: 'cpu64', coresPerNode: 64 }, { input: 'h2o.gjf', nproc: 32, memGB: 16 });
  assert.match(sc, /#SBATCH -p cpu64/);
  assert.match(sc, /--cpus-per-task=32/);
  assert.match(sc, /g16 < h2o\.gjf > h2o\.log/);
  const vs = Q.vaspScript({ scheduler: 'pbs', coresPerNode: 32, nodes: 2 }, { potcarCmd: 'cat a b > POTCAR' });
  assert.match(vs, /#PBS -l nodes=2:ppn=32/);
  assert.match(vs, /mpirun -np 64 vasp_std/);
  assert.equal(Q.parseSubmitOutput('slurm', 'Submitted batch job 884213'), '884213');
  assert.equal(Q.parseSubmitOutput('lsf', 'Job <123> is submitted to queue <normal>.'), '123');
  const jobs = Q.parseStatus('slurm', fx('squeue.txt'));
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].state, 'running');
  assert.equal(jobs[1].state, 'queued');
  const lsf = Q.parseStatus('lsf', 'JOBID   USER    STAT  QUEUE      FROM_HOST   EXEC_HOST   JOB_NAME   SUBMIT_TIME\n123     zhang   RUN   normal     login1      node01      h2o_opt    Dec 13 10:00');
  assert.equal(lsf[0].state, 'running');
});

test('统一分析入口', () => {
  assert.equal(detectKind('job.log', fx('opt_freq.log')), 'gaussian-log');
  assert.equal(detectKind('OSZICAR', fx('OSZICAR')), 'oszicar');
  assert.equal(detectKind('xtb.out', fx('xtb.out')), 'xtb-out');
  const a = analyzeFile('opt_freq.log', fx('opt_freq.log'));
  assert.match(a.summary, /正常结束/);
  assert.ok(a.structure && a.structure.atoms.length === 3);
  const o = analyzeFile('OUTCAR', fx('OUTCAR'), { OSZICAR: fx('OSZICAR') });
  assert.match(o.summary, /-381\.941210/);
  assert.ok(o.charts.length >= 1);
  const pc = analyzeFile('POTCAR', 'anything');
  assert.match(pc.summary, /不读取/);
});
