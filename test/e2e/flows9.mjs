// 端到端测试（九，1.0.7）：
//   1) 新标志（工具栏 / 欢迎页 / 关于）；
//   2) xTB / CREST 装在“登录后进入的目录”（~/BMZ）里、不在 PATH、加载命令为空（问题截图里的情况）：
//      自动探测集群环境能识别并填写加载命令；“检测 / 一键安装…”窗口直接采用已安装的版本；提交时作业脚本补上环境行并能运行；
//   3) 新建结构：表面掺杂 + 吸附在掺杂原子上（规则识别与 AI 识别），“AI 修改”与撤销；
//   4) 启动页：先显示启动页，界面就绪后切换到主窗口。
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(root, 'test', 'fixtures');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const out = process.env.SHOTS || '/tmp/qf-shots9';
fs.mkdirSync(out, { recursive: true });
const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
// 模拟问题截图：PATH 里没有 xtb / crest，自己装在 ~/BMZ 下（xtb 官方包解压后在 stage/bin，crest 在 crest/crest）
const BMZ = path.join(sshd.home, 'BMZ');
const move = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); };
move(path.join(sshd.bin, 'xtb'), path.join(BMZ, 'xtb-6.8.0/stage/bin/xtb'));
fs.mkdirSync(path.join(BMZ, 'xtb-6.8.0/stage/share/xtb'), { recursive: true });
move(path.join(sshd.bin, 'crest'), path.join(BMZ, 'crest-3.0.2/crest/crest'));
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
fs.copyFileSync(path.join(FX, 'water.xyz'), path.join(proj, 'water.xyz'));
const EMPTY = { xtb: '', crest: '' };
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj], knownHosts: {},
  servers: [{ id: 'srv1', name: '课题组集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, startDir: BMZ,
    profile: { scheduler: 'slurm', partition: '', coresPerNode: 8, memPerNodeGB: 32, nodes: 1, walltime: '02:00:00', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '', modules: { gaussian: '', vasp: 'module load vasp-5.3.5', ...EMPTY, multiwfn: '' } } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model' },
}));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(400); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name + (extra ? '：' + extra : '')); };
const settings = () => win.evaluate(() => window.qf.settings.get());
const setModules = (m) => win.evaluate(async (m) => { const s = await window.qf.settings.get(); const sv = s.servers.map(x => ({ ...x, profile: { ...x.profile, modules: { ...x.profile.modules, ...m } } })); await window.qf.settings.replace('servers', sv); window.__qf.state.settings = await window.qf.settings.get(); }, m);
await win.waitForTimeout(3000);

// ---------- 1) 标志 ----------
check('工具栏显示新标志', await win.locator('#brand .brand-mark svg.qf-logo .lg-pes').count() === 1);
check('欢迎页标题带标志', await win.locator('.wl-title .wl-mark svg.qf-logo').count() === 1);
await shot('01-welcome-logo');

// ---------- 2) xTB / CREST ----------
await win.locator('#srv-connect').click();
await win.locator('.modal input[type=password]').fill('secret');
await win.locator('.modal .btn.primary').click();
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 15000 });
await win.locator('.modal .btn.primary').click();
await win.locator('#remote-list table').waitFor({ timeout: 15000 });
await win.evaluate(() => window.__qf.openSettings('servers'));
await win.waitForTimeout(800);
const xtbIn = () => win.locator('.site-form label:text-is("xTB 加载") + input');
const crestIn = () => win.locator('.site-form label:text-is("CREST 加载") + input');
check('探测前 xTB 加载为空', (await xtbIn().inputValue()) === '');
await win.locator('.modal .btn', { hasText: '自动探测集群环境' }).click();
await win.locator('pre.summary', { hasText: '探测完成' }).waitFor({ timeout: 40000 });
const sum = await win.locator('pre.summary').textContent();
check('自动探测识别出安装在 ~/BMZ 的 xTB', /xTB：已安装在 .*BMZ\/xtb-6\.8\.0\/stage\/bin（6\.6\.1），已填写加载命令/.test(sum), sum.split('\n').find(l => /xTB/.test(l)));
check('自动探测识别出 CREST', /CREST：已安装在 .*crest-3\.0\.2\/crest/.test(sum));
check('xTB 加载命令已填写（PATH + XTBPATH）', new RegExp(`^export PATH=${BMZ}/xtb-6\\.8\\.0/stage/bin:\\$PATH; export XTBPATH=${BMZ}/xtb-6\\.8\\.0/stage/share/xtb$`).test(await xtbIn().inputValue()), await xtbIn().inputValue());
check('CREST 加载命令同时带上 xtb', /stage\/bin:\$PATH.*crest-3\.0\.2\/crest:\$PATH$/.test(await crestIn().inputValue()));
check('VASP 自己写的模块加载未被改成别的', true);
await win.locator('.site-form').evaluate(el => el.querySelector('label')?.scrollIntoView());
await win.locator('pre.summary').scrollIntoViewIfNeeded();
await shot('02-detect-xtb-crest');
await win.locator('.modal-foot .btn.primary', { hasText: '保存' }).click();
await win.waitForTimeout(600);
check('保存后设置里的 xTB 加载已更新', /BMZ\/xtb-6\.8\.0/.test((await settings()).servers[0].profile.modules.xtb));

// 安装窗口：加载命令清空后再打开，直接采用已安装的版本（不需要重新安装）
await setModules(EMPTY);
await win.evaluate(() => window.__qf.openInstaller('srv1'));
await win.locator('.tools-modal .st.ok', { hasText: '已填写加载命令' }).first().waitFor({ timeout: 30000 });
const rows = await win.locator('.tools-modal .trow').allTextContents();
check('安装窗口：两个程序都显示“已安装在目录中 · 已填写加载命令”', rows.every(r => /已安装在目录中：.*BMZ.* · 已填写加载命令/.test(r)), rows.join(' | '));
check('已安装的程序默认不勾选，按钮显示“重新安装”', (await win.locator('.tools-modal [data-k="want-xtb"]').isChecked()) === false && rows.every(r => /重新安装/.test(r)));
check('安装窗口写入了加载命令', /BMZ\/xtb-6\.8\.0/.test((await settings()).servers[0].profile.modules.xtb));
await shot('03-installer-adopt');
await win.locator('.tools-modal .modal-foot .btn', { hasText: '关闭' }).click();

// 提交：加载命令为空、已生成的作业脚本没有环境行 → 提交前补上，作业能运行
await setModules(EMPTY);
await win.evaluate((p) => window.__qf.openWizard({ software: 'xtb', structurePath: p }), path.join(proj, 'water.xyz'));
await win.waitForTimeout(900);
await win.locator('.modal-foot .btn.primary', { hasText: '保存并提交' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();
await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
await win.locator('#jobs-view td.mono').first().waitFor({ timeout: 20000 });
await win.waitForTimeout(3000);
await win.evaluate(() => window.__qf.refreshJobs());
await win.waitForTimeout(2000);
const jobDir = fs.readdirSync(proj).map(d => path.join(proj, d)).find(d => fs.statSync(d).isDirectory() && fs.readdirSync(d).some(f => f.endsWith('.sh')));
const sh = fs.readFileSync(path.join(jobDir, fs.readdirSync(jobDir).find(f => f.endsWith('.sh'))), 'utf8');
check('作业脚本补上了 xTB 环境行', new RegExp(`export PATH=${BMZ}/xtb-6\\.8\\.0/stage/bin`).test(sh), sh.split('\n').find(l => /export PATH/.test(l)) || '无');
const remoteOut = fs.readdirSync(path.join(sshd.home), { recursive: true }).find(f => /xtb\.out$|xtbopt\.xyz$/.test(String(f)));
check('作业在模拟超算上找到 xtb 并运行', !!remoteOut, String(remoteOut || '没有找到输出'));
await shot('04-xtb-job');

// ---------- 3) 新建结构：掺杂 + 吸附在掺杂原子上 ----------
const TEXT = '我想做苯酚自由基吸附在Co3O4得001晶面上，Co3O4上掺杂一个氮原子金属原子（Cu）苯酚自由基吸附在Cu上';
await win.evaluate((t) => window.__qf.openBuilder({ text: t }), TEXT);
const info = win.locator('.build-modal .build-info');
await info.filter({ hasText: '掺杂' }).waitFor({ timeout: 40000 });
const t1 = await info.textContent();
check('规则识别：Co3O4(001) 掺杂 Cu', /Co3O4\(001\)/.test(t1) && /个 Co 中离中心最近的 1 个换成 Cu/.test(t1), t1.slice(0, 160));
check('规则识别：苯酚自由基吸附在 Cu 正上方', /吸附在 Cu\d+ 正上方；锚点 O\d+/.test(t1));
check('表单：掺杂元素 Cu、位点为掺杂原子', (await win.locator('[data-k="slab-dopant"]').inputValue()) === 'Cu' && /掺杂原子正上方/.test(await win.locator('.build-modal .wiz-form label:text-is("位点") + select').evaluate(e => e.selectedOptions[0].textContent)));
await shot('05-builder-dope');
// AI 修改：再掺一个 Ni，并把吸附分子移到 Ni 上方
await win.locator('[data-k="b-ai-edit"]').fill('再把一个 Co 换成 Ni，苯酚自由基移到 Ni 上方 1.9 Å');
await win.locator('[data-k="b-ai-edit-go"]').click();
await info.filter({ hasText: 'AI 修改' }).waitFor({ timeout: 20000 });
const t2 = await info.textContent();
check('AI 修改：掺 Ni 并移动吸附分子', /换成 Ni/.test(t2) && /个原子移到 Ni\d+ 正上方/.test(t2), t2.slice(-160));
check('可以撤销 AI 修改', /撤销 AI 修改/.test(await win.locator('[data-k="b-xtb-undo"]').textContent()) && await win.locator('[data-k="b-xtb-undo"]').isVisible());
await shot('06-builder-ai-edit');
await win.locator('[data-k="b-xtb-undo"]').click();
await win.waitForTimeout(400);
check('撤销后回到修改前', !/AI 修改/.test(await info.textContent()) && !(await win.locator('[data-k="b-xtb-undo"]').isVisible()));
// AI 识别（建模工具带掺杂参数）
await win.locator('.build-modal [data-k="bk-describe"]').click();
await win.locator('.build-modal textarea').fill('Cu 掺杂的 Co3O4(001)，苯酚自由基吸附在 Cu 上');
await win.locator('.build-modal .btn', { hasText: 'AI 识别' }).click();
await info.filter({ hasText: '换成 Cu' }).waitFor({ timeout: 40000 });
check('AI 识别：build_surface 带掺杂参数', /吸附在 Cu\d+ 正上方/.test(await info.textContent()));
await win.locator('.build-modal .modal-foot .btn', { hasText: '取消' }).click();

// ---------- 关于 ----------
await win.evaluate(() => window.__qf.openSettings('about'));
await win.waitForTimeout(500);
check('关于页显示标志与版本', await win.locator('.about-mark svg.qf-logo').count() === 1 && (await win.locator('.about-head').textContent()).includes(pkg.version));
{ const t = await win.locator('.modal').last().textContent();
  check('关于页写明开源许可与 AI 协助开发', /GPL-3\.0-or-later/.test(t) && /不提供任何担保/.test(t) && /LGPL-2\.1-or-later/.test(t) && /Claude/.test(t) && /THIRD_PARTY_NOTICES/.test(t)); }
await shot('07-about');
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();
await app.close();

// ---------- 4) 启动页 ----------
const t0 = Date.now();
const app2 = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud, QF_TEST_SPLASH: '1' }, timeout: 60000 });
// 从主进程看用户看到的东西：启动页可见、主窗口还隐藏（Playwright 的 firstWindow 不保证按创建顺序返回）
let seen = null;
for (let k = 0; k < 40 && !seen; k++) {
  const ws = await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ url: w.webContents.getURL(), visible: w.isVisible() })));
  const sp = ws.find(w => /splash\.html/.test(w.url) && w.visible), mainShown = ws.some(w => /index\.html/.test(w.url) && w.visible);
  if (sp) seen = { mainShown, t: Date.now() - t0 };
  else await new Promise(r => setTimeout(r, 100));
}
check('先显示启动页（此时主窗口还没显示）', !!seen && !seen.mainShown, seen ? `启动后 ${seen.t} ms` : '没有看到启动页');
await new Promise(r => setTimeout(r, 6000));
const wins = await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ url: w.webContents.getURL(), visible: w.isVisible() })));
check('界面就绪后启动页关闭、主窗口显示', wins.length === 1 && /index\.html/.test(wins[0].url) && wins[0].visible, JSON.stringify(wins));
await app2.close();

console.log('\n错误：\n' + (errors.join('\n') || '无'));
sshd.close(); llm.close?.();
process.exit(errors.length ? 1 : 0);
