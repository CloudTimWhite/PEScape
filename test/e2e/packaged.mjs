// 打包后冒烟测试：启动打包好的可执行文件（asar），检查界面、编辑器与 3D 视窗能否加载
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const exe = process.argv[2];
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
fs.copyFileSync(new URL('../fixtures/POSCAR', import.meta.url), path.join(proj, 'POSCAR'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ onboarded: true, recentProjects: [proj] }));
const app = await electron.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu', ...(process.env.EXTRA ? process.env.EXTRA.split(' ') : [])], env: { ...process.env, QF_TEST_USERDATA: ud } });
const win = await app.firstWindow();
const errs = [];
win.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
win.on('pageerror', e => errs.push(e.message));
await win.waitForTimeout(3500);
await win.locator('#local-tree .row', { hasText: 'POSCAR' }).click();
await win.waitForTimeout(1500);
const ok = await win.evaluate(() => ({ monaco: !!window.monaco, editors: document.querySelectorAll('.monaco-editor').length, canvas: !!document.querySelector('#viewer3d canvas'), info: document.querySelector('#viewer-info').textContent }));
console.log(JSON.stringify(ok));
// 打包后 openchemlib（asar 内的 ES 模块 + resources.json）能否加载并建分子
await win.evaluate(() => window.__qf.openBuilder({ kind: 'molecule' }));
await win.locator('.chip', { hasText: '咖啡因' }).click();
await win.waitForTimeout(3000);
console.log('packaged builder:', await win.locator('.build-info').textContent());
await win.screenshot({ path: '/tmp/qf-packaged.png' });
console.log('errors:', errs.join('\n') || '无');
await app.close();
