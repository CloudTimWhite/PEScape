// 端到端故障测试：大模型返回坏的工具调用、限流重试、停止按钮、超算连接中断后恢复、断网时提交
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-faults'; fs.mkdirSync(out, { recursive: true });
const sshd = await startMockSSHD({}); const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-')); const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
fs.copyFileSync(path.join(root, 'test/fixtures/water.xyz'), path.join(proj, 'water.xyz'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ onboarded: true, recentProjects: [proj],
  servers: [{ id: 'srv1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', profile: { scheduler: 'slurm', coresPerNode: 8, memPerNodeGB: 32, potcarRoot: sshd.home + '/potpaw_PBE' } }],
  knownHosts: {}, llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model' } }));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud } });
const win = await app.firstWindow();
const errors = []; win.on('pageerror', e => errors.push('[pageerror] ' + e.message));
const check = (n, ok, x = '') => { console.log(`${ok ? '✓' : '✗'} ${n}${x ? '：' + x : ''}`); if (!ok) errors.push(n); };
const shot = async (n) => { await win.waitForTimeout(400); await win.screenshot({ path: path.join(out, n + '.png') }); };
await win.waitForTimeout(3500);
const ask = async (t) => { await win.locator('#chat-text').fill(t); await win.keyboard.press('Enter'); };

await ask('故障测试');
await win.locator('.msg.ai', { hasText: '妥善处理' }).waitFor({ timeout: 20000 });
const fails = await win.locator('.toolcard', { hasText: '失败' }).count();
check('坏的工具调用被拦下（参数非 JSON、未知工具、POTCAR）', fails === 3, `${fails} 个失败卡片`);
await shot('01-bad-tools');
await ask('限流测试');
await win.locator('.msg.ai', { hasText: '重试成功' }).waitFor({ timeout: 20000 });
check('429 后自动重试成功', true);
await ask('慢速测试');
await win.waitForTimeout(800);
const t0 = Date.now();
await win.locator('#chat-send').click();
await win.locator('.msg.err', { hasText: '已停止' }).waitFor({ timeout: 5000 });
check('停止按钮立即中断', Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
check('停止后可以继续对话', await win.locator('#chat-send').textContent() === '发送');
// ---------- 超算断线 ----------
await win.locator('#srv-connect').click();
await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click();
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 15000 }); await win.locator('.modal .btn.primary').click();
await win.locator('#remote-list table').waitFor({ timeout: 15000 });
sshd.dropAll();
await win.waitForTimeout(1500);
const pill = await win.locator('#tb-conn').textContent();
check('断线后状态更新为未连接', /未连接/.test(pill), pill);
await shot('02-dropped');
// 断线时提交：会自动重连（需要再次输入密码）后继续
await win.evaluate((p) => window.__qf.openWizard({ software: 'xtb', structurePath: p }), path.join(proj, 'water.xyz'));
await win.waitForTimeout(1000);
await win.locator('.modal-foot .btn.primary', { hasText: '保存并提交' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();   // 选择保存位置（默认：建同名子文件夹）
await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary', { hasText: '确定' }).click();
await win.locator('#jobs-view td.mono').first().waitFor({ timeout: 20000 });
check('断线后提交自动重连并成功', true);
await shot('03-resubmitted');
console.log('\n错误：' + (errors.join('\n') || '无'));
await app.close(); sshd.close(); llm.close(); process.exit(errors.length ? 1 : 0);
