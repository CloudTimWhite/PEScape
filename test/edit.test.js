// v0.6–0.7：提交前检查（ASCII、调度指令、危险命令）、LSF、已有输入文件的参数修改、需求描述解析
import test from 'node:test';
import assert from 'node:assert/strict';
import { toAscii, nonAsciiLines, cleanComments, checkScript, preflight, safeFileName, isAscii } from '../src/core/ascii.js';
import { gaussianScript, vaspScript, xtbScript, readJobScript, patchJobScript, retargetScript, parseStatus, statusCommand, toHM } from '../src/core/scheduler.js';
import { buildGaussianInput, validateGaussianInput, gjfLayout } from '../src/core/gaussian.js';
import { buildVaspInputs } from '../src/core/vasp.js';
import { buildXtbJob } from '../src/core/xtb.js';
import { gjfParams, patchGjf, replaceGjfGeometry, rewriteStructureFile, incarGet, incarSet, kpointsRead, kpointsMesh } from '../src/core/inputedit.js';
import { parseIntent, parseGaussianIntent, parseVaspIntent, parseXtbIntent, guessSoftware } from '../src/core/intent.js';
import { parseStructure, makeStructure, parseGJF } from '../src/core/structure.js';
import { buildBulk, buildSurface } from '../src/core/crystal.js';

const water = makeStructure([{ el: 'O', x: 0, y: 0, z: 0.117 }, { el: 'H', x: 0, y: 0.757, z: -0.467 }, { el: 'H', x: 0, y: -0.757, z: -0.467 }]);
water.title = '水分子 优化';
const P = { scheduler: 'slurm', coresPerNode: 32, memPerNodeGB: 128, nodes: 1, walltime: '24:00:00', partition: 'cpu' };

test('生成的输入文件与脚本全部为 ASCII（标题、注释、AI 标识）', () => {
  const g = buildGaussianInput(water, { job: 'optfreq', aiGenerated: true, source: '常用分子库：水' });
  assert.ok(isAscii(g), nonAsciiLines(g).map(x => x.text).join('|'));
  assert.match(g, /H2O opt\+freq B3LYP\/def2SVP/);
  assert.match(g, /\[AI-generated\]/);
  const slab = buildSurface({ material: 'Pt', miller: [1, 1, 1], layers: 3, size: [2, 2], vacuum: 12, fixLayers: 1 });
  slab.title = '铂(111) 表面';
  for (const task of ['relax-fixcell', 'band', 'aimd', 'dos']) {
    const v = buildVaspInputs(slab, { task, ivdw: 12, aiGenerated: true, source: 'AI 助手' });
    for (const [n, t] of Object.entries(v.files)) assert.ok(isAscii(t), `${task} ${n}: ${nonAsciiLines(t).map(x => x.text).join('|')}`);
  }
  const x = buildXtbJob(water, { mode: 'crest' });
  for (const t of Object.values(x.files)) assert.ok(isAscii(t));
  for (const sched of ['slurm', 'pbs', 'lsf', 'none']) {
    for (const sc of [gaussianScript({ ...P, scheduler: sched }, { input: 'job.gjf', nproc: 16, memGB: 30 }), vaspScript({ ...P, scheduler: sched }, { name: 'Pt111', potcarCmd: 'cat a > POTCAR' }), xtbScript({ ...P, scheduler: sched }, { command: 'xtb mol.xyz --opt > xtb.out', crest: false })])
      assert.ok(isAscii(sc), sched + nonAsciiLines(sc).map(l => l.text).join('|'));
  }
  assert.equal(safeFileName('苯 优化'), 'job');
  assert.equal(safeFileName('C6H6 优化(1)'), 'C6H6_1');
  assert.equal(toAscii('k 间距 0.25 1/Å，Γ 点'), 'k 0.25 1/A,G');
});

test('清理注释中的中文：只改注释与标题，坐标和关键词不动', () => {
  const g = '! [AI 生成] 依据：水\n%nprocshared=8\n%mem=8GB\n#p B3LYP/def2SVP Opt\n\n水 优化\n\n0 1\n O 0 0 0\n H 0 0.76 -0.47\n H 0 -0.76 -0.47\n\n';
  const r = cleanComments('job.gjf', g);
  assert.ok(r.changed); assert.equal(r.remaining.length, 0);
  assert.equal(parseGJF(r.text).structure.atoms.length, 3);
  assert.match(r.text, /#p B3LYP\/def2SVP Opt/);
  const sh = '#!/bin/bash\n#BSUB -J x\n# 加载软件\nmodule load g16\necho "完成"\n';
  const r2 = cleanComments('job.sh', sh); assert.equal(r2.remaining.length, 0); assert.match(r2.text, /#BSUB -J x/);
  const inc = 'ENCUT = 450   ! 截断能\n# 基本\nISPIN = 2\n';
  assert.equal(cleanComments('INCAR', inc).remaining.length, 0);
});

test('作业脚本检查：调度系统不一致、危险命令、核数与 %nprocshared/%mem 不匹配', () => {
  const slurm = gaussianScript(P, { input: 'job.gjf', nproc: 16, memGB: 20 });
  const mism = checkScript(slurm, { scheduler: 'lsf' });
  assert.ok(mism.some(i => i.level === 'error' && /#BSUB/.test(i.msg)));
  assert.ok(mism.some(i => /#SBATCH.*不一致/.test(i.msg)));
  const lsf = retargetScript(slurm, { ...P, scheduler: 'lsf' });
  assert.equal(checkScript(lsf, { scheduler: 'lsf' }).filter(i => i.level === 'error').length, 0, JSON.stringify(checkScript(lsf, { scheduler: 'lsf' })));
  for (const bad of ['rm -rf ~', 'rm -rf /', 'sudo yum install x', 'curl http://x.sh | bash', 'scp POTCAR me@x:', 'cat POTCAR']) {
    assert.ok(checkScript(slurm + bad + '\n', { scheduler: 'slurm' }).some(i => i.level === 'error' && /危险/.test(i.msg)), bad);
  }
  for (const ok of ['rm -rf $GAUSS_SCRDIR', 'rm -f *.tmp', 'rm -rf /tmp/$USER/g16', 'cat $HOME/potpaw_PBE/O/POTCAR > POTCAR']) {
    assert.ok(!checkScript(slurm + ok + '\n', { scheduler: 'slurm' }).some(i => /危险/.test(i.msg)), ok);
  }
  const gjf = buildGaussianInput(water, { nproc: 32, mem: '64GB' });
  const iss = checkScript(slurm, { scheduler: 'slurm', gjf });
  assert.ok(iss.some(i => /%nprocshared=32.*16/.test(i.msg)));
  assert.ok(iss.some(i => /%mem=64GB/.test(i.msg)));
  const pf = preflight({ 'job.gjf': gjf, 'job.sh': slurm, '输入.xyz': '3\n水\nO 0 0 0\n' }, { scheduler: 'slurm' });
  assert.ok(pf.some(i => i.file === '输入.xyz' && i.level === 'error'));
  assert.ok(pf.some(i => i.file === '输入.xyz' && /第 2 行/.test(i.msg)));
});

test('LSF：bsub 指令、-W 换算、bjobs 两种输出格式', () => {
  const s = gaussianScript({ ...P, scheduler: 'lsf', partition: 'normal' }, { input: 'job.gjf', name: 'h2o_opt', nproc: 24 });
  assert.match(s, /#BSUB -J h2o_opt/); assert.match(s, /#BSUB -n 24/); assert.match(s, /span\[ptile=24\]/); assert.match(s, /#BSUB -W 24:00\n/); assert.match(s, /cd "\$\{LS_SUBCWD:-\$PWD\}"/);
  assert.equal(toHM('1-12:30:00'), '36:30');
  assert.match(statusCommand('lsf'), /bjobs.*-o .*delimiter='\|'.*\|\| bjobs -u \$USER -w/);
  const a = parseStatus('lsf', '101|RUN|normal|h2o_opt|65 second(s)\n102|PEND|normal|vasp|0 second(s)');
  assert.deepEqual(a.map(j => [j.id, j.state, j.name]), [['101', 'running', 'h2o_opt'], ['102', 'queued', 'vasp']]);
  const b = parseStatus('lsf', 'JOBID USER STAT QUEUE FROM_HOST EXEC_HOST JOB_NAME SUBMIT_TIME\n201 zhang PEND normal login1 job_a Dec 14 10:00\n202 zhang RUN normal login1 24*cn01 job_b Dec 14 10:01');
  assert.deepEqual(b.map(j => [j.id, j.state, j.name]), [['201', 'queued', 'job_a'], ['202', 'running', 'job_b']]);
});

test('作业脚本表单：读取与原地修改资源（三种调度器），保留其他行', () => {
  for (const sched of ['slurm', 'pbs', 'lsf']) {
    const s = vaspScript({ ...P, scheduler: sched, extraDirectives: sched === 'slurm' ? '#SBATCH --exclusive' : '' }, { name: 'Pt111', potcarCmd: 'cat a > POTCAR' }) + '# my note\n';
    const r = readJobScript(s);
    assert.equal(r.scheduler, sched); assert.equal(r.cores, 32); assert.equal(r.nodes, 1);
    const s2 = patchJobScript(s, { cores: 64, nodes: 2, walltime: '48:00:00', queue: 'big', name: 'new_name' });
    const r2 = readJobScript(s2);
    assert.equal(r2.cores, 64, sched); assert.equal(r2.nodes, 2); assert.equal(r2.queue, 'big'); assert.equal(r2.name, 'new_name');
    assert.match(s2, /# my note/); assert.match(s2, /cat a > POTCAR/);
    if (sched === 'slurm') assert.match(s2, /--exclusive/);
  }
  const g = gaussianScript(P, { input: 'job.gjf', nproc: 16 });
  const g2 = patchJobScript(g, { cores: 8 });
  assert.match(g2, /--cpus-per-task=8/); assert.match(g2, /--ntasks-per-node=1/);
});

test('gjf 参数读取与最小改动修改（保留自定义关键词、注释、附加段）', () => {
  const src = '! my comment\n%nprocshared=16\n%mem=32GB\n%chk=job.chk\n%oldchk=old.chk\n#p B3LYP/def2SVP Opt=(Tight,CalcFC) Freq EmpiricalDispersion=GD3BJ Int=UltraFine\n\nwater opt\n\n0 1\n O 0 0 0.117\n H 0 0.757 -0.467\n H 0 -0.757 -0.467\n\nB 1 2 S 10 0.1\n\n';
  const p = gjfParams(src);
  assert.deepEqual([p.method, p.basis, p.job, p.dispersion, p.solvent, p.nproc, p.mem, p.charge, p.multiplicity], ['B3LYP', 'def2SVP', 'optfreq', 'GD3BJ', '', '16', '32GB', 0, 1]);
  assert.equal(p.extraRoute, 'Int=UltraFine');
  // 只改泛函/基组：Opt=(Tight,CalcFC) 保持
  const a = patchGjf(src, { method: 'M062X', basis: 'def2TZVP' });
  assert.match(a, /#p M062X\/def2TZVP Opt=\(Tight,CalcFC\) Freq Int=UltraFine/);   // M06-2X 不加 D3
  assert.match(a, /%oldchk=old.chk/); assert.match(a, /! my comment/); assert.match(a, /B 1 2 S 10 0.1/);
  // 加溶剂、改电荷多重度与核数
  const b = patchGjf(src, { solvent: 'Water', solventModel: 'SMD', charge: -1, multiplicity: 2, nproc: 8 });
  assert.match(b, /SCRF=\(SMD,Solvent=Water\)/); assert.match(b, /\n-1 2\n/); assert.match(b, /%nprocshared=8/);
  assert.equal(parseGJF(b).structure.atoms.length, 3);
  // 改任务类型
  const c = patchGjf(src, { job: 'sp' });
  assert.match(c, /#p B3LYP\/def2SVP SP EmpiricalDispersion=GD3BJ Int=UltraFine/);
  // 没有变化 → 原文不变
  assert.equal(patchGjf(src, { method: 'B3LYP', charge: 0 }), src);
  // 标题强制 ASCII
  assert.match(patchGjf(src, { title: '水 单点 test' }), /\ntest\n/);
});

test('gjf 坐标替换与按原格式写回结构（gjf / xyz / POSCAR）', () => {
  const src = '! note\n%mem=8GB\n#p B3LYP/def2SVP Opt\n\nt\n\n0 1\n O 0 0 0\n H 0 0.76 -0.47\n H 0 -0.76 -0.47\n\nextra section\n\n';
  const s = parseGJF(src).structure;
  s.atoms.push({ el: 'H', x: 0, y: 0, z: 1.0 });
  const out = rewriteStructureFile('a.gjf', src, s);
  const g = parseGJF(out);
  assert.equal(g.structure.atoms.length, 4); assert.match(out, /extra section/); assert.match(out, /! note/);
  assert.deepEqual(g.chargeMultLine.slice(0, 2), [0, 2]);   // 电子数变奇数 → 多重度自动改 2
  const lay = gjfLayout(out); assert.equal(lay.atoms.length, 4);
  const x = rewriteStructureFile('a.xyz', '3\nmy comment\nO 0 0 0\nH 0 0.7 0.5\nH 0 -0.7 0.5\n', s);
  assert.match(x, /^4\nmy comment\n/);
  const bulk = buildBulk({ material: 'Cu' });
  const pos = rewriteStructureFile('POSCAR', 'Cu bulk\n1.0\n3.6 0 0\n0 3.6 0\n0 0 3.6\nCu\n4\nDirect\n0 0 0\n0.5 0.5 0\n0.5 0 0.5\n0 0.5 0.5\n', bulk);
  assert.equal(parseStructure('POSCAR', pos).atoms.length, bulk.atoms.length);
  assert.throws(() => rewriteStructureFile('a.cif', 'data_x', s));
  assert.ok(replaceGjfGeometry(src, s).includes(' H '));
});

test('validateGaussianInput：过近原子给出两个原子的行号、清楚的中文说明', () => {
  // 用户截图中的结构：第 4 个原子 H 与第 8 个原子 O 只相距 0.16 Å
  const t = '%nprocshared=8\n%mem=8GB\n#p B3LYP/def2SVP Opt\n\nC2H2O6\n\n0 1\n' +
    ' C -0.45686600 0.88028400 0.11739500\n C -0.95131600 -0.57416200 0.11754000\n O -1.11126000 1.81997700 0.45092400\n H 2.13016000 -0.71960300 0.34900300\n O -0.61225100 -1.34727300 0.97740900\n O -1.80980700 -0.77959800 -0.86593300\n H -2.16579900 -1.68682300 -0.81810800\n O 2.24182800 -0.62067400 0.28133100\n O 1.48419000 -0.10026800 -0.73726500\n O 0.86789100 1.09904600 -0.22403000\n\n';
  const iss = validateGaussianInput(t);
  const cc = iss.find(i => i.kind === 'close-contact');
  assert.ok(cc, JSON.stringify(iss));
  assert.deepEqual(cc.atoms, [3, 7]); assert.deepEqual(cc.lines, [11, 15]); assert.equal(cc.line, 15);
  assert.match(cc.msg, /原子 8（O）与原子 4（H）只相距 0\.16 Å/);
});

test('INCAR / KPOINTS 原地修改', () => {
  const inc = '# Basic\nSYSTEM = Pt\nENCUT = 400   ! old\nISPIN = 2 ; MAGMOM = 4*0.6\nIBRION = 2\n';
  const a = incarSet(inc, { ENCUT: 520, ISPIN: 1, MAGMOM: null, IVDW: 12 });
  const t = incarGet(a);
  assert.equal(t.ENCUT, '520'); assert.equal(t.ISPIN, '1'); assert.ok(!('MAGMOM' in t)); assert.equal(t.IVDW, '12');
  assert.match(a, /ENCUT = 520    ! old/); assert.match(a, /# Basic/);
  const k = 'k-spacing 0.25\n0\nGamma\n  4 4 1\n  0 0 0\n';
  assert.deepEqual(kpointsRead(k).mesh, [4, 4, 1]);
  assert.deepEqual(kpointsRead(kpointsMesh(k, [6, 6, 1], false)).mesh, [6, 6, 1]);
  assert.equal(kpointsRead(kpointsMesh(k, [6, 6, 1], false)).gamma, false);
});

test('需求描述 → 参数（不依赖 AI）', () => {
  let r = parseGaussianIntent('用 M06-2X/def2-TZVP 做优化加频率，SMD 水溶剂，带一个负电荷，二重态，32核 64GB内存，跑48小时');
  assert.deepEqual(r.params, { job: 'optfreq', method: 'M062X', basis: 'def2TZVP', solvent: 'Water', solventModel: 'SMD', charge: -1, multiplicity: 2, nproc: 32, mem: '64GB', walltime: '48:00:00' });
  r = parseGaussianIntent('B3LYP-D3(BJ)/6-31G* 过渡态搜索，气相');
  assert.equal(r.params.job, 'ts'); assert.equal(r.params.basis, '6-31G(d)'); assert.equal(r.params.dispersion, 'GD3BJ'); assert.equal(r.params.solvent, '');
  r = parseGaussianIntent('苯分子的 TD-DFT 激发态，算 20 个激发态，CAM-B3LYP');
  assert.equal(r.params.job, 'td'); assert.equal(r.params.method, 'CAM-B3LYP'); assert.ok(!('solvent' in r.params));   // “苯”是分子不是溶剂
  r = parseVaspIntent('Pt(111) 表面吸附 CO 的结构优化，ENCUT 450，D3(BJ)，偶极修正，不开自旋');
  assert.equal(r.params.task, 'relax-fixcell'); assert.equal(r.params.encut, 450); assert.equal(r.params.ivdw, 12); assert.equal(r.params.dipole, 'on'); assert.equal(r.params.ispin, 1);
  r = parseVaspIntent('Fe2O3 体相变胞优化，PBE+U，Fe U=5.3，自旋极化');
  assert.equal(r.params.task, 'relax'); assert.equal(r.params.ldauText, 'Fe:5.3'); assert.equal(r.params.ispin, 2);
  r = parseVaspIntent('水的 AIMD，500 K，跑 10 ps');
  assert.equal(r.params.task, 'aimd'); assert.equal(r.params.aimdT, 500); assert.equal(r.params.aimdPs, 10);   // 步数在生成输入时按最终步长换算（含 H 时 10 ps = 20000 步）
  r = parseXtbIntent('CREST 构象搜索，GFN2，甲醇溶剂，能量窗口 4');
  assert.deepEqual(r.params, { mode: 'crest', gfn: 2, solvent: 'methanol', ewin: 4 });
  assert.equal(guessSoftware('Pt(111) 表面吸附 CO'), 'vasp');
  assert.equal(guessSoftware('做一下 ADCH 电荷分析'), 'multiwfn');
  assert.equal(parseIntent('CREST 构象搜索', 'gaussian').notes.length, 1);
});

test('小数时长 → walltime（小时/天）', () => {
  assert.equal(parseGaussianIntent('跑 0.25 小时').params.walltime, '00:15:00');
  assert.equal(parseGaussianIntent('跑 1.5 小时').params.walltime, '01:30:00');
  assert.equal(parseGaussianIntent('run 2.25 hours').params.walltime, '02:15:00');
  assert.equal(parseGaussianIntent('跑 1.5 天').params.walltime, '36:00:00');
  assert.equal(parseGaussianIntent('跑 48 小时').params.walltime, '48:00:00');
  assert.equal(parseGaussianIntent('跑 2 天').params.walltime, '48:00:00');
});

import { parseWinSCPRegistry, parseWinSCPIni, parsePuTTYRegistry, parseSSHConfig } from '../src/main/sites.js';
import { parseStructureIntent } from '../src/core/intent.js';

test('导入站点：WinSCP 注册表 / WinSCP.ini / PuTTY / OpenSSH config（不导入密码）', () => {
  const reg = `
HKEY_CURRENT_USER\\Software\\Martin Prikryl\\WinSCP 2\\Sessions\\Default%20Settings
    HostName    REG_SZ    

HKEY_CURRENT_USER\\Software\\Martin Prikryl\\WinSCP 2\\Sessions\\lab-A
    HostName    REG_SZ    10.0.0.3
    PortNumber    REG_DWORD    0x7d2
    UserName    REG_SZ    demo
    FSProtocol    REG_DWORD    0x2
    Password    REG_SZ    F0E1D2C3B4A59687

HKEY_CURRENT_USER\\Software\\Martin Prikryl\\WinSCP 2\\Sessions\\%E8%AF%BE%E9%A2%98%E7%BB%84/zhangsan@203.0.113.10
    HostName    REG_SZ    203.0.113.10
    UserName    REG_SZ    zhangsan
    Tunnel    REG_DWORD    0x1
    TunnelHostName    REG_SZ    jump.example.cn
    TunnelUserName    REG_SZ    zhangsan
    RemoteDirectory    REG_SZ    /public/home/zhangsan
`;
  const a = parseWinSCPRegistry(reg);
  assert.equal(a.length, 2);
  assert.deepEqual([a[0].name, a[0].host, a[0].port, a[0].username, a[0].hadPassword], ['lab-A', '10.0.0.3', 2002, 'demo', true]);
  assert.equal(a[1].name, 'zhangsan@203.0.113.10'); assert.equal(a[1].folder, '课题组');
  assert.deepEqual(a[1].jump, { host: 'jump.example.cn', port: 22, username: 'zhangsan', keyPath: '' });
  assert.equal(a[1].remoteDir, '/public/home/zhangsan');
  assert.ok(!('password' in a[0]));
  const ini = '[Configuration]\nx=1\n[Sessions\\my%20hpc]\nHostName=hpc.edu.cn\nUserName=zhang\nPortNumber=22\nPublicKeyFile=C:%5CUsers%5Cme%5Cid.ppk\n[Sessions\\ftp-site]\nHostName=ftp.x\nFSProtocol=5\n';
  const b = parseWinSCPIni(ini);
  assert.equal(b.length, 1); assert.equal(b[0].name, 'my hpc'); assert.equal(b[0].keyPath, 'C:\\Users\\me\\id.ppk');
  const putty = 'HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\hpc\n    HostName    REG_SZ    li@login.hpc.cn\n    PortNumber    REG_DWORD    0x16\n    Protocol    REG_SZ    ssh\n';
  assert.deepEqual(parsePuTTYRegistry(putty).map(x => [x.name, x.username, x.host, x.port]), [['hpc', 'li', 'login.hpc.cn', 22]]);
  const cfg = 'Host *\n  ServerAliveInterval 30\nHost bastion\n  HostName jump.edu.cn\n  User me\nHost hpc hpc-alias\n  HostName 10.0.0.5\n  Port 2222\n  User zhang\n  IdentityFile ~/.ssh/id_hpc\n  ProxyJump bastion\n';
  const c = parseSSHConfig(cfg, '/home/u');
  assert.equal(c.length, 2);
  assert.deepEqual([c[1].name, c[1].host, c[1].port, c[1].username, c[1].keyPath], ['hpc', '10.0.0.5', 2222, 'zhang', '/home/u/.ssh/id_hpc']);
  assert.deepEqual(c[1].jump, { host: 'jump.edu.cn', port: 22, username: 'me', keyPath: '' });
});

test('新建结构：一句话描述 → 分子 / 晶体 / 表面参数', () => {
  assert.deepEqual(parseStructureIntent('Pt(111) 3x3 四层表面，顶位吸附 CO，固定底部 2 层'), { kind: 'surface', args: { material: 'Pt', miller: '111', size: '3x3', layers: 4, fixLayers: 2, ads: 'CO', site: 'top' }, notes: [] });
  assert.equal(parseStructureIntent('铂 111 表面 fcc 位吸附 H2O，真空 20').args.vacuum, 20);
  assert.deepEqual(parseStructureIntent('Cu 体相 2x2x2 超胞').args, { material: 'Cu', sc: [2, 2, 2] });
  assert.deepEqual(parseStructureIntent('帮我建一个咖啡因分子').args, { mode: 'name', input: '咖啡因' });
  assert.deepEqual(parseStructureIntent('SMILES: CC(=O)O').args, { mode: 'smiles', input: 'CC(=O)O' });
  assert.equal(parseStructureIntent('LiFePO4 表面').args.material, undefined);   // 1.0.5 起 LiCoO2 等层状正极进入材料库，改用橄榄石 LiFePO4
  assert.equal(parseStructureIntent('Fe2O3 表面').args.material, 'Fe2O3');   // 1.0.3 起刚玉型氧化物进入材料库
});
