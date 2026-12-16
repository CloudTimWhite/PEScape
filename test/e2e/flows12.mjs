// 端到端测试（十二）：v0.0.3 提交被拒“核数超过上限”时自动修复
//   复现用户实际遇到的问题：LSF 集群，集群配置里每节点 40 核（来自 lshosts），但队列每个作业最多 28 核（TASKLIMIT），
//   节点实际可用 32 个槽 → bsub 返回 “Too many tasks requested. Job not submitted.”
//   1) 提交 → 弹出“核数超过超算上限”→ 查到队列上限 28、每节点 32 核 → 默认建议 1 × 28 → 重新提交成功
//      本地与远程作业脚本的 #BSUB -n、ptile、mpirun -np 都改为 28；保存为集群默认设置
//   2) 另一个用旧核数（40）生成的作业：提交窗口提示超过每节点核数，一键改为 28 后直接提交成功
//   3) 取消 → 错误提示用中文说明原因和处理办法
//   4) “自动探测集群环境”：每节点核数用 bhosts 的实际槽数，并且不超过队列上限
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { vaspScript } from '../../src/core/scheduler.js';
import { potcarPlan } from '../../src/core/vasp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots12';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({ scheduler: 'lsf' });
const home = sshd.home;
fs.writeFileSync(path.join(sshd.root, 'lsf_tasklimit'), '28');
fs.writeFileSync(path.join(sshd.root, 'lsf_hostslots'), '32');

const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const LIB = path.join(home, 'potpaw_PBE');
const PROFILE = { scheduler: 'lsf', partition: 'normal', coresPerNode: 40, memPerNodeGB: 187, nodes: 1, walltime: '24:00:00', potcarRoot: LIB, remoteRoot: '', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } };
const POSCAR = 'C2H4O4\n1.0\n  15.0 0.0 0.0\n  0.0 15.0 0.0\n  0.0 0.0 15.0\nO C H\n4 2 4\nCartesian\n'
  + ['7.59 8.67 9.06', '8.90 7.10 8.40', '6.20 7.30 6.90', '8.40 9.60 6.50', '7.60 7.90 8.00', '7.20 8.40 6.90', '6.40 8.10 9.50', '9.40 7.60 7.90', '5.90 7.60 6.10', '8.70 9.90 7.30'].map(l => '  ' + l).join('\n') + '\n';
function makeCalc(name) {
  const d = path.join(proj, name);
  fs.mkdirSync(d);
  const plan = potcarPlan(['O', 'C', 'H'], { root: LIB, map: {} });
  fs.writeFileSync(path.join(d, 'POSCAR'), POSCAR);
  fs.writeFileSync(path.join(d, 'INCAR'), 'SYSTEM = C2H4O4\nPREC = Normal\nENCUT = 450\nISMEAR = 0\nSIGMA = 0.05\nIBRION = 0\nNSW = 100\nPOTIM = 1.0\nTEBEG = 300\nSMASS = 0\n');
  fs.writeFileSync(path.join(d, 'KPOINTS'), 'Gamma only\n0\nGamma\n  1 1 1\n  0 0 0\n');
  fs.writeFileSync(path.join(d, `${name}.sh`), vaspScript(PROFILE, { name, potcarCmd: plan.command }));
  fs.writeFileSync(path.join(d, 'qf_calc.json'), JSON.stringify({ software: 'vasp', name, mainLog: 'OUTCAR', outputs: ['OUTCAR', 'OSZICAR', 'CONTCAR', 'vasp.out'], script: `${name}.sh`,
    potcar: { order: ['O', 'C', 'H'], names: plan.names, command: plan.command, checkCommand: plan.checkCommand }, task: 'aimd' }, null, 2));
  return d;
}
const calc1 = makeCalc('C2H4O4_aimd');
const calc2 = makeCalc('C2H4O4_md2');
const calc3 = makeCalc('C2H4O4_md3');
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'hpc', name: '课题组集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, profile: PROFILE }],
  ui: { theme: process.env.THEME || 'light', layout: { side: true, chat: false, panel: true, sideW: 300, chatW: 380, panelH: 240 } },
}));

const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
await app.evaluate(({ BrowserWindow }, [w, hh]) => { const b = BrowserWindow.getAllWindows()[0]; b.setSize(w, hh); }, [W, H]);
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(400); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name + (extra ? '：' + extra : '')); };
const qf = (fn, arg) => win.evaluate(fn, arg);
const settings = () => JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8'));
const remoteDirOf = (name) => fs.readdirSync(home).map(p => path.join(home, p, name)).find(p => fs.existsSync(p));
await win.waitForTimeout(3500);

await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 10000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click(); }
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 10000 });
await win.locator('.modal', { hasText: '指纹' }).locator('.btn.primary').click();
await win.waitForTimeout(1500);

async function openSubmit(dir) {
  await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, dir);
  await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 15000 });
  await win.waitForTimeout(700);
}
const go = () => win.locator('.submit-modal .modal-foot .btn', { hasText: '上传并提交' }).click();

// ---------- 1. Too many tasks requested → 查询限制 → 建议 28 核 → 重新提交成功 ----------
await openSubmit(calc1);
await go();
const cm = win.locator('.cores-modal');
await cm.waitFor({ timeout: 30000 });
check('弹窗显示超算原始报错与这次申请的核数', /Too many tasks requested/.test(await cm.textContent()) && /1 个节点 × 40 核 = 40 核/.test(await cm.textContent()));
await cm.locator('.cf-info', { hasText: '每个作业最多' }).waitFor({ timeout: 30000 });
const info = await cm.locator('.cf-info').innerText();
check('查到队列上限 28 核、每节点 32 核、2 个可用节点', /每个作业最多：?\s*28 核/.test(info) && /实际可用：?\s*32 核/.test(info) && /2 个可用节点/.test(info), info.replace(/\n/g, ' | '));
const nv = await cm.locator('.cf-form input[type=number]').nth(0).inputValue(), cv = await cm.locator('.cf-form input[type=number]').nth(1).inputValue();
check('默认建议 1 个节点 × 28 核', nv === '1' && cv === '28', `${nv} × ${cv}`);
check('队列下拉列出可用队列并选中当前队列', (await cm.locator('.cf-queue option').allTextContents()).join(',') === 'normal,short' && await cm.locator('.cf-queue').inputValue() === 'normal');
await cm.locator('.cf-form input[type=number]').nth(1).fill('40');
check('改成超限的核数会提示', /仍超过上限 28/.test(await cm.locator('.cf-warn').textContent()) && /超过节点实际可用的 32 核/.test(await cm.locator('.cf-warn').textContent()), await cm.locator('.cf-warn').textContent());
await cm.locator('.cf-form input[type=number]').nth(1).fill('28');
check('改回 28 后提示消失、按钮显示核数', !(await cm.locator('.cf-warn').textContent()).trim() && /按 28 核重新提交/.test(await cm.locator('.btn.primary').textContent()));
await shot('01-cores-dialog');
await cm.locator('.btn.primary').click();
await win.waitForFunction(() => window.__qf.state.jobs.length > 0, null, { timeout: 30000 }).catch(() => {});
const jobs = await qf(() => window.__qf.state.jobs.map(j => ({ id: j.id, name: j.name })));
check('重新提交成功，拿到作业号', jobs.length === 1 && /^71\d\d$/.test(jobs[0].id) && jobs[0].name === 'C2H4O4_aimd', JSON.stringify(jobs));
const js1 = fs.readFileSync(path.join(calc1, 'C2H4O4_aimd.sh'), 'utf8');
check('本地作业脚本：-n 28、ptile=28、mpirun -np 28', /^#BSUB -n 28$/m.test(js1) && /span\[ptile=28\]/.test(js1) && /mpirun -np 28 vasp_std/.test(js1) && !/\b40\b/.test(js1), js1.split('\n').filter(l => /BSUB -n|ptile|mpirun/.test(l)).join(' | '));
const rd1 = remoteDirOf('C2H4O4_aimd');
check('远程作业脚本也已更新', rd1 && fs.readFileSync(path.join(rd1, 'C2H4O4_aimd.sh'), 'utf8') === js1);
const p1 = settings().servers[0].profile;
check('保存为集群默认设置（每节点 28 核、1 个节点）', p1.coresPerNode === 28 && p1.nodes === 1 && p1.partition === 'normal', JSON.stringify({ c: p1.coresPerNode, n: p1.nodes, q: p1.partition }));
const logTxt = await qf(() => document.querySelector('#log-view')?.innerText || '');
check('日志记录了被拒与改后的核数', /超算拒绝了作业（申请的核数超过上限）/.test(logTxt) && /作业脚本已改为 1 个节点 × 28 核/.test(logTxt), logTxt.slice(-300));
check('POTCAR 照常在超算上生成', rd1 && fs.existsSync(path.join(rd1, 'POTCAR')));

// ---------- 2. 旧核数生成的脚本：提交窗口一键改为 28 核 ----------
await openSubmit(calc2);
const sm = win.locator('.submit-modal');
const iss = sm.locator('.issue.error', { hasText: '超过集群每节点 28 核' });
check('提交窗口提示脚本核数超过集群设置', await iss.count() === 1);
await iss.locator('[data-k="sub-cores"]').click();
await win.waitForTimeout(600);
const ta = await sm.locator('textarea.sub-script').inputValue();
check('一键改为 28 核（调度指令与 mpirun 一起改）', /^#BSUB -n 28$/m.test(ta) && /span\[ptile=28\]/.test(ta) && /mpirun -np 28 /.test(ta));
check('改完后检查通过', await sm.locator('.issue.error').count() === 0);
await shot('02-submit-fix-cores');
await go();
await win.waitForFunction(() => window.__qf.state.jobs.length > 1, null, { timeout: 30000 }).catch(() => {});
check('直接提交成功（不再被拒、不再弹窗）', (await qf(() => window.__qf.state.jobs.length)) === 2 && !(await win.locator('.cores-modal').count()));

// ---------- 3. 取消 → 中文说明原因和处理办法 ----------
await openSubmit(calc3);
await sm.locator('.issue.error', { hasText: '超过集群每节点' }).waitFor({ timeout: 5000 });
await go();
const warnDlg = win.locator('.modal', { hasText: '提交前检查有错误' });
await warnDlg.waitFor({ timeout: 5000 });
check('脚本核数超过集群设置时，提交前会再确认一次', /超过集群每节点 28 核/.test(await warnDlg.textContent()));
await warnDlg.locator('.btn', { hasText: '仍然继续' }).click();
const again = win.locator('.cores-modal');
await again.waitFor({ timeout: 30000 });
await again.locator('.modal-foot .btn', { hasText: '取消' }).click();
await win.locator('.toast.error').last().waitFor({ timeout: 10000 });
const t3 = await win.locator('.toast.error').last().textContent();
check('取消后的提示：原因、去哪里改、超算原始输出', /申请的核数超过了这个队列/.test(t3) && /集群配置/.test(t3) && /bqueues -l 队列名/.test(t3) && /Too many tasks requested/.test(t3), t3);
await shot('03-cancel-toast');

// ---------- 4. 自动探测：每节点核数用 bhosts 实际槽数，且不超过队列上限 ----------
const det = await qf(async () => {
  const { detectScript, parseDetect } = await import('./js/cluster.js');
  const st = window.__qf.state; const prof = { ...st.settings.servers[0].profile, coresPerNode: 40, nodes: 2 };
  const r = await window.qf.ssh.exec(st.serverId, detectScript(prof), { timeout: 120000 });
  const d = parseDetect(r.stdout, prof);
  return { cores: (d.profile || d).coresPerNode, nodes: (d.profile || d).nodes, notes: (d.notes || []).join(' | ') };
});
check('探测结果：每节点 28 核、1 个节点，并说明队列上限', det.cores === 28 && det.nodes === 1 && /队列 normal 每个作业最多 28 核/.test(det.notes), JSON.stringify(det));
fs.unlinkSync(path.join(sshd.root, 'lsf_tasklimit'));
const det2 = await qf(async () => {
  const { detectScript, parseDetect } = await import('./js/cluster.js');
  const st = window.__qf.state; const prof = { ...st.settings.servers[0].profile, coresPerNode: 40 };
  const r = await window.qf.ssh.exec(st.serverId, detectScript(prof), { timeout: 120000 });
  const d = parseDetect(r.stdout, prof); return (d.profile || d).coresPerNode;
});
check('没有队列上限时：用 bhosts 的 32 槽，而不是 lshosts 的 40 核', det2 === 32, String(det2));

console.log('\n错误：'); console.log(errors.length ? errors.join('\n') : '无');
await app.close(); sshd.close();
process.exit(errors.length ? 1 : 0);
