import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockSSHD } from './mock-sshd.js';
import { SSHManager } from '../src/main/ssh.js';
import * as Q from '../src/core/scheduler.js';
import * as V from '../src/core/vasp.js';

// 模拟超算用真实 bash 执行命令；Windows 上没有 bash 时跳过这组测试
const skip = process.platform === 'win32' ? '模拟超算需要 bash，Windows 上跳过（可在 WSL 或 Linux 上运行）' : false;
const srv = skip ? null : await startMockSSHD({});
const otpSrv = skip ? null : await startMockSSHD({ otp: '135790' });
const lsfSrv = skip ? null : await startMockSSHD({ scheduler: 'lsf' });
after(() => { srv?.close(); otpSrv?.close(); lsfSrv?.close(); });

function manager(server, prompts = []) {
  const known = {};
  return new SSHManager({
    getServer: (id) => ({ id, name: 'mock', host: '127.0.0.1', port: server.port, username: 'zhang', auth: 'password' }),
    getSecret: (k) => (k.endsWith(':password') ? 'secret' : null),
    askPrompt: async (p) => { prompts.push(p); return p.prompts.map(x => (/code/i.test(x.prompt) ? '135790' : '')); },
    askHostKey: async () => true,
    knownHosts: () => known,
    saveKnownHost: (k, v) => { known[k] = v; },
  });
}

test('SSH 连接、SFTP 读写、目录上传下载、命令执行', { skip }, async () => {
  const m = manager(srv);
  const c = await m.connect('s1');
  assert.equal(c.home, srv.home);
  await m.writeText('s1', '~/proj/a/test.txt', 'hello 你好\n');
  const r = await m.readText('s1', '~/proj/a/test.txt');
  assert.equal(r.text, 'hello 你好\n');
  const ls = await m.list('s1', '~/proj');
  assert.deepEqual(ls.entries.map(e => [e.name, e.type]), [['a', 'dir']]);
  // 上传目录
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-local-'));
  fs.mkdirSync(path.join(local, 'h2o'));
  fs.writeFileSync(path.join(local, 'h2o', 'h2o.gjf'), '%mem=1GB\n#p hf/sto-3g\n\nt\n\n0 1\nH 0 0 0\nH 0 0 0.74\n\n');
  fs.writeFileSync(path.join(local, 'h2o', 'run.slurm'), Q.gaussianScript({ scheduler: 'slurm', coresPerNode: 4 }, { input: 'h2o.gjf', nproc: 2 }));
  const prog = [];
  const up = await m.upload('s1', path.join(local, 'h2o'), '~/proj/h2o', (p) => prog.push(p));
  assert.equal(up.count, 2);
  assert.ok(prog.length >= 2);
  const e = await m.exec('s1', 'echo $HOME; which sbatch', {});
  assert.match(e.stdout, new RegExp(srv.home));
  assert.match(e.stdout, /bin\/sbatch/);
  // 提交（假 Slurm）
  const sub = await m.exec('s1', Q.submitCommand('slurm', 'run.slurm'), { cwd: '~/proj/h2o' });
  const id = Q.parseSubmitOutput('slurm', sub.stdout);
  assert.match(id, /^\d+$/);
  await new Promise(r => setTimeout(r, 800));
  const hist = await m.exec('s1', Q.historyCommand('slurm', [id]));
  const jobs = Q.parseHistory('slurm', hist.stdout);
  assert.equal(jobs[0].state, 'done', hist.stdout);
  const log = await m.readText('s1', '~/proj/h2o/h2o.log');
  assert.match(log.text, /Normal termination/);
  // 下载目录（跳过 .chk 等大文件）
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-dl-'));
  await m.download('s1', '~/proj/h2o', dl);
  assert.ok(fs.existsSync(path.join(dl, 'h2o.log')));
  // POTCAR：远端拼接 + 只读取 ENMAX 数值，直接读取内容被拒绝
  const plan = V.potcarPlan(['Pt', 'C', 'O'], { root: '~/potpaw_PBE'.replace('~', srv.home) });
  const pc = await m.exec('s1', `${plan.command} && ${plan.checkCommand}`, { cwd: '~/proj/a' });
  assert.equal(V.parseEnmaxGrep(pc.stdout).max, 400);
  await assert.rejects(m.readText('s1', '~/proj/a/POTCAR'), /许可保护/);
  // 改名、删除
  await m.rename('s1', '~/proj/a/test.txt', '~/proj/a/t2.txt');
  await m.remove('s1', '~/proj/a');
  assert.equal(await m.stat('s1', '~/proj/a'), null);
  await assert.rejects(m.remove('s1', '~'), /拒绝/);
  await m.disconnect('s1');
});

test('键盘交互式认证（密码 + 动态口令）', { skip }, async () => {
  const prompts = [];
  const m = manager(otpSrv, prompts);
  const c = await m.connect('s2');
  assert.equal(c.home, otpSrv.home);
  assert.ok(prompts.length >= 1 && prompts[0].prompts.some(p => /code/i.test(p.prompt)));
  await m.disconnect('s2');
});

test('交互式终端', { skip }, async () => {
  const m = manager(srv);
  let out = '';
  m.on('shell-data', (d) => { out += d.data; });
  const sid = await m.openShell('s1', 80, 24);
  m.writeShell(sid, 'echo QF_TERM_OK\n');
  await new Promise(r => setTimeout(r, 600));
  assert.match(out, /QF_TERM_OK/);
  m.closeShell(sid);
  await m.disconnect('s1');
});

test('故障：连接意外断开后自动重连；密码错误给出中文说明；并发连接只建一条', { skip }, async () => {
  const m = manager(srv);
  await m.connect('d1');
  const c1 = m.conns.get('d1');
  c1.client.end();                                   // 模拟网络断开
  await new Promise(r => setTimeout(r, 300));
  assert.equal(m.status('d1').connected, false);
  const r = await m.exec('d1', 'echo back');         // 下一次操作自动重连
  assert.match(r.stdout, /back/);
  // 并发调用 connect 只建立一条连接
  const m2 = manager(srv);
  const [a, b] = await Promise.all([m2.connect('p1'), m2.connect('p1')]);
  assert.equal(a, b);
  // 密码错误
  const bad = new SSHManager({
    getServer: (id) => ({ id, name: 'mock', host: '127.0.0.1', port: srv.port, username: 'zhang', auth: 'password' }),
    getSecret: () => 'wrong', askPrompt: async (p) => p.prompts.map(() => 'wrong'), askHostKey: async () => true, knownHosts: () => ({}), saveKnownHost: () => {},
  });
  await assert.rejects(bad.connect('x'), /认证失败/);
  // 主机指纹变化时会再次询问（防中间人）
  const asked = [];
  const known = { [`127.0.0.1:${srv.port}`]: 'SHA256:不一样的指纹' };
  const mm = new SSHManager({
    getServer: (id) => ({ id, name: 'mock', host: '127.0.0.1', port: srv.port, username: 'zhang', auth: 'password' }),
    getSecret: () => 'secret', askPrompt: async () => [], askHostKey: async (p) => { asked.push(p); return false; }, knownHosts: () => known, saveKnownHost: () => {},
  });
  await assert.rejects(mm.connect('y'));
  assert.equal(asked.length, 1); assert.equal(asked[0].changed, true); assert.match(asked[0].fingerprint, /^SHA256:/);
  m.disconnectAll(); m2.disconnectAll();
});

test('LSF 集群：bsub < job.sh 提交、bjobs 状态、结束后查询历史', { skip }, async () => {
  const m = manager(lsfSrv);
  await m.connect('l1');
  const prof = { scheduler: 'lsf', partition: 'normal', coresPerNode: 40, nodes: 1, walltime: '02:00:00' };
  const script = Q.gaussianScript(prof, { input: 'h2o.gjf', name: 'h2o_opt', nproc: 8 });
  await m.writeText('l1', '~/qforge/p/h2o/job.sh', script);
  await m.writeText('l1', '~/qforge/p/h2o/h2o.gjf', '%nprocshared=8\n#p B3LYP/def2SVP Opt\n\nt\n\n0 1\nO 0 0 0\nH 0 0.7 0.5\nH 0 -0.7 0.5\n\n');
  const r = await m.exec('l1', `chmod +x job.sh; ${Q.submitCommand('lsf', 'job.sh')}`, { cwd: '~/qforge/p/h2o' });
  const id = Q.parseSubmitOutput('lsf', r.stdout + r.stderr);
  assert.match(id || '', /^71\d\d$/, r.stdout + r.stderr);
  let st = Q.parseStatus('lsf', (await m.exec('l1', Q.statusCommand('lsf'))).stdout);
  let mine = st.find(j => j.id === id);
  assert.ok(!mine || ['running', 'queued'].includes(mine.state));
  for (let k = 0; k < 40 && mine; k++) { await new Promise(res => setTimeout(res, 150)); st = Q.parseStatus('lsf', (await m.exec('l1', Q.statusCommand('lsf'))).stdout); mine = st.find(j => j.id === id); }
  assert.equal(mine, undefined, '作业结束后不在 bjobs 未完成列表中');
  const hist = Q.parseHistory('lsf', (await m.exec('l1', Q.historyCommand('lsf', [id]))).stdout);
  assert.equal(hist[0]?.state, 'done');
  const log = await m.readText('l1', '~/qforge/p/h2o/h2o.log');
  assert.match(log.text, /Normal termination/);
  const ls = await m.list('l1', '~/qforge/p/h2o');
  assert.ok(ls.entries.some(e => e.name === `h2o_opt-${id}.out`), ls.entries.map(e => e.name).join(','));
  m.disconnectAll();
});
