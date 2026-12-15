// 端到端测试（二）：xTB/CREST 提交与结果、Multiwfn 接在 Gaussian 后面、远程编辑保存、下载结果、悬停文档、自动探测、AI 未配置
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(root, 'test', 'fixtures');
const out = process.env.SHOTS || '/tmp/qf-shots2';
fs.mkdirSync(out, { recursive: true });
const sshd = await startMockSSHD({ otp: '135790' });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
for (const f of ['water.xyz', 'POSCAR', 'opt_freq.log']) fs.copyFileSync(path.join(FX, f), path.join(proj, f));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true,
  recentProjects: [proj],
  servers: [{ id: 'srv1', name: 'OTP集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null,
    profile: { scheduler: 'slurm', partition: '', coresPerNode: 8, memPerNodeGB: 32, nodes: 1, walltime: '02:00:00', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '~/qforge' } }],
  knownHosts: {},
  llm: { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'none', strongModel: 'none' },
  local: { multiwfn: { mode: 'remote', exe: '' } },   // 这个测试检查超算上运行 Multiwfn 的流程
}));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(500); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
await win.waitForTimeout(3500);

// 1) 动态口令登录
await win.locator('#srv-connect').click();
await win.locator('.modal input[type=password]').fill('secret');
await win.locator('.modal .btn.primary').click();
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 15000 });
await win.locator('.modal .btn.primary').click();
await win.locator('.modal', { hasText: '需要验证' }).waitFor({ timeout: 15000 });
await shot('01-otp');
await win.locator('.modal input').first().fill('135790');
await win.locator('.modal .btn.primary').click();
await win.locator('#remote-list table').waitFor({ timeout: 15000 });
console.log('OTP 登录成功');

// 2) CREST：向导保存并提交，等待完成，分析
await win.evaluate((p) => window.__qf.openWizard({ software: 'xtb', structurePath: p }), path.join(proj, 'water.xyz'));
await win.waitForTimeout(800);
await win.locator('.wiz-form label:text("任务") + select').selectOption('crest');
await win.waitForTimeout(500);
await win.locator('.modal-foot .btn.primary', { hasText: '保存并提交' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();   // 选择保存位置（默认：建同名子文件夹）
await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
await win.locator('#jobs-view td.mono').first().waitFor({ timeout: 20000 });
await win.waitForTimeout(3000);
await win.evaluate(() => window.__qf.refreshJobs());
await win.waitForTimeout(2000);
await win.locator('#jobs-view tr', { hasText: 'crest' }).locator('button', { hasText: '分析' }).click();
await win.waitForTimeout(2500);
await shot('02-crest-result');
await win.locator('#jobs-view tr', { hasText: 'crest' }).locator('button', { hasText: '下载' }).click();
await win.waitForTimeout(2500);
const crestDir = fs.readdirSync(proj).find(d => /crest/.test(d));
console.log('下载后的 CREST 目录：', fs.readdirSync(path.join(proj, crestDir)).join(' '));

// 2b) 浏览 CREST 构象（多帧）
await win.evaluate((p) => window.__qf.openFile(p), path.join(proj, crestDir, 'crest_conformers.xyz'));
await win.waitForTimeout(1500);
await win.locator('#frame-bar input[type=range]').fill('2');
await win.waitForTimeout(600);
await shot('02b-conformers');
console.log('帧滑块：', await win.locator('#frame-bar .mono').textContent());

// 3) Gaussian → 提交 → Multiwfn 接在后面
await win.evaluate((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'water.xyz'));
await win.waitForTimeout(800);
await win.locator('.modal-foot .btn.primary', { hasText: '保存并提交' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();   // 选择保存位置（默认：建同名子文件夹）
await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
await win.waitForTimeout(4000);
await win.evaluate(() => window.__qf.refreshJobs());
await win.waitForTimeout(1500);
await win.evaluate(() => window.__qf.openWizard({ software: 'multiwfn' }));
await win.waitForTimeout(800);
const opts = await win.locator('.wiz-form label:text("Gaussian 目录") + select option').allTextContents();
await win.locator('.wiz-form label:text("Gaussian 目录") + select').selectOption({ label: opts.find(o => /optfreq/.test(o)) });
await win.waitForTimeout(800);
await win.locator('.wiz-prev .ftabs div', { hasText: '.sh' }).first().click();
await shot('03-multiwfn-wizard');
await win.locator('.modal-foot .btn.primary', { hasText: '保存并提交' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();   // 选择保存位置（默认：建同名子文件夹）
await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
await win.waitForTimeout(4000);
await win.evaluate(() => window.__qf.refreshJobs());
await win.waitForTimeout(2000);
await win.locator('#jobs-view tr', { hasText: 'mwfn' }).first().locator('button', { hasText: '分析' }).click().catch(async () => {
  await win.locator('#jobs-view tbody tr').first().locator('button', { hasText: '分析' }).click();
});
await win.waitForTimeout(2500);
await shot('04-multiwfn-result');

// 3b) 本地 Gaussian 日志的优化轨迹
await win.evaluate((p) => window.__qf.openFile(p), path.join(proj, 'opt_freq.log'));
await win.waitForTimeout(1500);
await win.locator('#result-view .btn', { hasText: '优化轨迹' }).click();
await win.waitForTimeout(1500);
await shot('04b-trajectory');

// 4) 远程文件编辑保存
await win.evaluate(() => window.__qf.openFile('.bashrc', { remote: 'srv1', as: 'text' }));
await win.waitForTimeout(1200);
await win.locator('.monaco-editor .view-lines').click();
await win.keyboard.press('Control+End');
await win.keyboard.type('\n# edited by PEScape test');
await win.keyboard.press('Control+S');
await win.waitForTimeout(1500);
console.log('远程保存：', fs.readFileSync(path.join(sshd.home, '.bashrc'), 'utf8').includes('edited by PEScape') ? '成功' : '失败');

// 5) INCAR 悬停文档
fs.mkdirSync(path.join(proj, 'v1'), { recursive: true });
fs.writeFileSync(path.join(proj, 'v1', 'INCAR'), 'ENCUT = 520\nISMEAR = 0\nSIGMA = 0.05\nIBRION = 2\nISIF = 3\nNSW = 100\nEDIFFG = -0.02\nENCTU = 400\n');
fs.copyFileSync(path.join(FX, 'POSCAR'), path.join(proj, 'v1', 'POSCAR'));
await win.evaluate((p) => window.__qf.openFile(p), path.join(proj, 'v1', 'INCAR'));
await win.waitForTimeout(1500);
await win.locator('.monaco-editor .view-line', { hasText: 'ISMEAR' }).first().locator('span', { hasText: 'ISMEAR' }).first().hover();
await win.waitForTimeout(1500);
await shot('05-incar-hover');

// 6) 自动探测集群环境
await win.evaluate(() => window.__qf.openSettings('servers'));
await win.waitForTimeout(800);
await win.locator('.modal .btn', { hasText: '自动探测集群环境' }).click();
await win.waitForTimeout(6000);
await win.locator('.modal-body').evaluate(el => { const p = el.querySelector('pre.summary'); if (p) p.scrollIntoView(); });
await shot('06-detect');
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

// 7) AI 未连接
await win.locator('#chat-text').fill('你好');
await win.keyboard.press('Enter');
await win.locator('.msg.err').first().waitFor({ timeout: 20000 });
await shot('07-ai-error');

console.log('\n错误：\n' + (errors.join('\n') || '无'));
await app.close(); sshd.close();
process.exit(0);
