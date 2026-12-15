// 端到端测试：真实 Electron + 模拟超算（SSH/SFTP/Slurm）+ 假大模型，逐步操作并截图
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(root, 'test', 'fixtures');
const out = process.env.SHOTS || '/tmp/qf-shots';
fs.mkdirSync(out, { recursive: true });
const only = process.env.STEPS ? process.env.STEPS.split(',') : null;
const step = (n) => !only || only.includes(n);

const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
for (const f of ['water.xyz', 'POSCAR', 'opt_freq.log', 'ch3.gjf', 'p1bar.cif', 'scf_fail.log']) fs.copyFileSync(path.join(FX, f), path.join(proj, f));
fs.mkdirSync(path.join(proj, 'pt111')); fs.copyFileSync(path.join(FX, 'POSCAR'), path.join(proj, 'pt111', 'POSCAR'));
fs.writeFileSync(path.join(proj, 'co.xyz'), '2\nCO\nC 0 0 0\nO 0 0 1.128\n');
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true,
  recentProjects: [proj],
  servers: [{ id: 'srv1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null,
    profile: { scheduler: 'slurm', partition: 'cpu64', coresPerNode: 32, memPerNodeGB: 128, nodes: 1, walltime: '24:00:00', potcarRoot: sshd.home + '/potpaw_PBE', remoteRoot: '~/qforge' } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model', temperature: 0.2, maxTokens: 2048 },
}));

const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(500); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const clickText = (t) => win.locator(`text=${t}`).first().click();
await win.waitForTimeout(3500);

if (step('tree')) {
  await shot('01-project');
  await win.locator('#local-tree .row', { hasText: 'POSCAR' }).first().click();
  await win.waitForTimeout(1500); await shot('02-structure');
  await win.locator('#viewer3d canvas').click({ position: { x: 300, y: 300 } }).catch(() => {});
  await win.locator('#local-tree .row', { hasText: 'opt_freq.log' }).click();
  await win.waitForTimeout(1500); await shot('03-result');
  await win.locator('#local-tree .row', { hasText: 'ch3.gjf' }).click();
  await win.waitForTimeout(1500);
  await win.keyboard.press('F7'); await win.waitForTimeout(800); await shot('04-gjf-validate');
}
if (step('connect')) {
  await win.locator('#srv-connect').click();
  await win.locator('.modal input[type=password]').fill('secret');
  await win.locator('.modal .btn.primary').click();
  await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 15000 });
  await shot('05-hostkey');
  await win.locator('.modal .btn.primary').click();
  await win.locator('#remote-list table').waitFor({ timeout: 15000 });
  await shot('06-connected');
}
if (step('wizard')) {
  await win.evaluate((p) => window.__qf.openWizard({ software: 'vasp', structurePath: p }), path.join(proj, 'pt111', 'POSCAR'));
  await win.waitForTimeout(1500);
  await shot('07-wizard-vasp');
  // 固定底两层 + 吸附 CO
  const form = win.locator('.wiz-form');
  await form.locator('label:text("固定底层") + input').fill('2');
  await form.locator('label:text("吸附物") + select').selectOption({ label: 'co.xyz' });
  await win.waitForTimeout(1200);
  await shot('08-wizard-ads');
  await win.locator('.wiz-prev .ftabs div', { hasText: 'INCAR' }).click();
  await shot('09-wizard-incar');
  await win.locator('.modal-foot .btn.primary', { hasText: '保存并提交' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();   // 选择保存位置（默认：建同名子文件夹）
  await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 15000 });
  await shot('10-submit-dialog');
  await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
  await win.locator('#jobs-view td.mono').first().waitFor({ timeout: 20000 });
  await win.waitForTimeout(4000);
  await win.evaluate(() => window.__qf.refreshJobs());
  await win.waitForTimeout(2500);
  await shot('11-jobs');
}
if (step('gaussian')) {
  await win.evaluate((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'water.xyz'));
  await win.waitForTimeout(1200); await shot('12-wizard-gaussian');
  await win.locator('.modal-foot .btn', { hasText: '保存到项目' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();
  await win.waitForTimeout(1500);
  await win.evaluate((p) => window.__qf.openWizard({ software: 'xtb', structurePath: p }), path.join(proj, 'water.xyz'));
  await win.waitForTimeout(800);
  await win.locator('.wiz-form label:text("任务") + select').selectOption('crest');
  await win.waitForTimeout(800); await shot('13-wizard-crest');
  await win.locator('.modal-foot .btn', { hasText: '取消' }).click();
  await win.evaluate(() => window.__qf.openWizard({ software: 'multiwfn' }));
  await win.waitForTimeout(800); await shot('14-wizard-multiwfn');
  await win.locator('.modal-foot .btn', { hasText: '取消' }).click();
}
if (step('chat')) {
  await win.locator('#chat-text').fill('帮我算水分子在水溶液中的优化和频率');
  await win.keyboard.press('Enter');
  await win.locator('.confirm-card').first().waitFor({ timeout: 20000 });
  await shot('15-chat-confirm');
  await win.locator('.confirm-card .btn.primary').first().click();
  await win.locator('.msg.ai', { hasText: '文件已写入' }).waitFor({ timeout: 20000 });
  await shot('16-chat-written');
  await win.locator('#chat-text').fill('帮我提交');
  await win.keyboard.press('Enter');
  await win.locator('.confirm-card', { hasText: '提交作业到超算' }).waitFor({ timeout: 20000 });
  await win.locator('.confirm-card', { hasText: '提交作业到超算' }).locator('.btn.primary').click();
  await win.locator('.msg.ai', { hasText: '已提交' }).waitFor({ timeout: 30000 });
  await shot('17-chat-submitted');
}
if (step('inline')) {
  // Ctrl+K：选中路由行，让 AI 修改
  await win.evaluate((p) => window.__qf.openFile(p), path.join(proj, 'water_opt', 'job.gjf'));
  await win.waitForTimeout(1200);
  await win.locator('.monaco-editor .view-lines').click();
  await win.keyboard.press('Control+K');
  await win.locator('.modal input').fill('改成 M06-2X/def2-TZVP');
  await win.locator('.modal .btn.primary').click();
  // 像 Cursor 一样：AI 的修改直接在编辑区以红绿对比显示，点“接受并保存”才写入
  await win.locator('.pend-bar.ai:not(.hidden)').waitFor({ timeout: 20000 });
  await win.waitForTimeout(1200);
  await shot('17b-inline-diff');
  await win.locator('.pend-bar:not(.hidden) .btn.primary', { hasText: '接受并保存' }).click();
  await win.locator('.msg.ai', { hasText: 'M06-2X' }).waitFor({ timeout: 20000 });
  const txt = fs.readFileSync(path.join(proj, 'water_opt', 'job.gjf'), 'utf8');
  console.log('Ctrl+K 修改：', /M062X/.test(txt) && !/B3LYP/.test(txt) ? '成功' : '失败');
  await shot('17c-inline-done');
}
if (step('settings')) {
  await win.evaluate(() => window.__qf.openSettings('servers'));
  await win.waitForTimeout(800); await shot('18-settings');
  await win.locator('.modal-foot .btn', { hasText: '取消' }).click();
  await win.evaluate(() => window.__qf.openTerminal());
  await win.waitForTimeout(2500);
  await win.keyboard.type('ls ~/qforge\n');
  await win.waitForTimeout(1500); await shot('19-terminal');
}
console.log('\n错误：\n' + (errors.join('\n') || '无'));
console.log('LLM 请求数：', llm.server.requests.length);
await app.close(); sshd.close(); llm.close();
process.exit(0);
