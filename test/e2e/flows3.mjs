// 端到端测试（三）：首次设置向导（AI + 超算 + 示例项目）、新建结构对话框、AI 建分子/表面并生成输入、提交
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots3';
fs.mkdirSync(out, { recursive: true });
const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-parent-'));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
// 原生“选择文件夹”对话框无法自动点击：在主进程里替换为固定返回
await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }); }, parent);
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(500); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name); };

// ---------- 首次设置向导 ----------
await win.locator('.onboarding').waitFor({ timeout: 20000 });
await shot('01-onboarding-ai');
const ob = win.locator('.onboarding');
await ob.locator('label:text("服务商") + select').selectOption('custom');
await ob.locator('label:text("接口地址") + input').fill(`http://127.0.0.1:${llm.port}/v1`);
await ob.locator('label:text("API 密钥") + input').fill('test-key');
await ob.locator('.btn', { hasText: '获取模型列表' }).click();
await win.waitForTimeout(800);
await ob.locator('label:text("模型") + div input').fill('fake-chem-model');
await ob.locator('.btn', { hasText: '测试连接' }).click();
await ob.locator('.ob-result.ok').waitFor({ timeout: 15000 });
check('AI 测试通过并识别函数调用', /可以调用工具/.test(await ob.locator('.ob-result').textContent()));
await shot('02-onboarding-ai-ok');
await ob.locator('.modal-foot .btn.primary').click();
await ob.locator('label:text("主机") + input').fill('127.0.0.1');
await ob.locator('label:text("端口 / 用户名") + div input').first().fill(String(sshd.port));
await ob.locator('label:text("端口 / 用户名") + div input').nth(1).fill('zhang');
await ob.locator('label:text("密码") + input').fill('secret');
await ob.locator('.btn', { hasText: '连接并自动探测' }).click();
await win.locator('.modal:not(.onboarding)', { hasText: '指纹' }).waitFor({ timeout: 15000 });
check('指纹为 OpenSSH 格式', /SHA256:[A-Za-z0-9+/]{20,}/.test(await win.locator('.modal:not(.onboarding)', { hasText: '指纹' }).textContent()));
await win.locator('.modal:not(.onboarding)', { hasText: '指纹' }).locator('.btn.primary').click();
await ob.locator('.ob-result.ok').waitFor({ timeout: 30000 });
await shot('03-onboarding-server-ok');
check('探测到 Slurm', /Slurm/.test(await ob.locator('.ob-result').textContent()));
await ob.locator('.modal-foot .btn.primary').click();
await ob.locator('.ob-choice', { hasText: '创建示例项目' }).click();
await ob.locator('.ob-result.ok').waitFor({ timeout: 15000 });
await shot('04-onboarding-project');
await ob.locator('.modal-foot .btn.primary', { hasText: '完成' }).click();
await win.waitForTimeout(1500);
const proj = path.join(parent, 'PEScape_samples');
check('示例项目已创建', fs.existsSync(path.join(proj, 'Pt111_slab.vasp')) && fs.existsSync(path.join(proj, 'benzene.xyz')));
const settings = JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8'));
check('设置已保存（AI + 服务器 + 已完成向导）', settings.onboarded && settings.llm.model === 'fake-chem-model' && settings.servers.length === 1 && settings.servers[0].profile.scheduler === 'slurm');
check('POTCAR 库已探测', /potpaw_PBE/.test(settings.servers[0].profile.potcarRoot), settings.servers[0].profile.potcarRoot);
await shot('05-after-onboarding');

// ---------- 新建结构对话框 ----------
await win.evaluate(() => window.__qf.openBuilder({ kind: 'molecule' }));
await win.locator('.modal', { hasText: '新建结构' }).waitFor();
await win.locator('.chip', { hasText: '咖啡因' }).click();
await win.waitForTimeout(2500);
await shot('06-builder-molecule');
check('分子生成', /C8H10N4O2/.test(await win.locator('.build-info').textContent()), await win.locator('.build-info').textContent());
// 保存：弹出文件夹树，新建文件夹 models 并保存进去
await win.locator('[data-k="b-save"]').click();
await win.locator('.save-modal .ft-row').first().waitFor();
await win.locator('.save-modal .chip', { hasText: '项目根目录' }).click();
await win.locator('[data-k="sd-mkdir"]').click();
await win.locator('.modal').last().locator('input').fill('models');
await win.locator('.modal').last().locator('.btn.primary').click();
await win.locator('.save-modal .ft-row.on[data-rel="models"]').waitFor({ timeout: 5000 });
check('保存对话框显示将保存的位置', /models\/C8H10N4O2\.xyz/.test(await win.locator('.save-modal .sd-path').textContent()));
await win.locator('[data-k="sd-ok"]').click();
await win.waitForTimeout(1500);
check('咖啡因已保存到 models', fs.existsSync(path.join(proj, 'models', 'C8H10N4O2.xyz')));
await win.evaluate(() => window.__qf.openBuilder({ kind: 'surface' }));
await win.locator('.modal', { hasText: '新建结构' }).waitFor();
await win.locator('.wiz-form label:text("体相") + select').selectOption('Cu');
await win.locator('.wiz-form [data-k="slab-miller"]').fill('100');
await win.locator('.wiz-form label:text("分子") + input').fill('CO');
await win.locator('.wiz-form label:text("位点") + select').selectOption('hollow');
await win.waitForTimeout(2500);
await shot('07-builder-surface');
check('Cu(100)+CO 生成', /CCu36O|Cu36/.test(await win.locator('.build-info').textContent()), await win.locator('.build-info').textContent());
await win.locator('.wiz-form label:text("位点") + select').selectOption('top');
await win.waitForTimeout(1200);
await win.locator('[data-k="b-save"]').click();
await win.locator('.save-modal .chip', { hasText: '项目根目录' }).click();
await win.locator('[data-k="sd-name"]').fill('Cu100_CO_top.vasp');
await win.locator('[data-k="sd-ok"]').click();
await win.waitForTimeout(1500);
check('表面已保存', fs.existsSync(path.join(proj, 'Cu100_CO_top.vasp')));
await shot('08-surface-opened');
await win.evaluate(() => window.__qf.openBuilder({ kind: 'crystal' }));
await win.locator('.wiz-form label:text("材料") + select').selectOption('TiO2');
await win.waitForTimeout(1200);
await shot('09-builder-crystal');
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

// ---------- AI 建模 ----------
const ask = async (text, doneRe, confirms = 1) => {
  await win.locator('#chat-text').fill(text);
  await win.keyboard.press('Enter');
  for (let i = 0; i < confirms; i++) {
    const card = win.locator('.confirm-card:not(.done)').first();
    await card.waitFor({ timeout: 30000 });
    await win.waitForTimeout(700);
    await card.locator('.btn.primary').click();
    await card.evaluate(el => el.classList.add('done'));
  }
  await win.locator('.msg.ai', { hasText: doneRe }).last().waitFor({ timeout: 30000 });
};
await ask('帮我建一个咖啡因分子并生成 Gaussian 优化输入', '已写入', 2);
await shot('10-ai-caffeine');
check('AI 写入咖啡因 Gaussian 输入', fs.existsSync(path.join(proj, 'caffeine_opt', 'job.gjf')) && /B3LYP\/def2SVP/.test(fs.readFileSync(path.join(proj, 'caffeine_opt', 'job.gjf'), 'utf8')));
await ask('建 Pt(111) 表面，在 fcc 位放 CO，生成 VASP 输入并提交', '已提交', 3);
await shot('11-ai-pt-co-submitted');
check('AI 生成表面并提交', fs.existsSync(path.join(proj, 'Pt111_CO_fcc', 'INCAR')) && fs.existsSync(path.join(proj, 'structures', 'Pt111_CO_fcc.vasp')));
await ask('把 water.xyz 里的一个 H 换成 F', '已生成', 1);
check('AI 编辑结构', fs.existsSync(path.join(proj, 'HOF.xyz')) && /F/.test(fs.readFileSync(path.join(proj, 'HOF.xyz'), 'utf8')));
await shot('12-ai-edit');

console.log('\n错误：\n' + (errors.join('\n') || '无'));
await app.close(); sshd.close(); llm.close();
process.exit(errors.length ? 1 : 0);
