// 端到端测试（十一）：v0.0.2 POTCAR 库查找与提交时自动修复
//   复现用户实际遇到的问题：POTCAR 库路径填错（默认 $HOME/potpaw_PBE 不存在），qf_calc.json 与作业脚本里存着旧路径
//   1) 提交 → 弹出“找不到 POTCAR” → 自动找到 ~/.vaspkit 里的库并默认选中 → 继续提交成功，POTCAR 完整、顺序正确
//      设置、qf_calc.json、本地与远程作业脚本都改成新路径
//   2) 远程目录里留着缺元素的 POTCAR（旧版本失败留下的）→ 再次提交时重新拼接
//   3) 设置页“查找…”列出找到的库，点一下填入
//   4) 用户取消 → 错误提示完整显示“去哪里设置”
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { vaspScript } from '../../src/core/scheduler.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots11';
fs.mkdirSync(out, { recursive: true });
const W = +(process.env.W || 1600), H = +(process.env.H || 960);
const sshd = await startMockSSHD({ scheduler: 'slurm' });
const home = sshd.home;
const WRONG = '/share/home/zhangsan/potpaw_PBE';          // 用户报错里那种路径：在这台“超算”上不存在
const GOOD = path.join(home, 'apps', 'vasp', 'PBE');      // ~/.vaspkit 里写的库
for (const [el, en] of [['O', '400.000'], ['C', '400.000'], ['H', '250.000']]) {
  fs.mkdirSync(path.join(GOOD, el), { recursive: true });
  fs.writeFileSync(path.join(GOOD, el, 'POTCAR'), `  PAW_PBE ${el} 08Apr2002\n   TITEL  = PAW_PBE ${el} 08Apr2002\n   ENMAX  =  ${en}; ENMIN  =  300.000 eV\n`);
}
fs.writeFileSync(path.join(home, '.vaspkit'), 'LDA_PATH                      =     ~/apps/vasp/LDA       # Path of LDPOTCAR\nPBE_PATH                      =     ~/apps/vasp/PBE       # Path of PBE potential\n');

const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-proj-'));
const PROFILE = { scheduler: 'slurm', partition: 'cpu', coresPerNode: 32, memPerNodeGB: 128, nodes: 1, walltime: '24:00:00', potcarRoot: WRONG, remoteRoot: '', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } };
const POSCAR = 'C2H4O4\n1.0\n  15.0 0.0 0.0\n  0.0 15.0 0.0\n  0.0 0.0 15.0\nO C H\n4 2 4\nCartesian\n'
  + ['7.59 8.67 9.06', '8.90 7.10 8.40', '6.20 7.30 6.90', '8.40 9.60 6.50', '7.60 7.90 8.00', '7.20 8.40 6.90', '6.40 8.10 9.50', '9.40 7.60 7.90', '5.90 7.60 6.10', '8.70 9.90 7.30'].map(l => '  ' + l).join('\n') + '\n';
const oldCmd = `cat ${WRONG}/O/POTCAR ${WRONG}/C/POTCAR ${WRONG}/H/POTCAR > POTCAR`;   // v0.0.1 生成时存下的旧命令
function makeCalc(name) {
  const d = path.join(proj, name);
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'POSCAR'), POSCAR);
  fs.writeFileSync(path.join(d, 'INCAR'), 'SYSTEM = C2H4O4\nPREC = Normal\nENCUT = 450\nISMEAR = 0\nSIGMA = 0.05\nIBRION = 0\nNSW = 100\nPOTIM = 1.0\nTEBEG = 300\nSMASS = 0\n');
  fs.writeFileSync(path.join(d, 'KPOINTS'), 'Gamma only\n0\nGamma\n  1 1 1\n  0 0 0\n');
  fs.writeFileSync(path.join(d, `${name}.sh`), vaspScript(PROFILE, { name, potcarCmd: oldCmd }));
  fs.writeFileSync(path.join(d, 'qf_calc.json'), JSON.stringify({ software: 'vasp', name, mainLog: 'OUTCAR', outputs: ['OUTCAR', 'OSZICAR', 'CONTCAR', 'vasp.out'], script: `${name}.sh`,
    potcar: { order: ['O', 'C', 'H'], names: ['O', 'C', 'H'], command: oldCmd, checkCommand: 'grep -h -E "TITEL|ENMAX" POTCAR' }, task: 'aimd' }, null, 2));
  return d;
}
const calc1 = makeCalc('C2H4O4_aimd');
const calc2 = makeCalc('C2H4O4_md2');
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
const check = (name, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + name + (extra ? '：' + extra : '')); };
const qf = (fn, arg) => win.evaluate(fn, arg);
const settings = () => JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8'));
const remoteDirOf = (name) => fs.readdirSync(home).map(p => path.join(home, p, name)).find(p => fs.existsSync(p));
const titles = (f) => [...fs.readFileSync(f, 'utf8').matchAll(/TITEL\s+=\s+PAW_PBE (\w+)/g)].map(m => m[1]);
await win.waitForTimeout(3500);

// 连接
await qf(() => { window.__qf.connect(); });
await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 10000 }).catch(() => {});
if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click(); }
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 10000 });
await win.locator('.modal', { hasText: '指纹' }).locator('.btn.primary').click();
await win.waitForTimeout(1500);

async function submit(dir) {
  await qf((d) => { window.__qf.submitDir(d).catch(() => null); }, dir);
  await win.locator('.modal', { hasText: '提交到超算' }).waitFor({ timeout: 15000 });
  await win.waitForTimeout(600);
  await win.locator('.modal .btn', { hasText: '上传并提交' }).click();
  const again = win.locator('.modal', { hasText: '远程目录已有结果' });
  await again.waitFor({ timeout: 2500 }).then(() => again.locator('.btn.danger, .btn.primary').last().click()).catch(() => {});
}

// ---------- 1. 找不到 POTCAR → 自动查找 → 选中 vaspkit 的库 → 继续提交 ----------
await submit(calc1);
const pm = win.locator('.potcar-modal');
await pm.waitFor({ timeout: 30000 });
const intro = await pm.locator('.modal-body').textContent();
check('对话框说明缺哪些 POTCAR 和当前路径', /O、C、H/.test(intro) && intro.includes(WRONG), intro.slice(0, 200));
await pm.locator('.pf-status', { hasText: '已选中' }).waitFor({ timeout: 60000 });
const rows = await pm.locator('.pf-row').allTextContents();
const sel = await pm.locator('.pf-row.sel .mono').textContent().catch(() => '');
check('找到多个库，默认选中 ~/.vaspkit 里的 PBE_PATH', rows.length >= 2 && sel === GOOD && /vaspkit/.test(rows[0]), `${rows.length} 个；选中 ${sel}`);
check('标出库里是否包含所需元素', /包含所需的 O、C、H/.test(rows[0]), rows[0]);
await shot('01-potcar-dialog');
await pm.locator('.btn.primary', { hasText: '使用此路径并继续提交' }).click();
await win.waitForFunction(() => window.__qf.state.jobs.length > 0, null, { timeout: 30000 }).catch(() => {});
const jobs = await qf(() => window.__qf.state.jobs.map(j => ({ id: j.id, name: j.name, dir: j.remoteDir })));
check('作业已提交', jobs.length === 1 && jobs[0].name === 'C2H4O4_aimd', JSON.stringify(jobs));
const rd1 = remoteDirOf('C2H4O4_aimd');
check('远程 POTCAR 完整、元素顺序与 POSCAR 一致', rd1 && fs.existsSync(path.join(rd1, 'POTCAR')) && titles(path.join(rd1, 'POTCAR')).join(',') === 'O,C,H', rd1 && fs.existsSync(path.join(rd1, 'POTCAR')) ? titles(path.join(rd1, 'POTCAR')).join(',') : '无');
check('没有留下临时文件', rd1 && !fs.existsSync(path.join(rd1, 'POTCAR.qf.tmp')));
check('新路径已保存到集群配置', settings().servers[0].profile.potcarRoot === GOOD, settings().servers[0].profile.potcarRoot);
const meta1 = JSON.parse(fs.readFileSync(path.join(calc1, 'qf_calc.json'), 'utf8'));
// v0.0.4 起 qf_calc.json 只记元素顺序与赝势名，不再存拼接命令：每次提交都按当前 POSCAR 重新生成
check('qf_calc.json 不再保存拼接命令，只记元素与赝势名', !('command' in meta1.potcar) && meta1.potcar.order.join() === 'O,C,H' && meta1.potcar.names.length === 3, JSON.stringify(meta1.potcar));
const js1 = fs.readFileSync(path.join(calc1, 'C2H4O4_aimd.sh'), 'utf8');
check('本地作业脚本改成新路径', js1.includes(GOOD) && !js1.includes(WRONG));
check('远程作业脚本也已更新', rd1 && fs.readFileSync(path.join(rd1, 'C2H4O4_aimd.sh'), 'utf8').includes(GOOD) && !fs.readFileSync(path.join(rd1, 'C2H4O4_aimd.sh'), 'utf8').includes(WRONG));
const logTxt = await qf(() => document.querySelector('#log-view')?.innerText || '');
check('日志记录了找不到与改用的路径', /超算上找不到 POTCAR/.test(logTxt) && logTxt.includes('POTCAR 库路径已改为 ' + GOOD), logTxt.slice(-400));

// ---------- 2. 远程留着缺元素的 POTCAR（旧版失败留下的）→ 重新拼接 ----------
fs.mkdirSync(path.join(home, path.basename(path.dirname(rd1)), 'C2H4O4_md2'), { recursive: true });
const rd2pre = path.join(home, path.basename(path.dirname(rd1)), 'C2H4O4_md2');
fs.writeFileSync(path.join(rd2pre, 'POTCAR'), '   TITEL  = PAW_PBE O 08Apr2002\n   ENMAX  =  400.000; ENMIN  =  300.000 eV\n');
await submit(calc2);
await win.waitForFunction(() => window.__qf.state.jobs.length > 1, null, { timeout: 30000 }).catch(() => {});
check('第二个作业直接提交（不再弹窗）', (await qf(() => window.__qf.state.jobs.length)) === 2 && !(await win.locator('.potcar-modal').count()));
check('缺元素的旧 POTCAR 被重新拼接为完整的', titles(path.join(rd2pre, 'POTCAR')).join(',') === 'O,C,H', titles(path.join(rd2pre, 'POTCAR')).join(','));
const js2 = fs.readFileSync(path.join(calc2, 'C2H4O4_md2.sh'), 'utf8');
check('提交前已按当前设置改写作业脚本（不用等失败）', js2.includes(GOOD) && !js2.includes(WRONG));

// ---------- 3. 设置页“查找…” ----------
await qf(() => window.__qf.openSettings('servers'));
await win.waitForTimeout(600);
await win.locator('[data-k="potcar-find"]').click();
await win.locator('.pf-found .btn').first().waitFor({ timeout: 60000 });
const found = await win.locator('.pf-found .btn').allTextContents();
check('“查找…”列出 vaspkit 的库和常见位置的库', found.length >= 2 && found[0].includes(GOOD) && found.some(t => t.includes(path.join(home, 'potpaw_PBE'))), found.join(' | '));
await shot('02-settings-find');
await win.locator('.pf-found .btn').nth(1).click();
const val = await win.locator('[data-k="potcar-find"]').locator('xpath=..').locator('input').first().inputValue();
check('点一下填入输入框', val === path.join(home, 'potpaw_PBE'), val);
await win.locator('.modal-foot .btn', { hasText: '取消' }).click();
await win.waitForTimeout(400);

// ---------- 4. 取消 → 错误提示完整显示“去哪里设置” ----------
await qf(() => { window.__qf.state.settings.servers[0].profile.potcarRoot = '/nonexistent/pp'; });
const calc3 = makeCalc('C2H4O4_md3');
await qf(() => window.__qf.refreshTree?.());
await submit(calc3);
await win.locator('.potcar-modal').waitFor({ timeout: 30000 });
await win.locator('.potcar-modal .modal-foot .btn', { hasText: '取消' }).click();
await win.locator('.toast.error').last().waitFor({ timeout: 10000 });
const t4 = await win.locator('.toast.error').last().textContent();
check('取消后的错误提示写明缺什么、当前路径和去哪里设置', /O、C、H/.test(t4) && t4.includes('/nonexistent/pp') && /集群配置 → POTCAR 库路径/.test(t4) && /查找…/.test(t4), t4);
await shot('03-cancel-toast');

console.log('\n错误：'); console.log(errors.length ? errors.join('\n') : '无');
await app.close(); sshd.close();
process.exit(errors.length ? 1 : 0);
