// 端到端测试（十三）：v0.0.3 “能不能跑起来”
//   复现用户实际遇到的问题：加载的 VASP 环境（module vasp-5.3.5）只提供 vasp / vasp-gamma，没有 vasp_std；
//   脚本申请 24 核却写了 mpirun -np 48；INCAR 里 NCORE = 32；孤立分子用了 2×2×1 k 点、ISPIN = 2
//   1) 提交窗口逐条提示，并能一键改好：-np 24、NCORE = 8、Γ 点、ISPIN = 1
//   2) 点提交 → 在超算上检查程序 → 弹出“找不到 VASP 程序 vasp_std”→ 列出 vasp（推荐、已选中）、vasp-gamma，另附主目录里的 vasp_std
//      → 选 vasp 继续 → 作业正常算完；程序名保存到集群配置
//   3) 作业结束却没有 OUTCAR（execvp error on file vasp_std）：状态为失败，并说明“找不到程序 vasp_std（48 个进程…）”和怎么办
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { vaspScript } from '../../src/core/scheduler.js';
import { potcarPlan } from '../../src/core/vasp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots13';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({ scheduler: 'lsf' });
const home = sshd.home;
// 模拟 module vasp-5.3.5：只提供 vasp / vasp-gamma；PATH 里原来的 vasp_std / vasp_gam 去掉
const fakeVasp = fs.readFileSync(path.join(sshd.bin, 'vasp_std'), 'utf8');
for (const n of ['vasp_std', 'vasp_gam']) fs.unlinkSync(path.join(sshd.bin, n));
const mod = path.join(home, 'apps', 'vasp535', 'bin'); fs.mkdirSync(mod, { recursive: true });
for (const n of ['vasp', 'vasp-gamma', 'vasp-soc']) { fs.writeFileSync(path.join(mod, n), fakeVasp); fs.chmodSync(path.join(mod, n), 0o755); }
fs.writeFileSync(path.join(home, 'apps', 'vasp535', 'env.sh'), `export PATH=${mod}:$PATH\n`);
const alt = path.join(home, 'software', 'vasp.5.4.4', 'bin'); fs.mkdirSync(alt, { recursive: true });
fs.writeFileSync(path.join(alt, 'vasp_std'), '#!/bin/bash\nexit 1\n'); fs.chmodSync(path.join(alt, 'vasp_std'), 0o755);

const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const LIB = path.join(home, 'potpaw_PBE');
const PROFILE = { scheduler: 'lsf', partition: 'normal', coresPerNode: 24, memPerNodeGB: 128, nodes: 1, walltime: '72:00:00', potcarRoot: LIB, remoteRoot: '',
  modules: { gaussian: '', vasp: 'source ~/apps/vasp535/env.sh', xtb: '', crest: '', multiwfn: '' } };
const POSCAR = 'C2H4O4\n1.0\n  15.0 0.0 0.0\n  0.0 15.0 0.0\n  0.0 0.0 15.0\nO C H\n4 2 4\nCartesian\n'
  + ['7.59 8.67 9.06', '8.90 7.10 8.40', '6.20 7.30 6.90', '8.40 9.60 6.50', '7.60 7.90 8.00', '7.20 8.40 6.90', '6.40 8.10 9.50', '9.40 7.60 7.90', '5.90 7.60 6.10', '8.70 9.90 7.30'].map(l => '  ' + l).join('\n') + '\n';
const INCAR = 'SYSTEM = C2H4O4\nPREC = Normal\nENCUT = 450\nISPIN = 2\nMAGMOM = 10*0.6\nISMEAR = 0\nSIGMA = 0.05\nIBRION = 0\nNSW = 100\nPOTIM = 0.5\nTEBEG = 300\nMDALGO = 2\nSMASS = 0\nISYM = 0\nNCORE = 32\n';
const name = 'C2H4O4_aimd';
const calc = path.join(proj, name); fs.mkdirSync(calc);
const plan = potcarPlan(['O', 'C', 'H'], { root: LIB, map: {} });
fs.writeFileSync(path.join(calc, 'POSCAR'), POSCAR);
fs.writeFileSync(path.join(calc, 'INCAR'), INCAR);
fs.writeFileSync(path.join(calc, 'KPOINTS'), 'K-points for slab\n0\nGamma\n  2 2 1\n  0 0 0\n');
fs.writeFileSync(path.join(calc, `${name}.sh`), vaspScript(PROFILE, { name, potcarCmd: plan.command }).replace('mpirun -np 24', 'mpirun -np 48'));
fs.writeFileSync(path.join(calc, 'qf_calc.json'), JSON.stringify({ software: 'vasp', name, mainLog: 'OUTCAR', outputs: ['OUTCAR', 'OSZICAR', 'CONTCAR', 'vasp.out'], script: `${name}.sh`,
  potcar: { order: ['O', 'C', 'H'], names: plan.names, command: plan.command, checkCommand: plan.checkCommand }, task: 'aimd' }, null, 2));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
  onboarded: true, recentProjects: [proj],
  servers: [{ id: 'hpc', name: '课题组集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, profile: PROFILE }],
  ui: { theme: process.env.THEME || 'light', layout: { side: true, chat: false, panel: true, sideW: 300, chatW: 380, panelH: 240 } },
}));

const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
await app.evaluate(({ BrowserWindow }, [w, hh]) => { const b = BrowserWindow.getAllWindows()[0]; b.setSize(w, hh); }, [W, H]);
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(400); await win.screenshot({ path: path.join(out, n + '.png') }); console.log('📸', n); };
const check = (nm, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${nm}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + nm + (extra ? '：' + extra : '')); };
const qf = (fn, arg) => win.evaluate(fn, arg);
const settings = () => JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8'));
const rd = () => fs.readdirSync(home).map(p => path.join(home, p, name)).find(p => fs.existsSync(p));
await win.waitForTimeout(3500);

await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 10000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click(); }
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 10000 });
await win.locator('.modal', { hasText: '指纹' }).locator('.btn.primary').click();
await win.waitForTimeout(1500);

// ---------- 1. 提交窗口：逐条提示并一键修复 ----------
await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, calc);
const sm = win.locator('.submit-modal');
await sm.waitFor({ timeout: 15000 });
await win.waitForTimeout(900);
const issueText = async () => (await sm.locator('.sub-checks').innerText()).replace(/\n+/g, ' | ');
const t0 = await issueText();
check('提示 mpirun -np 48 大于申请的 24 核（错误）', await sm.locator('.issue.error', { hasText: 'mpirun -np 48 大于脚本向调度系统申请的 24 核' }).count() === 1, t0.slice(0, 300));
check('提示 NCORE = 32 不能整除 24（错误）', await sm.locator('.issue.error', { hasText: 'NCORE = 32 不能整除每组进程数 24' }).count() === 1);
check('提示孤立分子只需 Γ 点（提醒）', await sm.locator('.issue.warning', { hasText: '孤立分子' }).count() === 1);
check('提示分子 ISPIN = 2（建议，不强制）', await sm.locator('.issue.info', { hasText: 'ISPIN = 2' }).count() === 1);
await shot('01-submit-issues');
const fix = async (kind, hasText) => { await sm.locator('.issue', { hasText }).locator(`[data-k="sub-patch"][data-kind="${kind}"]`).click(); await win.waitForTimeout(900); };
await fix('np', '-np 48');
check('一键改为 -np 24', /^mpirun -np 24 vasp_std > vasp\.out 2>&1$/m.test(await sm.locator('textarea.sub-script').inputValue()));
await fix('incar', 'NCORE = 32');
check('一键改为 NCORE = 8（写回本地 INCAR）', /^NCORE = 8$/m.test(fs.readFileSync(path.join(calc, 'INCAR'), 'utf8')));
await fix('text', '孤立分子');
check('一键改为 Γ 点', /Gamma\n\s+1 1 1/.test(fs.readFileSync(path.join(calc, 'KPOINTS'), 'utf8')));
await fix('incar', 'ISPIN = 2');
const inc = fs.readFileSync(path.join(calc, 'INCAR'), 'utf8');
check('一键改为 ISPIN = 1 并删掉 MAGMOM', /^ISPIN = 1$/m.test(inc) && !/MAGMOM/.test(inc));
check('修好后没有错误和提醒（只剩“可改用 vasp_gam”的建议）', await sm.locator('.issue.error, .issue.warning').count() === 0, await issueText());
await shot('02-submit-fixed');

// ---------- 2. 提交 → 超算上找不到 vasp_std → 选 vasp ----------
await sm.locator('.modal-foot .btn', { hasText: '上传并提交' }).click();
const em = win.locator('.exe-modal');
await em.waitFor({ timeout: 30000 });
check('弹窗标题与说明', /找不到 VASP 程序 vasp_std/.test(await em.locator('.modal-head').textContent()) && /source ~\/apps\/vasp535\/env\.sh/.test(await em.textContent()));
const names = await em.locator('.pf-row').evaluateAll(els => els.map(e => e.dataset.exe));
check('列出加载后可用的 vasp / vasp-gamma / vasp-soc，以及主目录里的 vasp_std', names[0] === 'vasp' && names.includes('vasp-gamma') && names.includes('vasp-soc') && names.includes(path.join(alt, 'vasp_std')), names.join(', '));
check('默认选中推荐的 vasp（标准版）', (await em.locator('.pf-row.sel').getAttribute('data-exe')) === 'vasp' && /推荐/.test(await em.locator('.pf-row.sel').textContent()));
check('其他位置的程序提示需要匹配编译环境', /编译时用的 Intel/.test(await em.locator('.pf-row', { hasText: 'vasp.5.4.4' }).textContent()));
await shot('03-exe-dialog');
await em.locator('.btn.primary', { hasText: '使用这个程序并继续提交' }).click();
await win.waitForFunction(() => window.__qf.state.jobs.length > 0, null, { timeout: 30000 }).catch(() => {});
const js = fs.readFileSync(path.join(calc, `${name}.sh`), 'utf8');
check('作业脚本改用 vasp（核数也已一致）', /^mpirun -np 24 vasp > vasp\.out 2>&1$/m.test(js), js.split('\n').find(l => /mpirun/.test(l)));
check('程序名保存到集群配置', settings().servers[0].profile.exe?.vasp_std === 'vasp', JSON.stringify(settings().servers[0].profile.exe));
const jobId = await qf(() => window.__qf.state.jobs[0]?.id);
check('作业已提交', /^71\d\d$/.test(jobId || ''), jobId);
for (let k = 0; k < 20 && !(rd() && fs.existsSync(path.join(rd(), 'OUTCAR'))); k++) await win.waitForTimeout(500);
check('作业在超算上真正算起来了（生成 OUTCAR）', !!rd() && fs.existsSync(path.join(rd(), 'OUTCAR')));
await win.waitForTimeout(1500);
await qf(() => window.__qf.refreshJobs({ quiet: true }));
await win.waitForTimeout(2500);
check('作业状态：完成', (await qf(() => window.__qf.state.jobs[0].state)) === 'done', await qf(() => window.__qf.state.jobs[0].state + ' ' + window.__qf.state.jobs[0].result));

// ---------- 3. 作业结束却没有 OUTCAR：说明真正原因 ----------
const bad = path.join(path.dirname(rd()), 'C2H4O4_bad'); fs.mkdirSync(bad);
fs.writeFileSync(path.join(bad, 'C2H4O4_bad-21088743.out'), 'Sender: LSF System\nExited with exit code 255.\nQF_DONE 255\n');
fs.writeFileSync(path.join(bad, 'vasp.out'), Array.from({ length: 48 }, () => '[proxy:0:0@c01n05] HYDU_create_process (../../utils/launch/launch.c:825): execvp error on file vasp_std (No such file or directory)').join('\n') + '\n');
for (const f of ['INCAR', 'KPOINTS', 'POSCAR']) fs.copyFileSync(path.join(calc, f), path.join(bad, f));
await qf((dir) => { window.__qf.state.jobs.unshift({ id: '21088743', server: 'hpc', serverName: '课题组集群', scheduler: 'lsf', name: 'C2H4O4_bad', software: 'vasp', label: '', localDir: null, remoteDir: dir,
  mainLog: 'OUTCAR', outputs: [], state: 'running', submitted: Date.now() - 60000, updated: Date.now(), by: 'user', script: 'C2H4O4_bad.sh', walltime: '72:00' }); }, bad);
await qf(() => window.__qf.refreshJobs({ quiet: true }));
await win.waitForFunction(() => window.__qf.state.jobs.find(j => j.id === '21088743')?.state !== 'running', null, { timeout: 20000 }).catch(() => {});
const bj = await qf(() => { const j = window.__qf.state.jobs.find(x => x.id === '21088743'); return { state: j.state, result: j.result, fix: j.diagnosis?.fix || '' }; });
check('状态为失败，结果说明“找不到程序 vasp_std（48 个进程都报了这个错），退出码 255”', bj.state === 'failed' && /没有生成 OUTCAR：找不到程序 vasp_std（48 个进程都报了这个错），退出码 255/.test(bj.result), JSON.stringify(bj));
check('给出怎么办', /下次提交时软件会先在超算上检查/.test(bj.fix));
const toastT = await win.locator('.toast.error').last().textContent().catch(() => '');
check('弹出的提示里有原因和怎么办', /找不到程序 vasp_std/.test(toastT) && /怎么办/.test(toastT), toastT.slice(0, 160));
await qf(() => window.__qf.emit('panel', 'jobs'));
await win.waitForTimeout(800);
check('作业列表里显示原因和怎么办', /找不到程序 vasp_std/.test(await win.locator('td.job-result').first().textContent()) && /怎么办/.test(await win.locator('td.job-result').first().textContent()));
await shot('04-failed-diagnosis');

console.log('\n错误：'); console.log(errors.length ? errors.join('\n') : '无');
await app.close(); sshd.close();
process.exit(errors.length ? 1 : 0);
