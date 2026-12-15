// 端到端测试（六）：1.0.3 新功能
//   结果页能滚动、新的头部；从 Gaussian 结果页一键新建 Multiwfn（自动定位 .fchk、显示结构、结果目录）；结构文件选择器；
//   新建结构：多组分（咖啡因 + Ce4+）、TiO2 表面按 Å 尺寸且板层在底部、AI 识别显示进度、保存位置、保存并建立计算；
//   AI 输入框 @引用高亮；cube 等值面查看；准备波函数对话框排版；xTB / CREST 安装放到后台
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots6';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-t6-'));
fs.mkdirSync(path.join(sshd.home, 'work'), { recursive: true });

const fx = (n) => fs.readFileSync(path.join(root, 'test', 'fixtures', n), 'utf8');
fs.writeFileSync(path.join(proj, 'water.xyz'), '3\nwater\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n');
fs.mkdirSync(path.join(proj, 'gauss_opt'));
// 一个很长的日志：保证结果页需要滚动
fs.writeFileSync(path.join(proj, 'gauss_opt', 'job.log'), fx('opt_freq.log'));
fs.writeFileSync(path.join(proj, 'gauss_opt', 'job.fchk'), `water
SP        RB3LYP                                                      def2SVP
Charge                                     I                0
Multiplicity                               I                1
Atomic numbers                             I   N=           3
           8           1           1
Current cartesian coordinates              R   N=           9
  0.00000000E+00  0.00000000E+00  2.21000000E-01 -0.00000000E+00  1.43000000E+00
 -8.84000000E-01  0.00000000E+00 -1.43000000E+00 -8.84000000E-01
Number of symbols in /Mol/                 I                0
`);
// cube（3×3×3 格点，有正有负）
const vals = Array.from({ length: 27 }, (_, i) => ((i % 7) - 3) * 0.02);
fs.mkdirSync(path.join(proj, 'gauss_opt', 'mwfn_orb'));
fs.writeFileSync(path.join(proj, 'gauss_opt', 'mwfn_orb', 'orb000005.cub'), `Multiwfn cube\n Orbital 5\n    3   -2.0  -2.0  -2.0\n    3    2.0   0.0   0.0\n    3    0.0   2.0   0.0\n    3    0.0   0.0   2.0\n    8    8.0   0.0   0.0   0.2\n    1    1.0   0.0   1.43  -0.88\n    1    1.0   0.0  -1.43  -0.88\n` + vals.map(v => ' ' + v.toExponential(5)).join('\n') + '\n');
fs.writeFileSync(path.join(proj, 'gauss_opt', 'mwfn_orb', 'multiwfn.out'), fx('multiwfn.out'));
fs.mkdirSync(path.join(proj, 'nowfn'));
fs.mkdirSync(path.join(proj, 'models', 'ts'), { recursive: true });
// 1.0.4：fchk 不叫 job 的情况；超算上的波函数
fs.mkdirSync(path.join(proj, 'pc1', 'mwfn'), { recursive: true });
fs.copyFileSync(path.join(proj, 'gauss_opt', 'job.fchk'), path.join(proj, 'pc1', 'PC1_free_opt.fchk'));
fs.writeFileSync(path.join(proj, 'pc1', 'mwfn', 'mwfn_cmds.txt'), '7\n11\n1\nn\n0\nq\n');
fs.writeFileSync(path.join(proj, 'pc1', 'mwfn', 'qf_calc.json'), JSON.stringify({ software: 'multiwfn', name: 'pc1_adch', wavefunction: '../job.fchk', mainLog: 'multiwfn.out', script: 'job.sh' }));
fs.mkdirSync(path.join(sshd.home, 'work', 'calc1'), { recursive: true });
fs.writeFileSync(path.join(sshd.home, 'work', 'calc1', 'PC1_free_K15.fchk'), 'fake fchk');
fs.writeFileSync(path.join(sshd.home, 'work', 'calc1', 'PC1_free_K15.chk'), 'fake chk');
fs.writeFileSync(path.join(proj, 'nowfn', 'mwfn_cmds.txt'), '7\n11\n1\nn\n0\nq\n');
fs.writeFileSync(path.join(proj, 'nowfn', 'qf_calc.json'), JSON.stringify({ software: 'multiwfn', name: 'nowfn', wavefunction: 'job.fchk', mainLog: 'multiwfn.out' }));
const fakeMwfn = path.join(tmp, 'Multiwfn'); fs.writeFileSync(fakeMwfn, '#!/bin/bash\necho Multiwfn\n'); fs.chmodSync(fakeMwfn, 0o755);
// xTB 安装包（本机已下载）
const pk = path.join(tmp, 'pk'); fs.mkdirSync(pk);
const mk = (dir, rel, body) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); fs.chmodSync(p, 0o755); };
mk(path.join(pk, 'x'), 'xtb-dist/bin/xtb', '#!/bin/bash\necho "      * xtb version 6.7.1 (test) compiled by test"\n');
mk(path.join(pk, 'x'), 'xtb-dist/share/xtb/param_gfn2-xtb.txt', 'params\n');
// 加一个大文件让上传有一点时间
fs.writeFileSync(path.join(pk, 'x', 'xtb-dist', 'share', 'xtb', 'pad.bin'), Buffer.alloc(6 * 1048576, 7));
const xtbPkg = path.join(tmp, 'xtb-6.7.1-linux-x86_64.tar.xz');
execFileSync('tar', ['-cJf', xtbPkg, '-C', path.join(pk, 'x'), 'xtb-dist']);

fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'srv1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, startDir: '~/work',
    profile: { scheduler: 'slurm', partition: '', coresPerNode: 8, memPerNodeGB: 32, nodes: 1, walltime: '02:00:00', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model', temperature: 0.2, maxTokens: 2048 },
  ui: { theme: process.env.THEME || 'dark', layout: { side: true, chat: true, panel: true, sideW: 300, chatW: 400, panelH: 240 } },
  local: { multiwfn: { mode: 'local', exe: fakeMwfn, threads: 2 } },
}));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
await app.evaluate(({ BrowserWindow }, [w, hh]) => { BrowserWindow.getAllWindows()[0].setSize(w, hh); }, [W, H]);
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(450); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name + (extra ? '：' + extra : '')); };
const qf = (fn, arg) => win.evaluate(fn, arg);
const until = async (fn, arg, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await qf(fn, arg).catch(() => false)) return true; await win.waitForTimeout(250); } return false; };
const closeModals = () => qf(() => { for (let k = 0; k < 4; k++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
await win.waitForTimeout(3500);

// ---------- 1. 结果页：可以滚动、新的头部 ----------
await qf((p) => window.__qf.openFile(p, { as: 'result' }), path.join(proj, 'gauss_opt', 'job.log'));
await win.locator('#result-view .res-hero:not(.loading)').waitFor({ timeout: 10000 });
const sc = await qf(() => { const v = document.querySelector('#result-view'); const before = v.scrollTop; v.scrollTop = 400; return { sh: v.scrollHeight, ch: v.clientHeight, moved: v.scrollTop - before, ov: getComputedStyle(v).overflowY }; });
check('结果页内容超出时可以滚动', sc.sh > sc.ch && sc.moved > 0 && sc.ov === 'auto', JSON.stringify(sc));
await win.mouse.move(700, 400); await win.mouse.wheel(0, -2000); await win.waitForTimeout(300);
check('鼠标滚轮可以滚回顶部', await qf(() => document.querySelector('#result-view').scrollTop) === 0);
check('头部显示状态与关键指标', /正常结束/.test(await win.locator('.rh-status').textContent()) && await win.locator('.rh-m').count() >= 3);
await shot('01-result-hero');
const wel = await qf(() => getComputedStyle(document.querySelector('#welcome')).overflowY);
check('欢迎页同样可以滚动', wel === 'auto', wel);

// ---------- 2. 结果页 → Multiwfn：自动定位 job.fchk、显示结构、结果目录 ----------
await win.locator('.rh-actions .btn', { hasText: 'Multiwfn 波函数分析' }).click();
await win.locator('.modal', { hasText: '新建计算' }).waitFor({ timeout: 8000 });
await until(() => /job\.fchk/.test(document.querySelector('.wiz-form .wz-cur')?.textContent || ''), null, 8000);
check('自动选中同目录的 job.fchk', /gauss_opt\/job\.fchk/.test(await win.locator('.wiz-form .wz-cur').first().textContent()));
await until(() => [...document.querySelectorAll('.wiz-prev .ftabs div')].some(d => d.textContent === '3D 预览'), null, 8000);
check('Multiwfn 也显示结构 3D 预览', await win.locator('.wiz-prev .ftabs div', { hasText: '3D 预览' }).count() === 1);
check('表单显示结构来源', /H2O|OH2|3 原子/.test(await win.locator('.wiz-form').textContent()));
await until(() => /gauss_opt\/mwfn_adch\//.test(document.querySelector('.wz-out code')?.textContent || ''), null, 5000);
check('“结果保存到”显示计算文件夹', /gauss_opt\/mwfn_adch\//.test(await win.locator('.wz-out code').textContent()), await win.locator('.wz-out code').textContent());
await win.locator('.wiz-prev .ftabs div', { hasText: 'qf_calc.json' }).click();
check('波函数用 ../job.fchk（不复制大文件）', /"\.\.\/job\.fchk"/.test(await win.locator('.wiz-prev textarea').inputValue()));
await win.locator('.wiz-prev .ftabs div', { hasText: '3D 预览' }).click();
await shot('02-mwfn-from-log');
await win.locator('.modal-foot .btn', { hasText: '保存到项目' }).click(); await win.locator('.save-modal [data-k="sc-ok"]').click();
await win.waitForTimeout(1200);
check('Multiwfn 计算文件夹已建立，没有复制 fchk', fs.existsSync(path.join(proj, 'gauss_opt', 'mwfn_adch', 'mwfn_cmds.txt')) && !fs.existsSync(path.join(proj, 'gauss_opt', 'mwfn_adch', 'job.fchk')));

// ---------- 3. 新建计算：结构文件选择器（搜索 + 预览） ----------
await qf(() => window.__qf.openWizard({ software: 'gaussian' }));
await win.locator('.modal [data-k="wiz-pick"]').click();
await win.locator('.picker-modal').waitFor({ timeout: 8000 });
check('选择器按文件夹分组', await win.locator('.pk-sec.dir').count() >= 2);
await win.locator('[data-k="pick-q"]').fill('water');
await win.waitForTimeout(300);
await win.locator('.pk-it', { hasText: 'water.xyz' }).first().click();
await until(() => /H2O|OH2/.test(document.querySelector('.pk-meta')?.textContent || ''), null, 5000);
await shot('03-picker');
await win.locator('.picker-modal .btn.primary', { hasText: '使用这个文件' }).click();
await until(() => /water\.xyz/.test(document.querySelector('.wiz-form .wz-cur')?.textContent || ''), null, 5000);
check('选择器选中的结构进入向导', /water\.xyz/.test(await win.locator('.wiz-form .wz-cur').first().textContent()));
await closeModals(); await win.waitForTimeout(300);

// ---------- 4. 新建结构：咖啡因 + Ce4+（多组分），保存位置与“保存并建立计算” ----------
await qf(() => window.__qf.openBuilder({ text: '我想做咖啡因与高价金属Ce4+之间的反应的过渡态搜索' }));
await win.locator('.build-modal').waitFor({ timeout: 8000 });
await until(() => document.querySelector('.wiz-nav .on')?.textContent.includes('多组分'), null, 8000);
check('描述被识别为多组分体系', await win.locator('.wiz-nav .on').textContent().then(t => /多组分/.test(t)));
await until(() => /Ce/.test(document.querySelector('.build-info')?.textContent || '') && /电荷 4/.test(document.querySelector('.wiz-prev .build-info')?.textContent || ''), null, 20000);
const binfo = await win.locator('.wiz-prev .build-info').textContent();
check('结构同时包含咖啡因与 Ce，电荷 +4', /C8H10CeN4O2|Ce/.test(binfo) && /电荷 4/.test(binfo) && /配位到 Ce/.test(binfo), binfo.slice(0, 200));
check('给出过渡态搜索建议', /QST2|TS,CalcFC/.test(await win.locator('.wiz-prev .issues').textContent()));
await shot('04-builder-complex');
await win.locator('.modal-foot .btn.primary', { hasText: '保存并建立计算' }).click();
// 保存对话框：在文件夹树里展开 models、选 ts
await win.locator('.save-modal .chip', { hasText: '项目根目录' }).click();
await win.locator('.save-modal .ft-row[data-rel="models"]').dblclick();
await win.locator('.save-modal .ft-row[data-rel="models/ts"]').click();
await shot('04b-save-dialog');
await win.locator('[data-k="sd-ok"]').click();
await win.locator('.modal', { hasText: '新建计算' }).waitFor({ timeout: 10000 });
const saved = fs.existsSync(path.join(proj, 'models', 'ts')) ? fs.readdirSync(path.join(proj, 'models', 'ts')) : [];
check('保存到指定文件夹 models/ts', saved.some(n => /\.xyz$/.test(n)), saved.join(','));
const xyz = saved.length ? fs.readFileSync(path.join(proj, 'models', 'ts', saved.find(n => /\.xyz$/.test(n))), 'utf8') : '';
check('xyz 注释行带电荷与多重度', /charge=4 multiplicity=1/.test(xyz), xyz.split('\n')[1]);
await win.waitForTimeout(800);
check('“保存并建立计算”打开向导并带入电荷 4', await win.locator('.wiz-form label:text("电荷 / 多重度") + div input').first().inputValue() === '4');
await closeModals(); await win.waitForTimeout(300);

// ---------- 5. 新建结构：TiO2 (001) 20×20×20 Å，板层在底部，苯氧自由基 O 朝下 ----------
await qf(() => window.__qf.openBuilder({ text: '苯酚自由基吸附在TiO2晶胞001晶面，TiO2为20*20*20埃米' }));
await win.locator('.build-modal').waitFor({ timeout: 8000 });
await until(() => /吸附位点/.test(document.querySelector('.wiz-prev .build-info')?.textContent || ''), null, 25000);
const sinfo = await win.locator('.wiz-prev .build-info').textContent();
check('识别表面 + 吸附 + 尺寸', /锚点 O/.test(sinfo) && /板层在晶胞底部/.test(sinfo), sinfo.slice(0, 260));
await shot('05-builder-tio2');
await win.locator('[data-k="b-save"]').click();
await win.locator('.save-modal .chip', { hasText: '项目根目录' }).click();
await win.locator('.save-modal .ft-row[data-rel="models"]').click();
await win.locator('[data-k="sd-ok"]').click();
await win.waitForTimeout(1500);
const vf = fs.readdirSync(path.join(proj, 'models')).find(n => /\.vasp$/.test(n));
const pos = vf ? fs.readFileSync(path.join(proj, 'models', vf), 'utf8').split('\n') : [];
const cvec = pos[4]?.trim().split(/\s+/).map(Number) || [];
check('c 方向总长约 20 Å', Math.abs((cvec[2] || 0) - 20) < 0.3, String(cvec));
const fz = pos.slice(9).map(l => +l.trim().split(/\s+/)[2]).filter(Number.isFinite);
check('板层在晶胞底部（最低原子分数坐标 < 0.05）', fz.length && Math.min(...fz) < 0.05, String(Math.min(...fz)));

// ---------- 6. 新建结构：AI 识别显示进度 ----------
await qf(() => window.__qf.openBuilder({ kind: 'describe' }));
await win.locator('.build-modal').waitFor({ timeout: 8000 });
await win.locator('.build-modal textarea').fill('苯酚与 Fe3+ 配位');
await win.locator('[data-k="desc-ai"]').click();
await until(() => document.querySelectorAll('.steps .st').length >= 3 && !document.querySelector('.steps .st.run'), null, 25000);
const steps = await win.locator('.steps').first().textContent().catch(() => '');
check('AI 识别分步显示进度', /发给 AI/.test(steps) && /组装多组分体系/.test(steps), steps.slice(0, 200));
await until(() => /Fe/.test(document.querySelector('.wiz-prev .build-info')?.textContent || ''), null, 20000);
check('AI 选择 build_complex 并搭出 Fe3+ 体系', /电荷 3/.test(await win.locator('.wiz-prev .build-info').textContent()));
await shot('06-builder-ai-progress');
await closeModals(); await win.waitForTimeout(300);

// ---------- 7. AI 输入框 @引用高亮 ----------
await win.locator('#chat-text').fill('看一下 @water.xyz 和 @remote:/share/home/x/job.log 还有 @nope.xyz');
await win.waitForTimeout(300);
const hl = await qf(() => ({ l: document.querySelectorAll('#chat-hl .mref.m-local:not(.m-bad)').length, r: document.querySelectorAll('#chat-hl .mref.m-remote').length, b: document.querySelectorAll('#chat-hl .mref.m-bad').length }));
check('本地 / 远程 / 不存在的引用分别高亮', hl.l === 1 && hl.r === 1 && hl.b === 1, JSON.stringify(hl));
const box = await qf(() => { const a = document.querySelector('#chat-text').getBoundingClientRect(), b = document.querySelector('#chat-hl').getBoundingClientRect(); return [a.left - b.left, a.top - b.top, a.width - b.width]; });
check('高亮层与输入框对齐', box.every(v => Math.abs(v) < 1.5), String(box));
await win.locator('#chat-text').click();
await shot('07-chat-highlight');
await win.locator('#chat-text').fill('');

// ---------- 8. cube 等值面 ----------
await qf((p) => window.__qf.emit('view-cube', { path: p }), path.join(proj, 'gauss_opt', 'mwfn_orb', 'orb000005.cub'));
await win.locator('.cube-modal').waitFor({ timeout: 8000 });
await until(() => /格点 3×3×3/.test(document.querySelector('.cube-side')?.textContent || ''), null, 8000);
check('cube 等值面查看器读取格点', /格点 3×3×3/.test(await win.locator('.cube-side').textContent()));
await shot('08-cube');
await closeModals(); await win.waitForTimeout(300);
// Multiwfn 结果页列出生成的 cube
await qf((p) => window.__qf.openFile(p, { as: 'result' }), path.join(proj, 'gauss_opt', 'mwfn_orb', 'multiwfn.out'));
await until(() => !!document.querySelector('.out-files .of.cube'), null, 8000);
check('Multiwfn 结果页列出 .cub 文件', await win.locator('.out-files .of.cube').count() === 1);

// ---------- 9. 准备波函数文件对话框排版 ----------
qf(async (d) => { const m = await import('./js/localrun.js'); m.runMultiwfnLocal(d, { wavefunction: 'job.fchk', server: 'srv1' }); }, path.join(proj, 'nowfn'));
await win.locator('.modal', { hasText: '准备波函数文件' }).waitFor({ timeout: 8000 });
const lay = await qf(() => { const m = [...document.querySelectorAll('.modal')].find(x => /准备波函数文件/.test(x.textContent)); const inp = m.querySelector('[data-k="mwfn-path"]'); const body = m.querySelector('.modal-body'); return { inp: inp.getBoundingClientRect().width, body: body.clientWidth }; });
check('输入框占满对话框宽度（不再挤在左侧窄列）', lay.inp > lay.body * 0.85, JSON.stringify(lay));
await shot('09-wfn-prep');
await closeModals(); await win.waitForTimeout(300);

// ---------- 10. xTB / CREST 安装：关闭窗口后在后台继续，状态栏可查看 ----------
await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 10000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click(); }
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 10000 });
await win.locator('.modal', { hasText: '指纹' }).locator('.btn.primary').click();
await until(() => Object.keys(window.__qf.state.connected || {}).length > 0, null, 15000);
await win.waitForTimeout(600);
await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, xtbPkg);
await qf(() => window.__qf.openInstaller('srv1', { tools: ['xtb'] }));
await win.locator('.tools-modal').waitFor({ timeout: 8000 });
// 1.0.7：已能用的程序默认不勾选；这里测试后台安装，先勾上“重新安装”（等检测完成再勾，避免被检测结果重置）
await win.waitForFunction(() => /已在环境中找到|已安装|没有找到/.test(document.querySelector('.tools-box')?.textContent || ''), null, { timeout: 15000 });
await win.locator('[data-k="want-xtb"]').check();
await win.locator('[data-k="tools-src"]').selectOption('file');
await win.locator('.tools-form .btn', { hasText: '选择…' }).first().click();
await win.waitForTimeout(300);
await win.locator('.modal [data-k="tools-go"]').click();
await win.waitForTimeout(150);
await win.mouse.click(5, 5);     // 点对话框外面
await win.waitForTimeout(300);
check('点外面关闭对话框', await win.locator('.tools-modal').count() === 0);
check('状态栏显示后台安装任务', await until(() => /安装 xTB/.test(document.querySelector('#statusbar')?.textContent || ''), null, 5000));
await shot('10-install-background');
await until(() => /安装完成|安装失败/.test(document.querySelector('#statusbar')?.textContent || ''), null, 60000);
check('后台安装完成后状态栏提示', /xTB \/ CREST 安装完成/.test(await win.locator('#statusbar').textContent()), await win.locator('#statusbar').textContent());
await win.locator('#statusbar .it.click', { hasText: '安装完成' }).click();
await win.locator('.tools-modal').waitFor({ timeout: 5000 });
check('点击状态栏重新打开，日志还在', /完成。/.test(await win.locator('.tools-log').textContent()));
await shot('11-install-reopen');
await win.locator('.tools-modal .btn', { hasText: '关闭' }).click();

// ---------- 12. 乙醛酸 + Ce(IV) + 好多水：配位层合理、没有重叠 ----------
await qf(() => window.__qf.openBuilder({ text: '乙醛酸与Ce(IV)反应的结构，周围要有好多的水' }));
await win.locator('.build-modal').waitFor({ timeout: 8000 });
await until(() => /第一配位层/.test(document.querySelector('.wiz-prev .build-info')?.textContent || ''), null, 30000);
const ginfo = await win.locator('.wiz-prev .build-info').textContent();
check('乙醛酸两齿配位到 Ce，水补满第一配位层、其余在第二层', /两齿螯合/.test(ginfo) && /第一配位层共 8 个配位原子/.test(ginfo) && /第二层/.test(ginfo), ginfo.slice(0, 300));
check('组分里有 12 个水（溶剂）', await win.locator('.cx-row').count() === 3 && (await win.locator('.cx-row').nth(2).textContent()).includes('溶剂'));
check('没有原子过近', !/过近/.test(await win.locator('.wiz-prev .issues').textContent()));
await shot('12-ce-glyoxylic-water');
await win.locator('[data-k="cx-reclean"]').click();
await win.waitForTimeout(2500);
check('“重新整理一次”可用', /第一配位层/.test(await win.locator('.wiz-prev .build-info').textContent()));
await closeModals(); await win.waitForTimeout(300);

// ---------- 13. 新建计算：保存对话框（文件夹树、计算名称 / 输入文件名 / 脚本名），提交窗口显示名称 ----------
await qf((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'water.xyz'));
await win.locator('.wiz-modal').waitFor();
await win.waitForTimeout(800);
await win.locator('.modal-foot .btn', { hasText: '保存到项目' }).click();
await win.locator('.save-modal [data-k="sc-name"]').waitFor();
await win.locator('.save-modal [data-k="sc-name"]').fill('water_test');
check('输入文件名、脚本名、子文件夹名随计算名称变化', await win.locator('[data-k="sc-base"]').inputValue() === 'water_test' && await win.locator('[data-k="sc-script"]').inputValue() === 'water_test.sh' && await win.locator('[data-k="sc-subname"]').inputValue() === 'water_test');
await win.locator('.save-modal .chip', { hasText: '项目根目录' }).click();
await win.locator('.save-modal .ft-row[data-rel="models"]').click();
await win.locator('[data-k="sc-sub"]').uncheck();
await win.waitForTimeout(400);
check('列出将要写入的文件', /water_test\.gjf/.test(await win.locator('.sd-files').textContent()) && /water_test\.sh/.test(await win.locator('.sd-files').textContent()));
await shot('13-save-calc-dialog');
await win.locator('[data-k="sc-ok"]').click();
await win.waitForTimeout(1500);
const mf = fs.readdirSync(path.join(proj, 'models'));
check('按选择的名称保存到 models/（不建子文件夹）', mf.includes('water_test.gjf') && mf.includes('water_test.sh') && mf.includes('qf_calc.json'), mf.join(','));
const wjs = fs.readFileSync(path.join(proj, 'models', 'water_test.sh'), 'utf8');
check('作业脚本里用的是新名称', /< water_test\.gjf > water_test\.log/.test(wjs) && /formchk water_test\.chk water_test\.fchk/.test(wjs));
check('gjf 的 %chk 也用新名称', /%chk=water_test\.chk/i.test(fs.readFileSync(path.join(proj, 'models', 'water_test.gjf'), 'utf8')));
qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'models'));
await win.locator('.submit-modal .sub-id').waitFor({ timeout: 10000 });
const sid = await win.locator('.submit-modal .sub-id').textContent();
check('提交窗口显示作业名、输入、脚本、主要输出', /water_test/.test(sid) && /water_test\.gjf/.test(sid) && /water_test\.sh/.test(sid) && /water_test\.log/.test(sid), sid);
await shot('13b-submit-names');
await closeModals(); await win.waitForTimeout(300);

// ---------- 14. Multiwfn：浏览超算上的波函数 ----------
await qf(() => window.__qf.openWizard({ software: 'multiwfn' }));
await win.locator('.wiz-modal').waitFor();
await win.locator('.wiz-form label:text("来源") + select').selectOption('remote');
await win.locator('[data-k="wiz-pick-remote"]').click();
await win.locator('.rpick [data-k="rp-path"]').fill('~/work/calc1');
await win.locator('.rpick [data-k="rp-path"]').press('Enter');
await win.locator('.rpick .pk-it', { hasText: 'PC1_free_K15.fchk' }).waitFor({ timeout: 8000 });
check('超算文件选择器把 .chk 标为“需 formchk”', /需 formchk/.test(await win.locator('.rpick .pk-it', { hasText: 'PC1_free_K15.chk' }).textContent()));
await shot('14-remote-picker');
await win.locator('.rpick .pk-it', { hasText: 'PC1_free_K15.fchk' }).click();
await win.locator('.rpick [data-k="rp-use"]').click();
await until(() => /PC1_free_K15\.fchk/.test(document.querySelector('.wiz-form .wz-cur.remote')?.textContent || ''), null, 5000);
check('选中的超算路径填入向导', /calc1\/PC1_free_K15\.fchk/.test(await win.locator('.wiz-form .wz-cur.remote').textContent()));
await closeModals(); await win.waitForTimeout(300);

// ---------- 15. 准备波函数：fchk 不叫 job 也能找到，确认后直接用（不下载） ----------
qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'pc1', 'mwfn'));
await win.locator('.modal', { hasText: '准备波函数文件' }).waitFor({ timeout: 10000 });
check('本机找到 PC1_free_opt.fchk', /PC1_free_opt\.fchk/.test(await win.locator('[data-k="wf-local"]').textContent()));
await shot('15-wfn-local');
await win.locator('[data-k="wf-go"]').click();
await win.locator('.modal', { hasText: '在本机运行 Multiwfn' }).waitFor({ timeout: 10000 });
check('计算记录改为 ../PC1_free_opt.fchk', JSON.parse(fs.readFileSync(path.join(proj, 'pc1', 'mwfn', 'qf_calc.json'), 'utf8')).wavefunction === '../PC1_free_opt.fchk');
await closeModals(); await win.waitForTimeout(300);

console.log('\n错误：\n' + (errors.length ? errors.join('\n') : '无'));
await app.close(); sshd.close(); llm.close();
process.exit(errors.length ? 1 : 0);
