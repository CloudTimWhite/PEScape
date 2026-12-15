// 端到端测试（七）：1.0.5 新功能
//   提交窗口“浏览超算…”选远程目录；TS 输入里 Opt 写两遍 → 报错 + 一键合并；编辑区“AI 检查”；标签页右键“定位文件位置”；
//   超算面板 .fchk 右键“使用 wfn 计算”；表面：常用预设、晶面快捷按钮、终止面、二维单层；CREST 输出结果页（构象表）
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots7';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const fx = (n) => fs.readFileSync(path.join(root, 'test', 'fixtures', n), 'utf8');
fs.mkdirSync(path.join(sshd.home, 'work', 'groupA', 'old'), { recursive: true });
fs.mkdirSync(path.join(sshd.home, 'work', 'calc1'), { recursive: true });
fs.writeFileSync(path.join(sshd.home, 'work', 'calc1', 'TS_Ce.fchk'), 'fake fchk');
fs.writeFileSync(path.join(sshd.home, 'work', 'calc1', 'TS_Ce.log'), fx('opt_freq.log'));
// 用户报告的 TS 输入：Opt 写了两遍，Ce + def2
const atoms = ['Ce 0.000 0.000 0.000', 'O 2.45 0.00 0.00', 'O -2.45 0.00 0.00', 'O 0.00 2.45 0.00', 'O 0.00 -2.45 0.00', 'O 0.00 0.00 2.45', 'O 0.00 0.00 -2.45',
  'H 3.05 0.75 0.00', 'H 3.05 -0.75 0.00', 'H -3.05 0.75 0.00', 'H -3.05 -0.75 0.00', 'H 0.75 3.05 0.00', 'H -0.75 3.05 0.00', 'H 0.75 -3.05 0.00', 'H -0.75 -3.05 0.00',
  'H 0.00 0.75 3.05', 'H 0.00 -0.75 3.05', 'H 0.00 0.75 -3.05', 'H 0.00 -0.75 -3.05'];
fs.mkdirSync(path.join(proj, 'C2H27CeO16_ts'));
fs.writeFileSync(path.join(proj, 'C2H27CeO16_ts', 'C2H27CeO16_ts.gjf'), `%nprocshared=8\n%mem=16GB\n%chk=C2H27CeO16_ts.chk\n#p B3LYP/def2QZVP Opt=(TS,CalcFC,NoEigenTest) Freq EmpiricalDispersion=GD3BJ SCRF=(SMD,Solvent=Water) Int=UltraFine Opt=(TS,CalcFC,NoEigenTest)\n\nTS\n\n4 1\n${atoms.join('\n')}\n\n`);
fs.writeFileSync(path.join(proj, 'C2H27CeO16_ts', 'C2H27CeO16_ts.sh'), '#!/bin/bash\n#SBATCH -J C2H27CeO16_ts\n#SBATCH -n 8\ng16 < C2H27CeO16_ts.gjf > C2H27CeO16_ts.log\n');
fs.writeFileSync(path.join(proj, 'C2H27CeO16_ts', 'qf_calc.json'), JSON.stringify({ software: 'gaussian', name: 'C2H27CeO16_ts', input: 'C2H27CeO16_ts.gjf', script: 'C2H27CeO16_ts.sh', mainLog: 'C2H27CeO16_ts.log' }));
fs.writeFileSync(path.join(proj, 'ce_aqua.xyz'), `19\ncharge=4 multiplicity=1\n${atoms.join('\n')}\n`);
fs.mkdirSync(path.join(proj, 'deep', 'a', 'b'), { recursive: true });
fs.writeFileSync(path.join(proj, 'deep', 'a', 'b', 'hidden.xyz'), '3\nwater\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n');
// CREST：输出文件名不是 crest.out，同目录有构象文件
fs.mkdirSync(path.join(proj, 'conf'));
fs.writeFileSync(path.join(proj, 'conf', 'job.out'), fx('crest.out'));
const conf = (dz) => `3\n  -11.38\nO 0 0 ${0.117 + dz}\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n`;
fs.writeFileSync(path.join(proj, 'conf', 'crest_conformers.xyz'), [0, 0.01, 0.02, 0.03].map(conf).join(''));
fs.writeFileSync(path.join(proj, 'conf', 'crest_best.xyz'), conf(0));

fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'srv1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, startDir: '~/work',
    profile: { scheduler: 'slurm', partition: '', coresPerNode: 8, memPerNodeGB: 32, nodes: 1, walltime: '02:00:00', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model', temperature: 0.2, maxTokens: 2048 },
  ui: { theme: process.env.THEME || 'dark', layout: { side: true, chat: true, panel: true, sideW: 300, chatW: 400, panelH: 240 } },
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

// ---------- 1. TS 输入：Opt 写两遍 → 问题面板报错 + 一键合并 ----------
const gjf = path.join(proj, 'C2H27CeO16_ts', 'C2H27CeO16_ts.gjf');
await qf((p) => window.__qf.openFile(p), gjf);
await until(() => (window.__qf.state.problems || []).some(i => /重复/.test(i.msg)), null, 10000);
const probs = await qf(() => window.__qf.state.problems.map(i => i.level + ':' + i.msg));
check('检出 Opt 关键词重复（错误）', probs.some(p => /^error:.*重复/.test(p)), probs.join(' | ').slice(0, 300));
check('检出 Ce 不在 def2 基组里（需 GenECP）', probs.some(p => /Ce/.test(p) && /def2/.test(p)), '');
check('检出 def2-QZVP 计算量过大', probs.some(p => /QZVP/.test(p)), '');
await qf(() => window.__qf.emit('show-panel', 'problems')).catch(() => null);
await win.locator('#problems-view').evaluate(() => null).catch(() => null);
await qf(() => { document.querySelector('#panel .ptab[data-k="problems"], #panel [data-k="problems"]')?.click(); });
await win.locator('[data-k="fix-route"]').first().waitFor({ timeout: 8000 });
await shot('01-dup-route-problem');
await win.locator('[data-k="fix-route"]').first().click();
await win.locator('.pend-bar', { hasText: '合并重复关键词' }).locator('.btn', { hasText: '接受并保存' }).click();
await until((p) => !window.__qf.state.tabs.find(t => t.path === p)?.pending, gjf, 8000);
await win.waitForTimeout(600);
const saved = fs.readFileSync(gjf, 'utf8').split('\n').find(l => l.startsWith('#'));
check('合并后路由行只剩一个 Opt', (saved.match(/\bopt\b/gi) || []).length === 1 && /Opt=\(TS,CalcFC,NoEigenTest\)/i.test(saved), saved);
await until(() => !(window.__qf.state.problems || []).some(i => /重复/.test(i.msg)), null, 6000);
check('合并后不再报重复', !(await qf(() => window.__qf.state.problems.some(i => /重复/.test(i.msg)))));

// ---------- 2. 编辑区 AI 检查 ----------
const nMsg = await win.locator('#chat-log .msg.user, #chat .msg.user').count();
await win.locator('.btn', { hasText: 'AI 检查' }).first().click();
await until((n) => document.querySelectorAll('#chat-log .msg.user, #chat .msg.user').length > n, nMsg, 8000);
const lastUser = await qf(() => { const a = document.querySelectorAll('#chat-log .msg.user, #chat .msg.user'); return a[a.length - 1]?.textContent || ''; });
check('“AI 检查”把文件发给 AI 审查', /AI 检查/.test(lastUser) && /C2H27CeO16_ts\.gjf/.test(lastUser), lastUser.slice(0, 120));
await shot('02-ai-review');

// ---------- 3. 标签页右键：定位文件位置 ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'deep', 'a', 'b', 'hidden.xyz'));
await win.waitForTimeout(600);
check('打开前 deep/a/b 没有展开', await qf((p) => ![...document.querySelectorAll('#local-tree .row')].some(r => r.title === p), path.join(proj, 'deep', 'a', 'b', 'hidden.xyz')));
await win.locator('#tabs .tab', { hasText: 'hidden.xyz' }).click({ button: 'right' });
await win.locator('.ctx-menu div', { hasText: '定位文件位置' }).click();
await until((p) => [...document.querySelectorAll('#local-tree .row')].some(r => r.title === p && r.classList.contains('sel')), path.join(proj, 'deep', 'a', 'b', 'hidden.xyz'), 6000);
check('左侧展开到 deep/a/b 并选中文件', await qf((p) => [...document.querySelectorAll('#local-tree .row')].some(r => r.title === p && r.classList.contains('sel')), path.join(proj, 'deep', 'a', 'b', 'hidden.xyz')));
await shot('03-reveal');

// ---------- 4. 提交窗口：浏览超算选择远程目录 ----------
qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'C2H27CeO16_ts'));
await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 15000 });
check('提交窗口有“浏览超算…”按钮', await win.locator('[data-k="sub-browse"]').count() === 1);
await win.locator('[data-k="sub-browse"]').click();
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 8000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal', { hasText: '登录密码' }).locator('.btn.primary').click(); }
await win.locator('.modal .btn', { hasText: '信任并继续' }).click({ timeout: 8000 }).catch(() => {});
await win.locator('.rpick [data-k="rd-path"]').waitFor({ timeout: 8000 }).catch(async (e) => { await shot('ERR-picker'); console.log(errors.join('\n')); console.log(await qf(() => document.querySelector('.modal:last-of-type')?.textContent?.slice(0, 300))); throw e; });
await win.locator('.rpick .pk-it', { hasText: 'groupA' }).waitFor({ timeout: 8000 });
await win.locator('.rpick .pk-it', { hasText: 'groupA' }).click();
await until(() => /groupA$/.test(document.querySelector('.rpick [data-k="rd-path"]')?.value || ''), null, 6000);
const willBe = await win.locator('.rpick .sd-path').textContent();
check('默认在选中目录里新建同名文件夹', /groupA\/C2H27CeO16_ts$/.test(willBe), willBe);
await shot('04-remote-dir-picker');
await win.locator('.rpick [data-k="rd-ok"]').click();
await win.waitForTimeout(400);
const rv = await qf(() => [...document.querySelectorAll('.modal .sub-map input')].map(i => i.value).join('|'));
check('远程目录填入提交窗口', /work\/groupA\/C2H27CeO16_ts/.test(rv), rv);
await win.locator('[data-k="sub-browse"]').click();
await win.locator('.rpick [data-k="rd-path"]').waitFor({ timeout: 8000 });
await win.locator('.rpick [data-k="rd-direct"]').check();
await win.locator('.rpick [data-k="rd-ok"]').click();
await win.waitForTimeout(400);
const rv2 = await qf(() => [...document.querySelectorAll('.modal .sub-map input')].map(i => i.value).join('|'));
check('勾选“直接用这个目录”时不再追加文件夹', /work\/groupA$/.test(rv2) || /groupA\|/.test(rv2 + '|'), rv2);
await closeModals(); await win.waitForTimeout(400);

// ---------- 5. 超算面板 .fchk 右键 → 使用 wfn 计算 ----------
await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 5000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal', { hasText: '登录密码' }).locator('.btn.primary').click(); }
await until(() => document.querySelectorAll('#remote-list tr').length > 0, null, 15000);
await qf((p) => window.__qf.emit('remote-reveal', { path: p }), path.join(sshd.home, 'work', 'calc1', 'TS_Ce.fchk'));
await win.locator('#remote-list tr', { hasText: 'TS_Ce.fchk' }).waitFor({ timeout: 10000 });
if (await win.locator('.modal-back').count()) { await shot('ERR-modal-open'); console.log('modal:', (await qf(() => [...document.querySelectorAll('.modal')].map(m => m.textContent.slice(0, 80)).join(' || ')))); }
await win.locator('#remote-list tr', { hasText: 'TS_Ce.fchk' }).click({ button: 'right', timeout: 5000 });
check('右键菜单有“使用 wfn（Multiwfn）计算…”', await win.locator('.ctx-menu div', { hasText: '使用 wfn（Multiwfn）计算' }).count() === 1);
await shot('05-remote-fchk-menu');
await win.locator('.ctx-menu div', { hasText: '使用 wfn（Multiwfn）计算' }).click();
await win.locator('.wiz-modal').waitFor({ timeout: 8000 });
await until(() => /TS_Ce\.fchk/.test(document.querySelector('.wiz-form .wz-cur.remote')?.textContent || ''), null, 8000);
check('向导自动选“超算上的波函数”并填好路径', /calc1\/TS_Ce\.fchk/.test(await win.locator('.wiz-form .wz-cur.remote').textContent().catch(() => '')));
await until(() => [...document.querySelectorAll('.wiz-prev .ftabs div')].some(d => d.textContent === '3D 预览'), null, 8000);
check('从同名 .log 读到结构并预览', await win.locator('.wiz-prev .ftabs div', { hasText: '3D 预览' }).count() === 1);
await shot('05b-wizard-remote-wfn');
await closeModals(); await win.waitForTimeout(400);

// ---------- 6. 表面：常用预设、晶面按钮、终止面、二维单层 ----------
await qf(() => window.__qf.openBuilder({ kind: 'surface' }));
await win.locator('.modal [data-k="slab-preset"]').waitFor({ timeout: 8000 });
const nPre = await win.locator('[data-k="slab-preset"] option').count();
check('常用表面预设 ≥ 120 个', nPre > 120, String(nPre));
const ceIdx = await qf(() => [...document.querySelectorAll('[data-k="slab-preset"] option')].find(o => /^CeO2\(111\)/.test(o.textContent))?.value);
await win.locator('[data-k="slab-preset"]').selectOption(ceIdx);
await win.locator('[data-k="slab-term"]').waitFor({ timeout: 8000 });
const termText = () => { const s = document.querySelector('[data-k="slab-term"]'); return s?.options?.[s.selectedIndex]?.textContent || ''; };
await until(() => { const s = document.querySelector('[data-k="slab-term"]'); return /O6Ce3/.test(s?.options?.[s.selectedIndex]?.textContent || ''); }, null, 8000);
const term = await qf(termText);
check('CeO2(111) 预设自动选上下对称的 O 终止', /顶层 O · 底层 O/.test(term), term);
await until(() => /CeO2\(111\) 表面/.test([...document.querySelectorAll('.modal')].pop()?.textContent || ''), null, 8000);
const srcCe = (await win.locator('.modal').last().textContent()).match(/来源：[^。]*/)?.[0] || '';
check('生成的板层与所选终止面一致（顶层 O / 底层 O）', /顶层 O\d* \/ 底层 O\d*，/.test(srcCe), srcCe);
await shot('06-surface-preset');
check('晶面快捷按钮', await win.locator('.mi-chips .chip').count() >= 3);
await win.locator('.modal select').filter({ has: win.locator('option[value="Ru"]') }).first().selectOption('Ru');
await win.locator('.mi-chips .chip', { hasText: '(10-10)' }).waitFor({ timeout: 6000 });
await win.locator('.mi-chips .chip', { hasText: '(0001)' }).click();
await until(() => /Ru\(0001\) 表面/.test([...document.querySelectorAll('.modal')].pop()?.textContent || ''), null, 8000);
check('hcp 用四指数 (0001) 切面', /Ru\(0001\) 表面/.test(await win.locator('.modal').last().textContent()), (await win.locator('.modal').last().textContent()).match(/来源[^。]*/)?.[0]);
await win.locator('.modal select').filter({ has: win.locator('option[value="MoS2"]') }).first().selectOption('MoS2');
await until(() => /MoS2 单层/.test([...document.querySelectorAll('.modal')].pop()?.textContent || ''), null, 8000);
console.log('   2D:', (await win.locator('.modal').last().textContent()).match(/S\d+Mo\d+[^。]*。[^。]*/)?.[0]);
check('二维材料不再要求晶面，直接取一整片', /二维单层材料/.test(await win.locator('.modal').last().textContent()) && /MoS2 单层/.test(await win.locator('.modal').last().textContent()) && !/固定 \d+ 个/.test(await win.locator('.modal').last().textContent()));
await shot('06b-surface-2d');
await closeModals(); await win.waitForTimeout(400);

// ---------- 7. CREST 输出：结果页 + 构象表 ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'conf', 'job.out'));
await win.locator('#result-view .res-hero:not(.loading)').waitFor({ timeout: 10000 });
const hero = await win.locator('#result-view .res-hero').textContent();
check('CREST 输出（文件名 job.out）自动打开结果页', /CREST/.test(hero) && /正常结束/.test(hero), hero.slice(0, 160));
check('头部指标：唯一构象 / 最低构象占比 / G_conf', /唯一构象/.test(hero) && /最低构象占比/.test(hero) && /G_conf/.test(hero));
check('构象系综表格 4 行', await win.locator('.crest-tbl tbody tr').count() === 4);
check('Boltzmann 占比图', await win.locator('#result-view .chart, #result-view svg').count() >= 1);
await shot('07-crest-result');
await win.locator('[data-k="crest-open"]').nth(1).click();
await win.waitForTimeout(800);
check('点“打开”得到第 2 个构象', /crest_conf02\.xyz/.test(await win.locator('#tabs').textContent()));
await qf((p) => window.__qf.openFile(p, { as: 'result' }), path.join(proj, 'conf', 'job.out'));
await win.locator('#result-view .rh-actions .btn', { hasText: '最低构象' }).waitFor({ timeout: 6000 });
check('“最低构象”按钮', true);

// ---------- 8. 新建计算：Ce + def2 → 一键改为 GenECP ----------
await closeModals(); await win.waitForTimeout(300);
await qf((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'ce_aqua.xyz'));
await win.locator('.wiz-modal').waitFor({ timeout: 8000 });
await win.locator('[data-k="fix-genecp"]').waitFor({ timeout: 10000 }).catch(() => {});
check('向导提示 Ce 不在 def2 中并提供“一键改为 GenECP”', await win.locator('[data-k="fix-genecp"]').count() >= 1);
await shot('08-wizard-genecp-issue');
await win.locator('[data-k="fix-genecp"]').first().click();
await win.locator('.ecp-modal [data-k="ecp-ok"]').click();
await win.waitForTimeout(800);
await win.locator('.wiz-prev .ftabs div', { hasText: '.gjf' }).first().click().catch(() => {});
await win.waitForTimeout(300);
const gtxt = await win.locator('.wiz-prev textarea').inputValue().catch(() => '');
check('改为 GenECP 后输入文件含 SDD 赝势段', /\/GenECP/i.test(gtxt) && /^Ce 0\s*\nSDD/m.test(gtxt) && /^O H 0|^H O 0/m.test(gtxt), gtxt.split('\n').slice(3, 4).join(''));
check('改为 GenECP 后不再报 def2 镧系错误', !(await win.locator('.wiz-modal .issue.error').count()) || !/镧系|def2/.test(await win.locator('.wiz-modal .issue.error').allTextContents().then(a => a.join(' '))));
await shot('08b-wizard-genecp-fixed');

console.log('\n错误：\n' + (errors.length ? errors.join('\n') : '无'));
await app.close(); sshd.close(); llm.close();
process.exit(errors.length ? 1 : 0);
