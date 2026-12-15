// 端到端测试（四）：v0.6–1.0 新功能
//   结构视窗不遮挡、测量不重复选原子；gjf 波浪线原因（行尾说明 + 3D 红色标记 + 一键删除重复原子）
//   参数面板（gjf / INCAR / KPOINTS / job.sh）改动 → 编辑区红绿对比 → 接受或放弃；需求描述自动填写
//   结构面板（原子表、删除/替换/键长）；LSF 集群（bsub）提交确认对话框、提交前检查、只上传到终端
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(root, 'test', 'fixtures');
const out = process.env.SHOTS || '/tmp/qf-shots4';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({ scheduler: 'lsf' });
const llm = await startFakeLLM();
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
// 用户截图中的结构：H4 与 O8 只相距 0.16 Å
const BAD = '%nprocshared=8\n%mem=8GB\n%chk=job.chk\n#p B3LYP/def2SVP Opt Freq EmpiricalDispersion=GD3BJ\n\nC2H3O4 opt\n\n0 1\n' +
  ' C   -0.45686600    0.88028400    0.11739500\n C   -0.95131600   -0.57416200    0.11754000\n O   -1.11126000    1.81997700    0.45092400\n H    2.13016000   -0.71960300    0.34900300\n' +
  ' O   -0.61225100   -1.34727300    0.97740900\n O   -1.80980700   -0.77959800   -0.86593300\n H   -2.16579900   -1.68682300   -0.81810800\n O    2.24182800   -0.62067400    0.28133100\n' +
  ' O    1.48419000   -0.10026800   -0.73726500\n O    0.86789100    1.09904600   -0.22403000\n\n';
fs.mkdirSync(path.join(proj, 'c2_opt'));
fs.writeFileSync(path.join(proj, 'c2_opt', 'job.gjf'), BAD);
fs.mkdirSync(path.join(proj, 'pt_relax'));
fs.copyFileSync(path.join(FX, 'POSCAR'), path.join(proj, 'pt_relax', 'POSCAR'));
fs.writeFileSync(path.join(proj, 'pt_relax', 'INCAR'), '# Basic\nSYSTEM = PtCO\nPREC = Accurate\nENCUT = 400\nISPIN = 1\nIBRION = 2\nISIF = 2\nNSW = 300\nEDIFFG = -0.02\nISMEAR = 1\nSIGMA = 0.1\n');
fs.writeFileSync(path.join(proj, 'pt_relax', 'KPOINTS'), 'k-spacing 0.25\n0\nGamma\n  4 4 1\n  0 0 0\n');
// 一个“从别的集群拷来的” Slurm 脚本，当前集群是 LSF
fs.writeFileSync(path.join(proj, 'pt_relax', 'job.sh'), '#!/bin/bash\n#SBATCH -J pt_relax\n#SBATCH -p cpu\n#SBATCH -N 1\n#SBATCH --ntasks-per-node=32\n#SBATCH -t 24:00:00\n\ncd "${SLURM_SUBMIT_DIR:-$PWD}"\n# 加载 VASP\nmodule load vasp\n[ -s POTCAR ] || cat ' + sshd.home + '/potpaw_PBE/Pt/POTCAR ' + sshd.home + '/potpaw_PBE/C/POTCAR ' + sshd.home + '/potpaw_PBE/O/POTCAR > POTCAR\nmpirun -np 32 vasp_std > vasp.out 2>&1\necho "QF_DONE $?"\n');
fs.writeFileSync(path.join(proj, 'water.xyz'), '3\nwater\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n');
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'lsf1', name: 'LSF集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null,
    profile: { scheduler: 'lsf', partition: 'normal', coresPerNode: 40, memPerNodeGB: 187, nodes: 1, walltime: '24:00:00', potcarRoot: sshd.home + '/potpaw_PBE', remoteRoot: '~/qforge', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } } }],
  llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'fake-chem-model', strongModel: 'fake-chem-model', temperature: 0.2, maxTokens: 2048 },
  ui: { theme: process.env.THEME || 'dark', layout: { side: true, chat: true, panel: true, sideW: 300, chatW: 380, panelH: 220 } },
}));

const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
await app.evaluate(({ BrowserWindow }, [w, hh]) => { const b = BrowserWindow.getAllWindows()[0]; b.setSize(w, hh); }, [W, H]);
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(450); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name + (extra ? '：' + extra : '')); };
const qf = (fn, arg) => win.evaluate(fn, arg);
await win.waitForTimeout(3500);

// ---------- 1. 有问题的 gjf：结构视窗、波浪线原因、3D 标记 ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'c2_opt', 'job.gjf'));
await win.waitForTimeout(1500);
const lens = await win.locator('.qf-lens').allTextContents();
check('行尾显示过近原子的原因', lens.some(t => /与原子\s8\s只相距\s0\.16\sÅ（几乎重合）/.test(t)) && lens.some(t => /与原子\s4\s只相距/.test(t)), lens.join(' | '));
const toolsBox = await win.locator('#viewer-tools').boundingBox();
const canvasBox = await win.locator('#viewer-canvas').boundingBox();
check('3D 工具栏不压在画布上', toolsBox.y + toolsBox.height <= canvasBox.y + 1, JSON.stringify([toolsBox, canvasBox]));
await shot('01-gjf-problem');
// 测量：点同一个原子两次不会出现 NaN
await qf(() => { const v = document.querySelector('#viewer-msg'); return v.className; });
const cv = await win.locator('#viewer3d canvas').first().boundingBox();
await win.mouse.click(cv.x + cv.width / 2, cv.y + cv.height / 2);
await win.waitForTimeout(300);
const msgTxt = await win.locator('#viewer-msg').textContent().catch(() => '');
check('测量信息不含 NaN', !/NaN/.test(msgTxt), msgTxt);
// 问题面板：一键删除重复原子 → 红绿对比 → 接受
await qf(() => window.__qf.emit('panel', 'problems'));
await win.waitForTimeout(400);
await shot('02-problems');
await win.locator('#problems-view .btn', { hasText: '删除原子 8' }).first().click();
await win.locator('.pend-bar:not(.hidden)').waitFor({ timeout: 5000 });
check('删除原子以红绿对比显示', await win.locator('#diff-host').isVisible());
await shot('03-delete-diff');
await win.locator('.pend-bar:not(.hidden) .btn.primary').click();
await win.waitForTimeout(800);
const gjf1 = fs.readFileSync(path.join(proj, 'c2_opt', 'job.gjf'), 'utf8');
check('接受后写入文件：9 个原子（电子数仍为偶数，多重度保持 1）', (gjf1.match(/^ [A-Z][a-z]?\s+-?\d/gm) || []).length === 9 && /\n0 1\n/.test(gjf1), gjf1.split('\n').slice(7, 9).join('/'));

// ---------- 2. 参数面板：gjf ----------
await win.locator('#edit-strip .btn', { hasText: '参数' }).click();
await win.locator('#inspector .insp-body').waitFor();
await win.locator('#inspector [data-k="method"]').fill('M062X');
await win.waitForTimeout(700);
check('改泛函后出现待确认修改', await win.locator('.pend-bar:not(.hidden)').count() === 1);
const pbar = await win.locator('.pend-bar:not(.hidden) .t').textContent();
check('对比条说明改了什么', /泛函 B3LYP → M062X/.test(pbar), pbar);
await win.locator('#inspector .intent textarea').fill('改成 def2-TZVP，SMD 水溶剂，带一个负电荷，二重态，16核');
await win.locator('#inspector .intent .btn', { hasText: '按描述填写' }).click();
await win.waitForTimeout(900);
await shot('04-params-gjf-diff');
const pend = await qf(() => window.__qf.state.tabs.find(t => t.id === window.__qf.state.active).pending?.text || '');
check('需求描述已写入路由行', /#p M062X\/def2TZVP Opt Freq SCRF=\(SMD,Solvent=Water\)/.test(pend) && /\n-1 2\n/.test(pend) && /%nprocshared=16/.test(pend), pend.split('\n').slice(0, 9).join(' / '));
check('M06-2X 不再保留 D3', !/EmpiricalDispersion/.test(pend));
await win.locator('#inspector .insp-foot .btn', { hasText: '放弃' }).click();
await win.waitForTimeout(500);
check('放弃后文件不变', fs.readFileSync(path.join(proj, 'c2_opt', 'job.gjf'), 'utf8') === gjf1);
check('放弃后表单恢复原值', (await win.locator('#inspector [data-k="method"]').inputValue()) === 'B3LYP');

// ---------- 3. 结构面板 ----------
await win.locator('#inspector .insp-tabs .it', { hasText: '结构' }).click();
await win.locator('#inspector .atoms tbody tr').first().waitFor();
check('原子表行数', (await win.locator('#inspector .atoms tbody tr').count()) === 9);
await win.locator('#inspector .atoms tbody tr').nth(3).click();
await win.waitForTimeout(250);
const pickTxt = await win.locator('#viewer-msg').textContent();
check('点表格行 → 3D 视窗选中', /H4/.test(pickTxt), pickTxt);
await win.locator('#inspector .ops .btn', { hasText: '替换元素' }).click();
await win.locator('.modal input').fill('F');
await win.locator('.modal .btn.primary').click();
await win.waitForTimeout(700);
const pend2 = await qf(() => window.__qf.state.tabs.find(t => t.id === window.__qf.state.active).pending?.text || '');
check('替换元素进入待确认', /\n F\s+2\.13016/.test(pend2));
await shot('05-struct-panel');
await win.locator('.pend-bar:not(.hidden) .btn', { hasText: '放弃' }).click();
await win.waitForTimeout(400);

// ---------- 4. INCAR / KPOINTS / job.sh 参数面板 ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'pt_relax', 'INCAR'));
await win.waitForTimeout(900);
await win.locator('#inspector .insp-tabs .it', { hasText: '参数' }).waitFor();
await win.locator('#inspector .intent textarea').fill('改成静态自洽，ENCUT 520，加 D3(BJ)，偶极修正');
await win.locator('#inspector .intent .btn', { hasText: '按描述填写' }).click();
await win.waitForTimeout(900);
const inc = await qf(() => window.__qf.state.tabs.find(t => t.id === window.__qf.state.active).pending?.text || '');
check('INCAR 按描述修改', /ENCUT = 520/.test(inc) && /IBRION\s*=\s*-1/.test(inc) && /NSW\s*=\s*0/.test(inc) && /IVDW\s*=\s*12/.test(inc) && /LDIPOL\s*=\s*\.TRUE\./.test(inc) && !/ISIF/.test(inc), inc);
await shot('06-incar-diff');
await win.locator('.pend-bar:not(.hidden) .btn.primary').click();
await win.waitForTimeout(600);
check('INCAR 已保存', /ENCUT = 520/.test(fs.readFileSync(path.join(proj, 'pt_relax', 'INCAR'), 'utf8')));
await qf((p) => window.__qf.openFile(p), path.join(proj, 'pt_relax', 'KPOINTS'));
await win.waitForTimeout(800);
await win.locator('#inspector [data-k="k0"]').fill('6');
await win.waitForTimeout(600);
check('KPOINTS 网格修改进入对比', /6\s+4\s+1/.test(await qf(() => window.__qf.state.tabs.find(t => t.id === window.__qf.state.active).pending?.text || '')));
await win.locator('.pend-bar:not(.hidden) .btn.primary').click();
await win.waitForTimeout(500);
await qf((p) => window.__qf.openFile(p), path.join(proj, 'pt_relax', 'job.sh'));
await win.waitForTimeout(800);
check('job.sh：提示与集群调度系统不一致', await win.locator('#inspector .issue.error', { hasText: '当前集群是 LSF' }).count() === 1);
await win.locator('#inspector .btn', { hasText: '改写为 LSF' }).click();
await win.waitForTimeout(600);
await shot('07-script-retarget');
await win.locator('.pend-bar:not(.hidden) .btn.primary').click();
await win.waitForTimeout(600);
const js1 = fs.readFileSync(path.join(proj, 'pt_relax', 'job.sh'), 'utf8');
check('脚本改写为 #BSUB 并保留正文', /#BSUB -n 32/.test(js1) && !/#SBATCH/.test(js1) && /mpirun -np 32 vasp_std/.test(js1) && /cd "\$\{LS_SUBCWD:-\$PWD\}"/.test(js1), js1);
await win.locator('#inspector [data-k="walltime"]').fill('48:00');
await win.waitForTimeout(700);
await win.locator('.pend-bar:not(.hidden) .btn.primary').click();
await win.waitForTimeout(500);
check('时长修改', /#BSUB -W 48:00/.test(fs.readFileSync(path.join(proj, 'pt_relax', 'job.sh'), 'utf8')));

// ---------- 5. 提交到 LSF：确认对话框、提交前检查、清理中文 ----------
await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 10000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click(); }
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 10000 });
await win.locator('.modal', { hasText: '指纹' }).locator('.btn.primary').click();
await win.waitForTimeout(1500);
await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'pt_relax'));
await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 10000 });
await win.waitForTimeout(800);
const cmdTxt = await win.locator('.modal .sub-cmd').last().textContent();
check('提交命令为 bsub < job.sh（默认在登录后的目录下）', /cd \S+\/qf-proj-[^/]+\/pt_relax && bsub < job\.sh/.test(cmdTxt) && !/qforge\//.test(cmdTxt), cmdTxt);
const chk = await win.locator('.modal .sub-checks').textContent();
check('检查出脚本注释含中文', /第 \d+ 行含中文/.test(chk), chk);
await shot('08-submit-lsf');
await win.locator('.modal .sub-checks .btn', { hasText: '清理注释中的中文' }).click();
await win.waitForTimeout(600);
check('清理后检查通过', /检查通过/.test(await win.locator('.modal .sub-checks').textContent()));
await win.locator('.modal .btn', { hasText: '上传并提交' }).click();
await win.waitForFunction(() => window.__qf.state.jobs.length > 0, null, { timeout: 30000 }).catch(() => {});
const jobs = await qf(() => window.__qf.state.jobs.map(j => ({ id: j.id, state: j.state, sched: j.scheduler, dir: j.remoteDir })));
if (!jobs.length) { console.log('日志：\n' + await qf(() => document.querySelector('#log-view').innerText.slice(-1500))); await shot('08b-submit-stuck'); }
check('LSF 作业已提交', jobs.length === 1 && /^71\d\d$/.test(jobs[0].id) && jobs[0].sched === 'lsf', JSON.stringify(jobs));
// 1.0.2：旧默认的 ~/qforge 视为未设置，默认提交到“登录后进入的目录”（未设置时为主目录）
check('默认提交到登录后的目录（不再是 ~/qforge）', jobs[0] && !/\/qforge\//.test(jobs[0].dir) && jobs[0].dir.startsWith(sshd.home + '/'), jobs[0]?.dir);
const remote = sshd.home;
const rdir = fs.readdirSync(remote).map(p => path.join(remote, p, 'pt_relax')).find(p => fs.existsSync(p));
check('远程只上传输入文件（不含 qf_calc.json），并生成 POTCAR', rdir && fs.existsSync(path.join(rdir, 'INCAR')) && fs.existsSync(path.join(rdir, 'POTCAR')) && !fs.existsSync(path.join(rdir, 'qf_calc.json')), rdir && fs.readdirSync(rdir).join(','));
const meta = JSON.parse(fs.readFileSync(path.join(proj, 'pt_relax', 'qf_calc.json'), 'utf8'));
check('本地记住远程目录', meta.remoteDir && meta.remoteDir.endsWith('/pt_relax') && meta.server === 'lsf1');
await win.waitForTimeout(2500);
await qf(() => window.__qf.refreshJobs());
await win.waitForTimeout(1500);
await shot('09-jobs-lsf');
const st = await qf(() => window.__qf.state.jobs[0].state);
check('bjobs 查询后作业完成', st === 'done', st);

// ---------- 6. 只上传，到终端手动提交 ----------
await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, path.join(proj, 'c2_opt'));
await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 10000 });
await win.waitForTimeout(800);
const files = await win.locator('.modal .sub-file .n').allTextContents();
check('Gaussian 目录：上传 job.gjf + 新生成的 job.sh', files.includes('job.gjf') && files.includes('job.sh'), files.join(','));
await win.locator('.modal .btn', { hasText: '只上传' }).click();
await win.waitForFunction(() => /bsub < job\.sh/.test(document.querySelector('#term-host')?.innerText || ''), null, { timeout: 30000 }).catch(() => {});
await shot('10-upload-terminal');
const termTxt = await qf(() => document.querySelector('#term-host')?.innerText || '');
check('终端里已输入提交命令（未回车）', /bsub < job\.sh/.test(termTxt), termTxt.slice(-200));

// ---------- 7. AI：参数表单“AI 分析”、结构面板一句话修改（原地、红绿对比）、新建结构“描述” ----------
await qf((p) => window.__qf.openFile(p), path.join(proj, 'c2_opt', 'job.gjf'));
await win.waitForTimeout(900);
await win.locator('#inspector .insp-tabs .it', { hasText: '参数' }).click();
await win.locator('#inspector .intent textarea').fill('想找过渡态，用 ωB97X-D 和大一点的基组');
await win.locator('#inspector .intent .btn', { hasText: 'AI 分析' }).click();
await win.locator('#inspector .intent .filled', { hasText: 'AI' }).waitFor({ timeout: 15000 });
const pa = await qf(() => window.__qf.state.tabs.find(t => t.id === window.__qf.state.active).pending?.text || '');
check('AI 分析填写过渡态参数', /#p wB97XD\/def2TZVP Opt=\(TS,CalcFC,NoEigenTest\) Freq/.test(pa), pa.split('\n').find(l => /^#/.test(l)));
await shot('11-ai-params');
await win.locator('.pend-bar:not(.hidden) .btn', { hasText: '放弃' }).click();
await win.locator('#inspector .insp-tabs .it', { hasText: '结构' }).click();
await win.locator('#inspector [data-k="ai-struct"]').fill('删掉第 8 个原子');
await win.locator('#inspector .btn', { hasText: '发送' }).click();
await win.locator('.pend-bar.ai:not(.hidden)').waitFor({ timeout: 20000 });
await shot('12-ai-struct-inline');
await win.locator('.pend-bar:not(.hidden) .btn.primary').click();
await win.locator('.msg.ai', { hasText: '已删除第 8 个原子' }).waitFor({ timeout: 15000 });
check('AI 原地修改结构并保存（gjf 保留路由行）', (fs.readFileSync(path.join(proj, 'c2_opt', 'job.gjf'), 'utf8').match(/^ [A-Z][a-z]?\s+-?\d/gm) || []).length === 8 && /#p B3LYP/.test(fs.readFileSync(path.join(proj, 'c2_opt', 'job.gjf'), 'utf8')));
await qf(() => window.__qf.openBuilder());
await win.locator('.modal .wiz-form textarea').fill('Pt(111) 2x2 三层表面，顶位吸附 CO');
await win.locator('.modal .btn', { hasText: '按描述生成' }).click();
await win.waitForTimeout(2500);
const binfo = await win.locator('.modal .build-info').first().textContent();
check('一句话描述生成表面', /CPt12O|Pt12CO|CO?Pt12/.test(binfo.replace(/\s/g, '')) || /12/.test(binfo), binfo);
await shot('13-builder-describe');
await win.locator('.modal .wiz-nav div', { hasText: '用一句话描述' }).click();
await win.locator('.modal .wiz-form textarea').fill('阿司匹林');
await win.locator('.modal .btn', { hasText: 'AI 识别' }).click();
await win.waitForTimeout(3000);
const binfo2 = await win.locator('.modal .build-info').first().textContent();
check('AI 识别生成阿司匹林', /C9H8O4/.test(binfo2), binfo2);
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

// ---------- 8. 站点管理（WinSCP 式） ----------
await qf(() => window.__qf.openSettings('servers'));
await win.locator('.site-mgr').waitFor();
await shot('14-site-manager');
await win.locator('.site-acts .btn', { hasText: '新建站点' }).click();
await win.locator('.site-form label:text("主机名") + input').fill('203.0.113.10');
await win.locator('.site-form label:text("端口 / 用户名") + div input').nth(1).fill('zhangsan');
check('新站点出现在列表', await win.locator('.site-items .site').count() === 2);
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();

console.log('\n错误：'); console.log(errors.length ? errors.join('\n') : '无');
await app.close(); sshd.close(); llm.close();
process.exit(errors.length ? 1 : 0);
