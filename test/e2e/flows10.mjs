// 端到端测试（十，1.0.7）：下拉选项是否完整、选了一项之后其他选项还在（以前的 <input list> 只显示与当前值匹配的项）。
// 从用户角度：新建计算向导的泛函 / 基组 / 溶剂、键盘操作、自带基组的方法、VASP 泛函、参数面板、AI 模型名。
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(root, 'test', 'fixtures');
const out = process.env.SHOTS || '/tmp/qf-shots10';
fs.mkdirSync(out, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
for (const f of ['water.xyz', 'POSCAR', 'ch3.gjf']) fs.copyFileSync(path.join(FX, f), path.join(proj, f));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ onboarded: true, recentProjects: [proj], llm: { provider: 'deepseek', model: 'deepseek-chat', strongModel: 'deepseek-reasoner' } }));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(350); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name + (extra ? '：' + extra : '')); };
const items = () => win.locator('.combo-pop .combo-item');
const popOpen = async () => (await win.locator('.combo-pop').count()) === 1;
// 预览区默认是“3D 预览”：切到输入文件（.gjf / INCAR）再读文本
const preview = async () => {
  if (!(await win.locator('.wiz-prev textarea').isVisible().catch(() => false))) await win.locator('.wiz-prev .ftabs div').filter({ hasText: /\.gjf$|^INCAR/ }).first().click();
  await win.waitForTimeout(150);
  return win.locator('.wiz-prev textarea').inputValue();
};
await win.waitForTimeout(3000);

// ---------- 新建计算：Gaussian ----------
await win.evaluate((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'water.xyz'));
await win.waitForTimeout(900);
const method = win.locator('[data-k="w-method"]');
check('泛函初值为 B3LYP', (await method.inputValue()) === 'B3LYP');
await method.click();
await win.waitForTimeout(200);
const n0 = await items().count();
check('点开泛函：显示全部方法（不只是包含 B3LYP 的两项）', n0 >= 100, `${n0} 项`);
check('分组显示', (await win.locator('.combo-pop .combo-group').count()) >= 7);
check('当前值打勾', (await win.locator('.combo-pop .combo-item.cur .combo-v').textContent()) === 'B3LYP');
await shot('01-method-all');
// 用户截图里的操作：选 CAM-B3LYP，然后再点开
await win.locator('.combo-pop .combo-item', { hasText: 'CAM-B3LYP' }).first().click();
await win.waitForTimeout(500);
check('选中 CAM-B3LYP', (await method.inputValue()) === 'CAM-B3LYP' && !(await popOpen()));
check('预览输入里是 CAM-B3LYP', /#p CAM-B3LYP\/def2SVP/.test(await preview()));
await method.click();
await win.waitForTimeout(200);
check('选了 CAM-B3LYP 之后再点开，其他方法都还在（以前只剩它自己）', (await items().count()) === n0, `${await items().count()} 项`);
check('列表滚到当前项', await win.locator('.combo-pop .combo-item.cur').isVisible());
await shot('02-method-reopen');
// 打字过滤；中文说明也能搜
await method.fill('m06');
await win.waitForTimeout(200);
const filtered = await win.locator('.combo-pop .combo-item .combo-v').allTextContents();
check('输入 m06 只显示 M06 系列', filtered.length >= 4 && filtered.every(v => /m06/i.test(v)), filtered.join(' '));
await win.keyboard.press('Escape');
await method.fill('');
await method.press('ArrowDown');
await win.waitForTimeout(150);
check('空框按 ↓ 打开全部', (await items().count()) === n0);
await method.fill('能垒');
await win.waitForTimeout(150);
check('按中文说明搜索（“能垒”找到 BMK / M06-2X）', (await win.locator('.combo-pop .combo-v').allTextContents()).some(v => /BMK|M062X/.test(v)));
await win.keyboard.press('Escape');
await method.fill('M062X');
await method.press('Enter');
await win.waitForTimeout(500);
check('键盘输入回车确认', (await method.inputValue()) === 'M062X' && /#p M062X\/def2SVP Opt Freq\n/.test(await preview()), (await preview()).split('\n').find(l => l.startsWith('#')));
// 列表外的写法也可以
await method.fill('UB3LYP');
await method.press('Tab');
await win.waitForTimeout(500);
check('列表外的写法（UB3LYP）照样使用', /#p UB3LYP\/def2SVP/.test(await preview()));
// 自带基组的方法
await method.click(); await method.fill('PM6'); await method.press('Enter');
await win.waitForTimeout(700);
check('PM6：基组行说明“自带基组”，路由行不写基组', /自带基组/.test(await win.locator('.wiz-form').textContent()) && /#p PM6 Opt Freq/.test(await preview()));
await shot('03-pm6');
await win.locator('[data-k="w-method"]').click(); await win.locator('[data-k="w-method"]').fill('wB97XD'); await win.locator('[data-k="w-method"]').press('Enter');
await win.waitForTimeout(700);
const basis = win.locator('[data-k="w-basis"]');
check('换回 wB97XD 后基组行恢复', await basis.count() === 1);
await basis.click(); await win.waitForTimeout(200);
const nb = await items().count();
check('基组：显示全部（≥ 55 种，分 Pople / def2 / Dunning / 赝势…）', nb >= 55, `${nb} 项`);
await win.locator('.combo-pop .combo-item', { hasText: '6-311++G(2d,2p)' }).click();
await win.waitForTimeout(400);
check('选基组 6-311++G(2d,2p)', /wB97XD\/6-311\+\+G\(2d,2p\)/.test(await preview()));
await basis.click(); await win.waitForTimeout(150);
check('选了基组后再点开仍是全部', (await items().count()) === nb);
await win.keyboard.press('Escape');
// 溶剂：完整的 Gaussian 溶剂表，可按中文搜
const solv = win.locator('[data-k="w-solvent"]');
await solv.click(); await win.waitForTimeout(200);
const ns = await items().count();
check('溶剂：气相 + Gaussian 溶剂表全部', ns >= 180, `${ns} 项`);
await solv.fill('甲醇'); await win.waitForTimeout(150);
await win.locator('.combo-pop .combo-item').first().click();
await win.waitForTimeout(400);
check('按中文“甲醇”选到 Methanol', (await solv.inputValue()) === 'Methanol' && /SCRF=\(SMD,Solvent=Methanol\)/.test(await preview()));
await shot('04-solvent');
const disp = await win.locator('.wiz-form label:text-is("色散") + select option').allTextContents();
check('色散含 D2 / PFD', disp.some(x => /D2/.test(x)) && disp.some(x => /PFD/.test(x)), disp.join(' / '));
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

// ---------- 新建计算：VASP ----------
await win.evaluate((p) => window.__qf.openWizard({ software: 'vasp', structurePath: p }), path.join(proj, 'POSCAR'));
await win.waitForTimeout(1000);
const gga = win.locator('.wiz-form label:text-is("泛函") + select');
const go = await gga.locator('option').allTextContents();
check('VASP 泛函：GGA / meta-GGA / 杂化 / 非局域 vdW 共 14 种', go.length === 14 && ['HSE06', 'r2SCAN', 'optB86b-vdW', 'PBE0'].every(x => go.some(o => o.startsWith(x))), go.map(o => o.split('（')[0]).join(' '));
await gga.selectOption('HSE06');
await win.waitForTimeout(800);
const inc = await preview();
check('选 HSE06：INCAR 写好 LHFCALC / HFSCREEN / ALGO=Damped', /LHFCALC\s*=\s*\.TRUE\./.test(inc) && /HFSCREEN\s*=\s*0\.2/.test(inc) && /ALGO\s*=\s*Damped/.test(inc), inc.split('\n').filter(l => /GGA|LHF|HFS|ALGO/.test(l)).join(' | '));
check('杂化泛函有计算量提醒', /计算量/.test(await win.locator('.wiz-form').textContent()));
await gga.selectOption('OPTB86B');
await win.waitForTimeout(800);
check('选 optB86b-vdW：写 LUSE_VDW，色散行说明不再加 IVDW', /LUSE_VDW\s*=\s*\.TRUE\./.test(await preview()) && !/IVDW/.test(await preview()) && /已含非局域色散/.test(await win.locator('.wiz-form').textContent()));
const ivdwOpts = async () => { await gga.selectOption('PE'); await win.waitForTimeout(500); return win.locator('.wiz-form label:text-is("色散修正") + select option').allTextContents(); };
const iv = await ivdwOpts();
check('VASP 色散含 D2 / D3 / D4 / TS / MBD / dDsC', ['D2', 'D3(BJ)', 'D4', 'TS', 'MBD', 'dDsC'].every(x => iv.some(o => o.includes(x))), iv.join(' / '));
await shot('05-vasp-functional');
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

// ---------- 参数面板（已有的 gjf） ----------
await win.evaluate((p) => window.__qf.openFile(p), path.join(proj, 'ch3.gjf'));
await win.waitForTimeout(1200);
await win.evaluate(() => window.__qf.emit('inspector', { tab: 'params' }));
await win.waitForTimeout(800);
const im = win.locator('#inspector [data-k="method"]');
await im.click(); await win.waitForTimeout(200);
check('参数面板的泛函也显示全部', (await items().count()) >= 100, `${await items().count()} 项`);
await win.locator('.combo-pop .combo-item', { hasText: 'TPSSh' }).first().click();
await win.waitForTimeout(900);
check('参数面板选 TPSSh 进入待确认修改', await win.locator('.pend-bar:not(.hidden)').count() === 1 && /TPSSh/.test(await win.locator('.pend-bar').textContent()));
await shot('06-inspector');

// ---------- 设置：AI 模型名 ----------
await win.evaluate(() => window.__qf.openSettings('ai'));
await win.waitForTimeout(600);
const mdl = win.locator('.modal label:text-is("快速模型") + div .combo input');
check('AI 模型名改为可选可输的下拉框', await mdl.count() === 1 && (await mdl.inputValue()) === 'deepseek-chat');
await mdl.click(); await win.waitForTimeout(200);
check('模型下拉显示服务商的模型（不过滤）', (await items().count()) >= 2, (await win.locator('.combo-pop .combo-v').allTextContents()).join(' '));
await win.keyboard.press('Escape');
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

console.log('\n错误：\n' + (errors.join('\n') || '无'));
await app.close();
process.exit(errors.length ? 1 : 0);
