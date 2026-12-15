// 端到端测试（八）：1.0.6 新功能
//   基组 / 赝势方案（SDD、def2-ECP 联网、镧系 4f 进核大核）；保存 / 接受修改 / 提交前强制检查（一键修复、全部自动修复）；
//   问题面板的规则修复；文件夹批量检查；AI 写入前检查（错误退回 AI）；xTB 预优化（本机 / 超算登录节点）；CREST QCG
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots8';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({});
const llm = await startFakeLLM();
// 假的 Basis Set Exchange：返回 gaussian94 格式（与真实导出的结构一致）
const g94 = fs.readFileSync(path.join(root, 'test', 'fixtures', 'bse_def2svp_ce.g94'), 'utf8');
const bseHits = [];
const bse = http.createServer((req, res) => { bseHits.push(req.url); if (/\/api\/basis\/def2-svp\/format\/gaussian94\/\?elements=58$/.test(req.url)) { res.writeHead(200); res.end(g94); } else { res.writeHead(404); res.end('not found'); } });
await new Promise(r => bse.listen(0, '127.0.0.1', r));
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-t8-'));
fs.mkdirSync(path.join(sshd.home, 'work'), { recursive: true });
const corpus = (k, n) => fs.readFileSync(path.join(root, 'test', 'corpus', 'gaussian', k, n), 'utf8');
// Ce(H2O)6 4+（文件注释行带电荷）
const ceaq = corpus('bad', 'user_ts_opt_twice.gjf').split('\n').filter(l => /^\s+(Ce|O|H)\s/.test(l));
fs.writeFileSync(path.join(proj, 'ce_aqua.xyz'), `${ceaq.length}\nCe aqua charge=4 multiplicity=1\n${ceaq.map(l => l.trim()).join('\n')}\n`);
fs.writeFileSync(path.join(proj, 'water.xyz'), '3\nwater\nO 0 0 0.1173\nH 0 0.7572 -0.4692\nH 0 -0.7572 -0.4692\n');
fs.mkdirSync(path.join(proj, 'inputs'));
fs.writeFileSync(path.join(proj, 'inputs', 'wb97xd.gjf'), corpus('bad', 'wb97xd_plus_d3.gjf'));
fs.writeFileSync(path.join(proj, 'inputs', 'good.gjf'), corpus('good', 'opt_freq_water_smd.gjf'));
fs.writeFileSync(path.join(proj, 'inputs', 'radical.gjf'), corpus('bad', 'radical_wrong_mult.gjf'));
fs.mkdirSync(path.join(proj, 'dupsubmit'));
fs.writeFileSync(path.join(proj, 'dupsubmit', 'h2o.gjf'), corpus('bad', 'sp_and_opt.gjf').replace(/^!.*\n/, '').replace('#p B3LYP/def2SVP SP Opt', '#p B3LYP/def2SVP Opt Freq Opt'));
fs.writeFileSync(path.join(proj, 'dupsubmit', 'h2o.sh'), '#!/bin/bash\n#SBATCH -J h2o\n#SBATCH -N 1\n#SBATCH -n 8\ng16 < h2o.gjf > h2o.log\n');
fs.writeFileSync(path.join(proj, 'dupsubmit', 'qf_calc.json'), JSON.stringify({ software: 'gaussian', name: 'h2o', input: 'h2o.gjf', script: 'h2o.sh', mainLog: 'h2o.log' }));
fs.mkdirSync(path.join(proj, 'qcg', 'grow'), { recursive: true });
fs.writeFileSync(path.join(proj, 'qcg', 'crest.out'), fs.readFileSync(path.join(root, 'test', 'fixtures', 'crest_qcg.out')));
fs.writeFileSync(path.join(proj, 'qcg', 'grow', 'cluster.xyz'), '6\ncluster\nO 0 0 0.1173\nH 0 0.7572 -0.4692\nH 0 -0.7572 -0.4692\nO 0 0 3.1173\nH 0 0.7572 2.5308\nH 0 -0.7572 2.5308\n');
// 假的本机 xtb：把输入结构稍微挪一下写成 xtbopt.xyz，输出能量
const fakeXtb = path.join(tmp, 'bin', 'xtb');
fs.mkdirSync(path.dirname(fakeXtb), { recursive: true });
fs.writeFileSync(fakeXtb, `#!/bin/bash
if [ "$1" = "--version" ]; then echo "      * xtb version 6.7.1 (fake)"; exit 0; fi
echo "      * xtb version 6.7.1 (fake)"
echo "args: $*"
[ -f xcontrol ] && cat xcontrol
awk 'NR<=2{print; next} {printf "%s %.6f %.6f %.6f\\n", $1, $2*0.98, $3*0.98, $4*0.98}' "$1" > xtbopt.xyz
echo "   *** GEOMETRY OPTIMIZATION CONVERGED AFTER 6 ITERATIONS ***"
echo "          | TOTAL ENERGY               -5.070544440612 Eh   |"
echo "   normal termination of xtb"
`);
fs.chmodSync(fakeXtb, 0o755);

fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'srv1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, startDir: '~/work',
    profile: { scheduler: 'slurm', partition: '', coresPerNode: 8, memPerNodeGB: 32, nodes: 1, walltime: '02:00:00', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model', temperature: 0.2, maxTokens: 2048 },
  ui: { theme: process.env.THEME || 'dark', layout: { side: true, chat: true, panel: true, sideW: 300, chatW: 400, panelH: 240 } },
  local: { xtb: fakeXtb, xtbWhere: 'auto' },
}));
const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud, QF_BSE_URL: `http://127.0.0.1:${bse.address().port}` }, timeout: 60000 });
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
const login = async () => {
  await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 6000 }).catch(() => {});
  if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal', { hasText: '登录密码' }).locator('.btn.primary').click(); }
  await win.locator('.modal .btn', { hasText: '信任并继续' }).click({ timeout: 4000 }).catch(() => {});
};
const gjfPreview = async () => { await win.locator('.wiz-prev .ftabs div', { hasText: '.gjf' }).first().click(); await win.waitForTimeout(250); return win.locator('.wiz-prev textarea').inputValue(); };
await win.waitForTimeout(3500);

// ---------- 1. 向导：Ce 不在 def2 中 → 选 def2-ECP（联网从 BSE 下载） ----------
await qf((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'ce_aqua.xyz'));
await win.locator('.wiz-modal [data-k="fix-genecp"]').waitFor({ timeout: 10000 });
await win.locator('[data-k="fix-genecp"]').first().click();
await win.locator('.ecp-modal').waitFor({ timeout: 5000 });
check('基组 / 赝势对话框列出 SDD、LANL2DZ、def2-ECP、Stuttgart、镧系大核', await win.locator('.ecp-opt').count() === 5);
await win.locator('[data-k="ecp-def2"]').check();
await until(() => /已获取 def2-svp/.test(document.querySelector('.ecp-status')?.textContent || ''), null, 10000);
check('从 Basis Set Exchange 下载 def2-SVP（Ce）', bseHits.some(u => /def2-svp.*elements=58/.test(u)) && /CE-ECP/.test(await win.locator('[data-k="ecp-preview"]').textContent()));
await shot('01-ecp-def2');
// 联网失败（BSE 没有这个基组 / 断网）：说明原因，暂用 SDD，不会卡住
await win.locator('[data-k="ecp-stuttgart-rsc"]').check();
await until(() => /没有返回|无法访问/.test(document.querySelector('.ecp-status')?.textContent || ''), null, 10000);
check('BSE 获取失败时说明原因并暂用 SDD', /没有返回|无法访问/.test(await win.locator('.ecp-status').textContent()) && /Ce 0\nSDD/.test(await win.locator('[data-k="ecp-preview"]').textContent()));
await win.locator('[data-k="ecp-def2"]').check();
await until(() => /已获取 def2-svp/.test(document.querySelector('.ecp-status')?.textContent || ''), null, 10000);
check('再次选择 def2 时用本机缓存', /本机缓存/.test(await win.locator('.ecp-status').textContent()));
await win.locator('[data-k="ecp-ok"]').click();
await win.waitForTimeout(900);
let g = await gjfPreview();
check('向导输入改为 GenECP，含 BSE 的 Ce 基组与 ECP，H/O 用 def2SVP', /\/GenECP/.test(g) && /CE-ECP\s+5\s+28/.test(g) && /^H O 0\ndef2SVP/m.test(g), g.split('\n').find(l => l.startsWith('#')));
check('改完后向导里没有错误', !(await win.locator('.wiz-modal .issues .issue.error').count()));
await closeModals(); await win.waitForTimeout(300);

// ---------- 2. 保存前强制检查：在拦截窗口里改为“镧系 4f 进核大核”（四价 → MWB46） ----------
await qf((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'ce_aqua.xyz'));
await win.locator('.wiz-modal [data-k="fix-genecp"]').waitFor({ timeout: 10000 });
await win.locator('.modal-foot .btn', { hasText: '保存到项目' }).click();
await win.locator('.save-modal [data-k="sc-ok"]').click();
await win.locator('.gate-modal').waitFor({ timeout: 8000 });
check('保存前检查拦下 Ce + def2 的错误', /G-BASIS-COVERAGE/.test(await win.locator('.gate-modal').textContent()) && await win.locator('[data-k="gate-ok"]').isDisabled());
await shot('02-gate-save');
await win.locator('[data-k="gate-genecp"]').click();
await win.locator('.ecp-modal').waitFor();
await win.locator('[data-k="ecp-ln-large"]').check();
await win.locator('[data-k="ecp-val-Ce"]').selectOption('4');
check('大核方案提示 Ce(IV) 氧化还原不能用 4f 进核', /氧化还原/.test(await win.locator('.ecp-modal').textContent()));
check('预览为 MWB46', /Ce 0\nMWB46/.test(await win.locator('[data-k="ecp-preview"]').textContent()));
await shot('02b-ecp-large-core');
await win.locator('[data-k="ecp-ok"]').click();
await until(() => /错误都已修好/.test(document.querySelector('.gate-modal')?.textContent || ''), null, 5000);
await win.locator('[data-k="gate-ok"]').click();
await win.waitForTimeout(1500);
const saved = fs.readdirSync(proj).map(d => path.join(proj, d)).filter(d => fs.statSync(d).isDirectory()).flatMap(d => fs.readdirSync(d).filter(n => n.endsWith('.gjf')).map(n => path.join(d, n)));
const sg = saved.map(f => fs.readFileSync(f, 'utf8')).find(t => /MWB46/.test(t)) || '';
check('保存的输入用 GenECP + MWB46（基组段和赝势段都有）', /\/GenECP/.test(sg) && (sg.match(/^Ce 0\nMWB46$/gm) || []).length === 2, saved.join(','));

// ---------- 3. 问题面板：规则一键修复（先红绿对比，确认后写入） ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'inputs', 'wb97xd.gjf'));
await qf(() => document.querySelector('#panel .ptab[data-k="problems"]')?.click());
await win.locator('[data-k="fix-edit"]').first().waitFor({ timeout: 8000 });
check('问题旁显示规则编号', await win.locator('#problems-view .rule-id', { hasText: 'G-DISP-DOUBLE' }).count() === 1);
await win.locator('#problems-view .prob', { has: win.locator('.rule-id', { hasText: 'G-DISP-DOUBLE' }) }).locator('[data-k="fix-edit"]').click();
await win.locator('.pend-bar', { hasText: '删除 EmpiricalDispersion' }).waitFor({ timeout: 6000 });
await win.locator('.pend-bar', { hasText: '删除 EmpiricalDispersion' }).locator('.btn', { hasText: '接受并保存' }).click();
await until((p) => !window.__qf.state.tabs.find(t => t.path === p)?.pending, path.join(proj, 'inputs', 'wb97xd.gjf'), 6000);
await win.waitForTimeout(500);
await shot('03-after-accept');
check('删除了多余的 EmpiricalDispersion', !/EmpiricalDispersion/.test(fs.readFileSync(path.join(proj, 'inputs', 'wb97xd.gjf'), 'utf8')));

// ---------- 4. 接受修改前检查：修改引入新错误 → 拦截 → 全部自动修复 ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'inputs', 'good.gjf'));
await win.waitForTimeout(500);
await qf(() => { const t = window.__qf.activeTab(); window.__qf.setPending(t, t.model.getValue().replace('#p B3LYP/def2SVP', '#p B3LYP-D3BJ/def2SVP').replace(/\n0 1\n/, '\n0 2\n'), { title: '模拟参数面板的修改', by: 'user' }); });
await win.locator('.pend-bar', { hasText: '模拟参数面板的修改' }).locator('.btn', { hasText: '接受并保存' }).click();
await win.locator('.gate-modal').waitFor({ timeout: 6000 });
check('修改引入的 2 个新错误被拦下', /发现 2 个错误/.test(await win.locator('.gate-modal .gate-head').textContent()));
await shot('04-gate-accept');
await win.locator('[data-k="gate-fixall"]').click();
await until(() => /错误都已修好/.test(document.querySelector('.gate-modal')?.textContent || ''), null, 5000);
await win.locator('[data-k="gate-ok"]').click();
await win.waitForTimeout(800);
const gt = fs.readFileSync(path.join(proj, 'inputs', 'good.gjf'), 'utf8');
check('写入的是修复后的内容', /#p B3LYP\/def2SVP .*EmpiricalDispersion=GD3BJ/.test(gt) && /\n0 1\n/.test(gt), gt.split('\n').find(l => l.startsWith('#')));

// ---------- 5. 文件夹批量检查 ----------
await qf(async (d) => { const m = await import('./js/gate.js'); window.__chk = await m.checkFolder(d); }, path.join(proj, 'inputs'));
await win.locator('.gate-modal [data-k="chk-row"]').first().waitFor({ timeout: 6000 });
check('批量检查列出 3 个文件、1 个有问题（多重度）', await win.locator('[data-k="chk-row"]').count() === 3 && /G-PARITY/.test(await win.locator('.gate-modal').textContent()), JSON.stringify(await qf(() => window.__chk)));
await shot('05-folder-check');
await closeModals(); await win.waitForTimeout(300);

// ---------- 6. 提交前检查：输入有重复关键词 → 拦截 → 全部自动修复 → 提交 ----------
qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'dupsubmit'));
await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 15000 });
await until(() => /G-DUP-KEYWORD|重复的关键词/.test(document.querySelector('.submit-modal .sub-checks')?.textContent || ''), null, 8000);
check('提交窗口的检查里列出输入文件错误', /重复的关键词/.test(await win.locator('.submit-modal .sub-checks').textContent()));
await win.locator('.submit-modal .modal-foot .btn', { hasText: /上传并提交/ }).click();
await win.locator('.gate-modal').waitFor({ timeout: 6000 });
await win.locator('[data-k="gate-fixall"]').click();
await win.locator('[data-k="gate-ok"]').click();
await login();
await until(() => window.__qf.state.jobs.some(j => j.name === 'h2o'), null, 20000);
check('修复后提交成功', await qf(() => window.__qf.state.jobs.some(j => j.name === 'h2o')));
check('本地输入已修复（只剩一个 Opt）', (fs.readFileSync(path.join(proj, 'dupsubmit', 'h2o.gjf'), 'utf8').match(/\bOpt\b/g) || []).length === 1);
await win.waitForTimeout(500);

// ---------- 7. AI 写入前检查：错误退回给 AI，AI 修正后再写 ----------
await win.locator('#chat-text').fill('规则检查测试：写一个水的 Gaussian 输入');
await win.keyboard.press('Enter');
const card = win.locator('.confirm-card:not(.done)').first();
await card.waitFor({ timeout: 30000 });
await win.waitForTimeout(500);
await card.locator('.btn.primary').click();
await win.locator('.msg.ai', { hasText: '已修正重复的 Opt' }).last().waitFor({ timeout: 30000 });
const ai = fs.readFileSync(path.join(proj, 'ai_rules', 'h2o.gjf'), 'utf8');
check('AI 的第一版（有重复关键词）没有写入，修正版写入', (ai.match(/\bOpt\b/g) || []).length === 1 && /\[AI-generated\]/.test(ai));
await shot('07-ai-precheck');

// ---------- 8. xTB 预优化：本机 ----------
await qf(() => window.__qf.openBuilder({ kind: 'molecule' }));
await win.locator('.build-modal').waitFor();
await win.locator('.wiz-form input[type=text]').first().fill('水');
await win.locator('[data-k="b-xtb"]').waitFor({ state: 'visible', timeout: 15000 });
await win.locator('[data-k="b-xtb"]').click();
await until(() => /xTB 预优化完成/.test(document.querySelector('.build-steps')?.textContent || ''), null, 15000);
const binfo = await win.locator('.wiz-prev .issues').textContent();
check('本机 xTB 预优化完成并显示能量 / 位移', /GFN2-xTB 预优化（本机/.test(binfo) && /-5\.070544/.test(binfo), binfo.slice(0, 160));
check('出现“撤销预优化”', await win.locator('[data-k="b-xtb-undo"]').isVisible());
await shot('08-xtb-local');
await win.locator('[data-k="b-xtb-undo"]').click();
check('撤销后恢复原来的来源', !/xTB 预优化/.test(await win.locator('.wiz-prev .build-info').textContent()));
await closeModals(); await win.waitForTimeout(300);

// ---------- 9. xTB 预优化：超算登录节点（新建计算向导） ----------
await qf(() => { window.__qf.state.settings.local.xtbWhere = 'cluster'; });
await qf((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'water.xyz'));
await win.locator('[data-k="wiz-xtb"]').click();
await login();
await until(() => /预优化完成/.test(document.querySelector('.wiz-form')?.textContent || ''), null, 30000);
check('超算登录节点上的 xTB 预优化完成', /超算登录节点/.test(await win.locator('.wiz-form').textContent()));
check('来源标注 xTB 预优化，可恢复原结构', /xTB 预优化/.test(await win.locator('.wiz-form .wz-cur').textContent()) && await win.locator('[data-k="wiz-xtb-undo"]').count() === 1);
const left = await qf(() => window.__qf.state.connected ? 1 : 1);
void left;
await shot('09-xtb-cluster');
await closeModals(); await win.waitForTimeout(300);

// 两边都不可用时给出明确提示
await qf(() => { window.__qf.state.settings.local.xtbWhere = 'local'; window.__qf.__savedXtb = window.__qf.state.settings.local.xtb; window.__qf.state.settings.local.xtb = ''; });
await qf((p) => window.__qf.openWizard({ software: 'gaussian', structurePath: p }), path.join(proj, 'water.xyz'));
await win.locator('[data-k="wiz-xtb"]').click();
await win.locator('.toast', { hasText: '还不能运行 xTB' }).waitFor({ timeout: 5000 }).catch(() => {});
check('没有配置 xtb 时提示去设置', await win.locator('.toast', { hasText: '还不能运行 xTB' }).count() >= 1);
await qf(() => { window.__qf.state.settings.local.xtb = window.__qf.__savedXtb; window.__qf.state.settings.local.xtbWhere = 'auto'; });
await closeModals(); await win.waitForTimeout(300);

// ---------- 10. CREST QCG：从多组分体系进入 ----------
await qf(() => window.__qf.openBuilder({ text: '乙醛酸与Ce(IV)反应的结构，周围要有好多的水' }));
await win.locator('.build-modal').waitFor({ timeout: 8000 });
await until(() => /第一配位层/.test(document.querySelector('.wiz-prev .build-info')?.textContent || ''), null, 30000);
await win.locator('[data-k="cx-qcg"]').click();
await win.locator('.wiz-modal').waitFor({ timeout: 15000 });
await until(() => [...document.querySelectorAll('.wiz-prev .ftabs div')].some(d => /\.sh$/.test(d.textContent)), null, 15000);
check('向导切到 CREST QCG，溶剂为水、12 个', await win.locator('[data-k="qcg-solvent"]').inputValue() === '水' && await win.locator('[data-k="qcg-nsolv"]').inputValue() === '12');
await win.locator('.wiz-prev .ftabs div', { hasText: /\.sh$/ }).first().click();
const sh = await win.locator('.wiz-prev textarea').inputValue();
check('作业脚本：crest --qcg solvent.xyz --nsolv 12 --chrg 4 --alpb water', /crest \S+\.xyz --qcg solvent\.xyz --nsolv 12 --gfn2 --chrg 4 --uhf 0 --alpb water/.test(sh), (sh.match(/crest .*/) || [''])[0]);
check('溶质不含水分子（只有乙醛酸 + Ce）', /Ce/.test(await win.locator('.wiz-form').textContent()) && /C2HCeO3|C2H2CeO3|CeO3C2H|C2H\d?CeO3/.test(await win.locator('.wiz-form').textContent()));
check('生成 solvent.xyz', await win.locator('.wiz-prev .ftabs div', { hasText: 'solvent.xyz' }).count() === 1);
await shot('10-qcg-wizard');
await win.locator('.modal-foot .btn', { hasText: '保存到项目' }).click();
await win.locator('.save-modal [data-k="sc-ok"]').click();
await win.waitForTimeout(1500);
const qdir = fs.readdirSync(proj).find(d => /crest_qcg/.test(d));
check('QCG 计算文件夹包含 solvent.xyz 与溶质', !!qdir && fs.existsSync(path.join(proj, qdir, 'solvent.xyz')) && fs.readdirSync(path.join(proj, qdir)).some(n => /crest_qcg\.xyz$/.test(n)), qdir);
await closeModals(); await win.waitForTimeout(300);

// ---------- 11. CREST QCG 结果页 ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'qcg', 'crest.out'));
await win.locator('#result-view .res-hero:not(.loading)').waitFor({ timeout: 10000 });
const hero = await win.locator('#result-view .res-hero').textContent();
check('结果页标注 CREST QCG 显式溶剂团簇，显示加入 12 个溶剂分子', /CREST QCG 显式溶剂团簇/.test(hero) && /显式溶剂分子12/.test(hero.replace(/\s/g, '')), hero.slice(0, 120));
check('“打开团簇结构”按钮', await win.locator('#result-view .rh-actions .btn', { hasText: '打开团簇结构' }).count() === 1);
await shot('11-qcg-result');

console.log('\n错误：\n' + (errors.length ? errors.join('\n') : '无'));
await app.close(); sshd.close(); llm.close(); bse.close();
process.exit(errors.length ? 1 : 0);
