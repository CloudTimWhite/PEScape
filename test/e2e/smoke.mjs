// 冒烟测试：启动 Electron，收集控制台错误并截图
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const out = process.argv[2] || '/tmp/qf-shots';
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${m.type()}] ${m.text()}`); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + '\n' + e.stack));
await win.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
await win.waitForTimeout(4000);
await win.screenshot({ path: path.join(out, '01-start.png') });
console.log(errors.join('\n') || '无错误');
await app.close();
