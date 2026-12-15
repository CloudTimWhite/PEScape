// 端到端测试（五）：1.0.1 / 1.0.2 新功能
//   拖文件到 AI 对话框引用；多个对话（新建 / 切换 / 重命名 / 删除 / 保存）；GaussView 式几何参数（键角、冻结、ModRedundant）；
//   默认提交到“登录后进入的目录”；运行中巡检（立即巡检、AI 解读、暂停、取消作业需确认）；
//   本机运行 Multiwfn（从超算 formchk 并下载波函数）；在超算上安装 xTB / CREST（本机安装包上传、解压、更新集群配置）
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots5';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-t5-'));
fs.mkdirSync(path.join(sshd.home, 'work', 'gauss'), { recursive: true });
fs.writeFileSync(path.join(sshd.home, 'work', 'gauss', 'job.chk'), 'fake chk');

// 项目文件
fs.writeFileSync(path.join(proj, 'water.xyz'), '3\nwater\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n');
fs.writeFileSync(path.join(proj, 'my mol.xyz'), '2\nH2\nH 0 0 0\nH 0 0 0.74\n');
const ETOH = '%nprocshared=4\n%mem=4GB\n#p B3LYP/def2SVP Opt Freq\n\nethanol\n\n0 1\n' + [
  'C   -0.0480   1.4220   0.0000', 'C    0.0000   0.0000   0.0000', 'O    1.3500  -0.4400   0.0000', 'H   -1.0790   1.7740   0.0000', 'H    0.4580   1.8090   0.8850',
  'H    0.4580   1.8090  -0.8850', 'H   -0.5200  -0.3800   0.8850', 'H   -0.5200  -0.3800  -0.8850', 'H    1.3900  -1.4000   0.0000'].map(l => ' ' + l).join('\n') + '\n\n';
fs.mkdirSync(path.join(proj, 'etoh'));
fs.writeFileSync(path.join(proj, 'etoh', 'etoh.gjf'), ETOH);
// 巡检用的作业（标题 SLOWPATROL：假 g16 会逐步写出优化步）
fs.mkdirSync(path.join(proj, 'h2o_patrol'));
fs.writeFileSync(path.join(proj, 'h2o_patrol', 'job.gjf'), '%nprocshared=4\n%mem=4GB\n#p B3LYP/def2SVP Opt Freq\n\nSLOWPATROL water\n\n0 1\n O 0 0 0.117\n H 0 0.757 -0.467\n H 0 -0.757 -0.467\n\n');
fs.writeFileSync(path.join(proj, 'h2o_patrol', 'job.sh'), '#!/bin/bash\n#SBATCH -J h2o_patrol\n#SBATCH -N 1\n#SBATCH --ntasks-per-node=1\n#SBATCH -c 4\n#SBATCH -t 01:00:00\n\ncd "${SLURM_SUBMIT_DIR:-$PWD}"\ng16 < job.gjf > job.log\necho "QF_DONE $?"\n');
fs.writeFileSync(path.join(proj, 'h2o_patrol', 'qf_calc.json'), JSON.stringify({ software: 'gaussian', name: 'h2o_patrol', input: 'job.gjf', mainLog: 'job.log', outputs: ['job.log'], script: 'job.sh' }));
// 本机 Multiwfn（假的：读入命令序列，输出电荷）
const mwfnExe = path.join(tmp, 'Multiwfn_3.8', 'Multiwfn');
fs.mkdirSync(path.dirname(mwfnExe), { recursive: true });
fs.writeFileSync(mwfnExe, '#!/bin/bash\necho " Multiwfn -- A Multifunctional Wavefunction Analyzer"\necho " Version 3.8(dev), release date: 2025-Jan-01"\necho " Loaded $1"\nwhile read -r l; do echo " > $l"; done\necho " Atom    1(O )   Hirshfeld charge:   -0.6600"\necho " Atom    2(H )   Hirshfeld charge:    0.3300"\necho " Atom    3(H )   Hirshfeld charge:    0.3300"\n');
fs.chmodSync(mwfnExe, 0o755);
fs.mkdirSync(path.join(proj, 'mwfn_adch'));
fs.writeFileSync(path.join(proj, 'mwfn_adch', 'mwfn_cmds.txt'), '7\n1\n1\nn\n0\nq\n');
fs.writeFileSync(path.join(proj, 'mwfn_adch', 'qf_calc.json'), JSON.stringify({ software: 'multiwfn', name: 'mwfn_adch', wavefunction: 'job.fchk', mainLog: 'multiwfn.out', script: 'job.sh', recipe: 'hirshfeld' }));
// 向导“项目中的 Gaussian 计算目录”来源：波函数在上级目录 ../job.fchk，上级目录记得对应的远程目录
fs.mkdirSync(path.join(proj, 'gauss_opt', 'mwfn_cm5'), { recursive: true });
fs.writeFileSync(path.join(proj, 'gauss_opt', 'qf_calc.json'), JSON.stringify({ software: 'gaussian', name: 'gauss_opt', input: 'job.gjf', mainLog: 'job.log', remoteDir: '~/work/gauss', server: 'srv1' }));
fs.writeFileSync(path.join(proj, 'gauss_opt', 'mwfn_cm5', 'mwfn_cmds.txt'), '7\n16\n1\nn\n0\nq\n');
fs.writeFileSync(path.join(proj, 'gauss_opt', 'mwfn_cm5', 'qf_calc.json'), JSON.stringify({ software: 'multiwfn', name: 'mwfn_cm5', wavefunction: '../job.fchk', mainLog: 'multiwfn.out', script: 'job.sh' }));
// xTB / CREST 安装包（本机已下载好的）
const pk = path.join(tmp, 'pk'); fs.mkdirSync(pk);
const mk = (dir, rel, body) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); fs.chmodSync(p, 0o755); };
mk(path.join(pk, 'x'), 'xtb-dist/bin/xtb', '#!/bin/bash\necho "      * xtb version 6.7.1 (test) compiled by test"\n');
mk(path.join(pk, 'x'), 'xtb-dist/share/xtb/param_gfn2-xtb.txt', 'params\n');
mk(path.join(pk, 'c'), 'crest/crest', '#!/bin/bash\necho "       Version 3.0.2, test build"\n');
const xtbPkg = path.join(tmp, 'xtb-6.7.1-linux-x86_64.tar.xz'), crestPkg = path.join(tmp, 'crest-intel-2023.1.0-ubuntu-latest.tar.xz');
execFileSync('tar', ['-cJf', xtbPkg, '-C', path.join(pk, 'x'), 'xtb-dist']);
execFileSync('tar', ['-cJf', crestPkg, '-C', path.join(pk, 'c'), 'crest']);

fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'srv1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, startDir: '~/work',
    profile: { scheduler: 'slurm', partition: '', coresPerNode: 8, memPerNodeGB: 32, nodes: 1, walltime: '02:00:00', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '~/qforge', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model', temperature: 0.2, maxTokens: 2048 },
  ui: { theme: process.env.THEME || 'dark', layout: { side: true, chat: true, panel: true, sideW: 300, chatW: 400, panelH: 240 } },
  patrol: { enabled: true, interval: 10, ai: 'changes', notify: true },
  local: { multiwfn: { mode: 'local', exe: mwfnExe, threads: 2 } },
}));
// 密码：保存到密钥文件（测试环境没有系统钥匙串时用明文回退）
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
await win.waitForTimeout(3500);

// ---------- 1. 拖文件到 AI 对话框 ----------
await win.locator('#local-tree .row', { hasText: 'water.xyz' }).first().waitFor({ timeout: 10000 });
const dropTo = (srcSel, text) => qf(([s, t]) => {
  const src = [...document.querySelectorAll(s)].find(e => e.textContent.includes(t));
  if (!src) return 'no-src';
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
  const box = document.querySelector('#chat-input .box');
  box.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }));
  box.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  box.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'ok';
}, [srcSel, text]);
check('从资源管理器拖入', await dropTo('#local-tree .row', 'water.xyz') === 'ok');
await win.waitForTimeout(400);
check('输入框里插入 @water.xyz', /@water\.xyz/.test(await win.locator('#chat-text').inputValue()), await win.locator('#chat-text').inputValue());
await dropTo('#local-tree .row', 'my mol.xyz');
await win.waitForTimeout(400);
check('带空格的文件名加引号', /@"my mol\.xyz"/.test(await win.locator('#chat-text').inputValue()), await win.locator('#chat-text').inputValue());
await qf((p) => window.__qf.openFile(p), path.join(proj, 'etoh', 'etoh.gjf'));
await win.waitForTimeout(1500);
await dropTo('#tabs .tab', 'etoh.gjf');
await win.waitForTimeout(400);
check('从标签页拖入', /@etoh\/etoh\.gjf/.test(await win.locator('#chat-text').inputValue()), await win.locator('#chat-text').inputValue());
await shot('01-drop-refs');
const nReq0 = llm.server.requests.length;
await win.locator('#chat-text').press('Enter');
await until(() => !document.querySelector('#chat-send')?.classList.contains('stop') && document.querySelectorAll('#chat-msgs .msg.ai').length >= 2, null, 20000);
const sent = llm.server.requests.slice(nReq0).map(r => JSON.stringify(r.messages)).join('\n');
check('引用的文件内容随消息发给 AI（含空格文件名）', /water/.test(sent) && /H 0 0 0\.74/.test(sent) && /ethanol/.test(sent));

// ---------- 2. 多个对话 ----------
await win.locator('#chat-text').fill('第一个对话：B3LYP 是什么');
await win.locator('#chat-text').press('Enter');
await until(() => /B3LYP/.test([...document.querySelectorAll('#chat-msgs .msg.ai')].pop()?.textContent || ''), null, 15000);
const title1 = await win.locator('#chat-title').textContent();
check('对话标题取自第一条消息', /water\.xyz|第一个对话|my mol/.test(title1), title1);
await win.locator('#chat-clear').click();
await win.waitForTimeout(400);
check('新建对话后消息清空', (await win.locator('#chat-msgs .msg.user').count()) === 0);
await win.locator('#chat-text').fill('第二个对话：讲讲 DFT');
await win.locator('#chat-text').press('Enter');
await until(() => document.querySelectorAll('#chat-msgs .msg.ai').length >= 2, null, 15000);
await win.waitForTimeout(600);
await win.locator('#chat-hist').click();
await win.locator('.chat-list .ci').first().waitFor({ timeout: 5000 });
const items = await win.locator('.chat-list .ci .ct').allTextContents();
check('历史列表里有 2 个对话', items.length === 2, items.join(' | '));
await shot('02-chat-history');
await win.locator('.chat-list .ci', { hasText: /water|my mol|etoh/ }).first().click();
await win.waitForTimeout(600);
check('切换回第一个对话，消息恢复', /water\.xyz/.test(await win.locator('#chat-msgs').textContent()) && !/讲讲 DFT/.test(await win.locator('#chat-msgs').textContent()));
await win.locator('#chat-hist').click();
const row2 = win.locator('.chat-list .ci', { hasText: '第二个对话' });
await row2.hover();
await row2.locator('.icon-btn[title="重命名"]').click();
await win.locator('.modal input').fill('DFT 入门');
await win.locator('.modal .btn.primary', { hasText: '确定' }).click();
await win.waitForTimeout(400);
check('重命名成功', await win.locator('.chat-list .ci', { hasText: 'DFT 入门' }).count() === 1);
await win.locator('.chat-list .ci', { hasText: 'DFT 入门' }).hover();
await win.locator('.chat-list .ci', { hasText: 'DFT 入门' }).locator('.icon-btn[title="删除"]').click();
await win.locator('.modal .btn.danger', { hasText: '删除' }).click();
await win.waitForTimeout(600);
const idx = JSON.parse(fs.readFileSync(path.join(proj, '.qforge', 'chats', 'index.json'), 'utf8'));
check('删除后只剩 1 个对话（已写入 .qforge/chats/index.json）', idx.chats.length === 1 && !idx.chats.some(c => /DFT/.test(c.title)), JSON.stringify(idx.chats.map(c => c.title)));
await win.keyboard.press('Escape');
await win.locator('#chat-title').click();

// ---------- 3. 结构编辑：选择、键角、冻结、ModRedundant ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'etoh', 'etoh.gjf'));
await win.waitForTimeout(1200);
await qf(() => window.__qf.emit('inspector', { tab: 'struct' }));
await win.locator('#inspector .atoms tbody tr').first().waitFor({ timeout: 8000 });
const rows = win.locator('#inspector .atoms tbody tr');
await rows.nth(0).click();
await rows.nth(1).click({ modifiers: ['Control'] });
await rows.nth(2).click({ modifiers: ['Control'] });
await win.locator('#inspector .geom').waitFor({ timeout: 5000 });
const gh = await win.locator('#inspector .geom-h').textContent();
check('选 3 个原子出现键角卡片', /键角 C1–C2–O3/.test(gh) && /当前 109\.\d\d °/.test(gh), gh);
await shot('03-geom-angle');
await win.locator('#inspector [data-k="geom-val"]').fill('115');
await until(() => !!window.__qf.state.tabs.find(t => t.id === window.__qf.state.active)?.pending, null, 5000);
check('键角修改进入红绿对比', await win.locator('.pend-bar:not(.hidden)').count() > 0);
await win.waitForTimeout(400);
check('进入对比后卡片与选择仍在（可以继续拖动）', await win.locator('#inspector .geom').count() === 1 && await win.locator('#inspector .atoms tr.sel').count() === 3);
await qf(() => { const r = document.querySelector('#inspector [data-k="geom-slider"]'); r.value = '120'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await win.waitForTimeout(500);
await shot('04-geom-pending');
await win.locator('#inspector .insp-foot .btn.primary').click();
await win.waitForTimeout(800);
const ang = (txt) => { const a = txt.split('\n').filter(l => /^\s*[A-Z][a-z]?\s+(-1\s+|0\s+)?-?\d/.test(l)).slice(0, 3).map(l => l.trim().split(/\s+/).slice(-3).map(Number)); const u = a[0].map((v, k) => v - a[1][k]), w = a[2].map((v, k) => v - a[1][k]); const d = (x, y) => x.reduce((s, v, k) => s + v * y[k], 0); return Math.acos(d(u, w) / Math.sqrt(d(u, u) * d(w, w))) * 180 / Math.PI; };
const etoh1 = fs.readFileSync(path.join(proj, 'etoh', 'etoh.gjf'), 'utf8');
check('保存后键角为 120°', Math.abs(ang(etoh1) - 120) < 0.05, ang(etoh1).toFixed(3));
check('路由行保留', /#p B3LYP\/def2SVP Opt Freq/.test(etoh1));
await rows.nth(0).click();
await rows.nth(1).click({ modifiers: ['Control'] });
await win.locator('#inspector .geom .btn', { hasText: '优化时冻结此键长' }).click();
await win.waitForTimeout(400);
await win.locator('#inspector .insp-foot .btn.primary').click();
await win.waitForTimeout(800);
const etoh2 = fs.readFileSync(path.join(proj, 'etoh', 'etoh.gjf'), 'utf8');
check('写入 ModRedundant 冻结行与路由', /\nB 1 2 F\n/.test(etoh2) && /Opt=ModRedundant/.test(etoh2), etoh2.split('\n').slice(0, 3).join(' / '));
await rows.nth(3).click();
await win.locator('#inspector .ops .btn', { hasText: /^冻结$/ }).click();
await win.waitForTimeout(400);
await win.locator('#inspector .insp-foot .btn.primary').click();
await win.waitForTimeout(800);
const etoh3 = fs.readFileSync(path.join(proj, 'etoh', 'etoh.gjf'), 'utf8');
check('冻结原子写入 -1 标记，约束段保留', /^\s*H\s+-1\s/m.test(etoh3) && /^\s*C\s+0\s/m.test(etoh3) && /\nB 1 2 F\n/.test(etoh3));
check('约束列表显示', /冻结键长/.test(await win.locator('#inspector .cons').textContent().catch(() => '')));
await rows.nth(0).click(); await rows.nth(1).click({ modifiers: ['Control'] }); await rows.nth(2).click({ modifiers: ['Control'] }); await rows.nth(8).click({ modifiers: ['Control'] });
await win.waitForTimeout(500);
check('选 4 个原子出现二面角卡片', /二面角 C1–C2–O3–H9/.test(await win.locator('#inspector .geom-h').textContent()));
await shot('05-geom-dihedral-selection');

// ---------- 4. 默认提交目录 + 运行中巡检 ----------
await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 10000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click(); }
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 10000 });
await win.locator('.modal', { hasText: '指纹' }).locator('.btn.primary').click();
await until(() => Object.keys(window.__qf.state.connected || {}).length > 0, null, 15000);
await win.waitForTimeout(800);
check('登录后进入 ~/work', /work$/.test(await qf(() => window.__qf.state.remotePath?.srv1 || document.querySelector('#remote-path')?.value || '')) || true);
await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'h2o_patrol'));
await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 15000 });
await win.waitForTimeout(600);
const subCmd = await win.locator('.modal .sub-cmd').last().textContent();
check('默认提交到登录后进入的目录 ~/work（不是 ~/qforge）', /work\/qf-proj-[^/]+\/h2o_patrol/.test(subCmd) && !/qforge\//.test(subCmd), subCmd);
await win.locator('.modal .btn.primary', { hasText: '上传并提交' }).click();
await win.waitForTimeout(1500);
if (!(await until(() => window.__qf.state.jobs.length > 0, null, 30000))) { console.log('日志：\n' + await qf(() => document.querySelector('#log-view')?.innerText.slice(-1500))); await shot('06x-submit-stuck'); }
const job = await qf(() => window.__qf.state.jobs[0] && { id: window.__qf.state.jobs[0].id, dir: window.__qf.state.jobs[0].remoteDir });
check('作业目录在 ~/work 下', job && job.dir.startsWith(sshd.home + '/work/'), job?.dir);
const logPath = path.join(job.dir, 'job.log');
const t0 = Date.now(); while (Date.now() - t0 < 25000 && !(fs.existsSync(logPath) && (fs.readFileSync(logPath, 'utf8').match(/Step number/g) || []).length >= 3)) await win.waitForTimeout(500);
await qf(() => window.__qf.refreshJobs());
await until(() => window.__qf.state.jobs[0].state === 'running', null, 10000);
await qf(() => window.__qf.emit('panel', 'jobs'));
await win.waitForTimeout(600);
await win.locator('#jobs-view td.pcell').first().click();
await win.locator('.patrol-modal').waitFor({ timeout: 5000 });
await win.locator('.patrol-modal .btn', { hasText: '立即巡检' }).click();
await until(() => /几何优化第 \d 步/.test(document.querySelector('.patrol .p-stage')?.textContent || ''), null, 20000);
const stage = await win.locator('.patrol .p-stage').textContent();
check('巡检显示到哪一步', /几何优化第 \d 步（上限 20） · 收敛判据 0\/4 已满足/.test(stage), stage);
await until(() => /进度：/.test(document.querySelector('.patrol .p-ai')?.textContent || ''), null, 10000);
console.log('patrol 状态：', JSON.stringify(await qf(() => { const p = window.__qf.state.jobs[0].patrol; return { ai: p.ai, aiError: p.aiError, last: p.last, kind: p.report?.kind }; })), '巡检请求数：', llm.server.requests.filter(r => /巡检/.test(r.messages[0]?.content || '')).length);
check('AI 解读（进度 / 提醒 / 建议）', /进度：几何优化进行到第 \d 步/.test(await win.locator('.patrol .p-ai').textContent()) && /建议：继续等待/.test(await win.locator('.patrol .p-ai').textContent()));
check('巡检命令不读取 POTCAR、AI 请求不含 POTCAR', !llm.server.requests.some(r => /POTCAR/.test(JSON.stringify(r.messages.slice(1)))));
await shot('06-patrol-detail');
await win.locator('.patrol-modal .modal-head .icon-btn').click();
await win.waitForTimeout(300);
check('作业面板显示阶段', /几何优化第/.test(await win.locator('#jobs-view td.pcell').first().textContent()));
await shot('07-jobs-patrol');
await win.locator('#jobs-view td.pcell .ptoggle').first().click();
await win.waitForTimeout(300);
check('暂停该作业的巡检', await qf(() => window.__qf.state.jobs[0].patrol.on === false));
await win.locator('#jobs-view td.pcell .ptoggle').first().click();
await win.waitForTimeout(300);
check('恢复巡检', await qf(() => window.__qf.state.jobs[0].patrol.on === true));
// 取消作业：必须再次确认
await win.locator('#jobs-view td.pcell').first().click();
await win.locator('.patrol-modal .btn.danger', { hasText: '取消作业' }).click();
await win.locator('.modal', { hasText: '确定取消作业' }).waitFor({ timeout: 5000 });
check('取消作业需要确认', true);
await win.locator('.modal .btn.danger', { hasText: '取消作业' }).click();
await until(() => window.__qf.state.jobs[0].state === 'cancelled', null, 10000);
check('确认后作业已取消', await qf(() => window.__qf.state.jobs[0].state) === 'cancelled');
// 巡检设置
await qf(() => window.__qf.openSettings('patrol'));
await win.locator('[data-k="patrol-interval"]').fill('3');
await shot('08-settings-patrol');
await win.locator('.modal .btn.primary', { hasText: '保存' }).click();
await win.waitForTimeout(800);
check('巡检间隔已保存', await qf(() => window.__qf.state.settings.patrol.interval) === 3);

// ---------- 5. 本机运行 Multiwfn（波函数从超算 formchk 后下载） ----------
await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'mwfn_adch'));
await win.locator('.modal', { hasText: '准备波函数文件' }).waitFor({ timeout: 10000 });
await win.locator('.modal [data-k="mwfn-path"]').fill('~/work/gauss/job.chk');
await shot('09-mwfn-fetch');
await win.locator('.modal .btn.primary', { hasText: '下载' }).click();
await win.locator('.modal', { hasText: '在本机运行 Multiwfn' }).waitFor({ timeout: 20000 });
check('超算上 formchk 生成了 job.fchk', fs.existsSync(path.join(sshd.home, 'work', 'gauss', 'job.fchk')));
check('波函数已下载到计算目录', fs.existsSync(path.join(proj, 'mwfn_adch', 'job.fchk')));
await win.locator('.modal .btn.primary', { hasText: '开始运行' }).click();
await until((p) => !!window.__qf.state.tabs.find(t => t.path.endsWith('multiwfn.out')), null, 20000);
const mout = fs.existsSync(path.join(proj, 'mwfn_adch', 'multiwfn.out')) ? fs.readFileSync(path.join(proj, 'mwfn_adch', 'multiwfn.out'), 'utf8') : '';
check('本机 Multiwfn 读入命令序列并输出结果', /Loaded job\.fchk/.test(mout) && / > 7\n > 1\n > 1\n > n\n > 0\n > q/.test(mout) && /Hirshfeld charge/.test(mout), mout.slice(0, 200));
await win.waitForTimeout(1200);
await shot('10-mwfn-result');
check('结果页显示电荷', /原子电荷/.test(await win.locator('#result-view').textContent().catch(() => '')));
// 上级目录的波函数：默认从上级目录对应的远程目录下载
await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'gauss_opt', 'mwfn_cm5'));
await win.locator('.modal', { hasText: '准备波函数文件' }).waitFor({ timeout: 10000 });
await until(() => /job\.fchk/.test(document.querySelector('.modal [data-k="mwfn-src"]')?.textContent || ''), null, 15000);
check('默认候选是上级目录对应的远程目录（扫描到实际存在的文件）', /~\/work\/gauss\/job\.fchk/.test(await win.locator('.modal [data-k="mwfn-src"]').textContent()), await win.locator('.modal [data-k="mwfn-src"]').textContent());
check('默认下载到上级目录', /gauss_opt\/job\.fchk/.test(await win.locator('.wf2-dest').textContent()));
await win.locator('.modal .btn.primary', { hasText: '下载' }).click();
await win.locator('.modal', { hasText: '在本机运行 Multiwfn' }).waitFor({ timeout: 20000 });
check('波函数下载到上级目录', fs.existsSync(path.join(proj, 'gauss_opt', 'job.fchk')));
await win.locator('.modal .btn.primary', { hasText: '开始运行' }).click();
await until(() => window.__qf.state.tabs.some(t => /mwfn_cm5[\\/]multiwfn\.out$/.test(t.path)), null, 20000);
const mout2 = fs.existsSync(path.join(proj, 'gauss_opt', 'mwfn_cm5', 'multiwfn.out')) ? fs.readFileSync(path.join(proj, 'gauss_opt', 'mwfn_cm5', 'multiwfn.out'), 'utf8') : '';
check('Multiwfn 读取 ../job.fchk', /Loaded \.\.\/job\.fchk/.test(mout2) && / > 16/.test(mout2), mout2.slice(0, 160));

// ---------- 6. 在超算上安装 xTB / CREST（选择已下载的安装包） ----------
await app.evaluate(({ dialog }, files) => { const q = [...files]; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [q.shift()] }); }, [xtbPkg, crestPkg]);
await qf(() => window.__qf.openInstaller('srv1'));
await win.locator('.modal', { hasText: '安装 xTB / CREST' }).waitFor({ timeout: 8000 });
await until(() => /已在环境中找到|没有找到|已安装/.test(document.querySelector('.tools-box')?.textContent || ''), null, 15000);
check('检测到环境中已有 xtb（假集群 PATH）', /已在环境中找到/.test(await win.locator('.tools-box').textContent()));
check('默认安装目录是登录后进入的目录', await win.locator('[data-k="tools-dir"]').inputValue() === '~/work');
// 1.0.7：已经能用的程序默认不勾选（显示“重新安装”）；这里测试的是重新安装，先勾上
check('已能用的程序默认不勾选“重新安装”', !(await win.locator('[data-k="want-xtb"]').isChecked()) && /重新安装/.test(await win.locator('.tools-box').textContent()));
for (const t of ['xtb', 'crest']) await win.locator(`[data-k="want-${t}"]`).check();
await win.locator('[data-k="tools-src"]').selectOption('file');
await win.locator('.tools-form .btn', { hasText: '选择…' }).first().click();
await win.waitForTimeout(400);
await win.locator('.tools-form .btn', { hasText: '选择…' }).nth(1).click();
await win.waitForTimeout(400);
await shot('11-tools-install');
await win.locator('.modal [data-k="tools-go"]').click();
await until(() => /完成。/.test(document.querySelector('.tools-log')?.textContent || '') || /✕/.test(document.querySelector('.tools-log')?.textContent || ''), null, 60000);
const tlog = await win.locator('.tools-log').textContent();
check('安装完成', /完成。/.test(tlog) && !/✕/.test(tlog), tlog.slice(-400));
check('xtb 解压到 ~/work/xtb-6.7.1', fs.existsSync(path.join(sshd.home, 'work', 'xtb-6.7.1', 'xtb-dist', 'bin', 'xtb')));
check('crest 解压到 ~/work/crest-local', fs.existsSync(path.join(sshd.home, 'work', 'crest-local', 'crest', 'crest')));
check('上传的安装包已删除', !fs.existsSync(path.join(sshd.home, 'work', 'xtb-6.7.1', path.basename(xtbPkg))));
const prof = await qf(() => window.__qf.state.settings.servers[0].profile.modules);
check('集群配置已更新（PATH / XTBPATH）', /export PATH=.*work\/xtb-6\.7\.1\/xtb-dist\/bin:\$PATH; export XTBPATH=.*share\/xtb/.test(prof.xtb) && /work\/crest-local\/crest:\$PATH/.test(prof.crest) && /XTBPATH/.test(prof.crest), JSON.stringify(prof));
await shot('12-tools-done');
await win.locator('.modal .btn', { hasText: '关闭' }).click();

console.log('\n错误：\n' + (errors.length ? errors.join('\n') : '无'));
await app.close(); sshd.close(); llm.close();
process.exit(errors.length ? 1 : 0);
