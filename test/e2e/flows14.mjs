// 端到端测试（十四）：v0.0.4 安全与化学参数
//   1) 没有密钥：对公网服务商不发送任何请求；换服务商后密钥栏显示“未保存”
//   2) 向导：FeCl3 的自旋态直接点选；CeO2 能带一键换原胞
//   3) 把 POSCAR 的 Cu 改成 Ni 后提交：POTCAR 按 Ni 拼接；恶意 qf_calc.json 里的命令不会执行
//   4) 带电分子：提交时自动写 NELECT
//   5) AI 权限：项目外文件和私钥被拒绝，超算上其他目录先询问；当前文件可以不附带
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';
import { startFakeLLM } from './fake-llm.mjs';
import { writePOSCAR, boxMolecule, makeStructure } from '../../src/core/structure.js';
import { buildBulk } from '../../src/core/crystal.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = process.env.SHOTS || '/tmp/qf-shots14';
fs.mkdirSync(out, { recursive: true });
const sshd = await startMockSSHD({}), home = sshd.home;
const llm = await startFakeLLM();
fs.mkdirSync(path.join(home, 'other')); fs.writeFileSync(path.join(home, 'other', 'notes.txt'), 'remote notes');
fs.mkdirSync(path.join(home, '.ssh'), { recursive: true }); fs.writeFileSync(path.join(home, '.ssh', 'id_rsa'), 'PRIVATE');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-')), base = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-b-')), proj = path.join(base, 'proj');
fs.mkdirSync(proj); fs.mkdirSync(path.join(base, 'secret-notes')); fs.writeFileSync(path.join(base, 'secret-notes', 'a.txt'), 'LOCAL SECRET');
fs.writeFileSync(path.join(proj, 'fecl3.xyz'), '4\nFeCl3\nFe 0 0 0\nCl 2.2 0 0\nCl -1.1 1.905 0\nCl -1.1 -1.905 0\n');
fs.writeFileSync(path.join(proj, 'ceo2.vasp'), writePOSCAR(buildBulk({ material: 'CeO2' })).text);
fs.writeFileSync(path.join(proj, 'cu.vasp'), writePOSCAR(buildBulk({ material: 'Cu' })).text);
fs.writeFileSync(path.join(proj, 'oh.vasp'), writePOSCAR(boxMolecule(Object.assign(makeStructure([{ el: 'O', x: 0, y: 0, z: 0 }, { el: 'H', x: 0, y: 0, z: 0.97 }]), { charge: -1 }))).text);
const PROFILE = { scheduler: 'slurm', partition: 'cpu', coresPerNode: 8, memPerNodeGB: 64, nodes: 1, walltime: '24:00:00', potcarRoot: home + '/potpaw_PBE', remoteRoot: '~/calc', modules: { gaussian: '', vasp: '', xtb: '', crest: '', multiwfn: '' } };
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ onboarded: true, recentProjects: [proj],
  servers: [{ id: 's1', name: '测试集群', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', keyPath: '', jump: null, profile: PROFILE }],
  patrol: { enabled: true, interval: 10, ai: 'changes', notify: true } }));

const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
const win = await app.firstWindow();
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 980));
const errors = [];
win.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message + ' ' + (e.stack || '').split('\n')[1]));
const shot = async (n) => { await win.waitForTimeout(400); await win.screenshot({ path: path.join(out, 'v4-' + n + '.png') }); console.log('📸', n); };
const check = (nm, ok, extra = '') => { console.log(`${ok ? '✓' : '✗'} ${nm}${extra ? '：' + extra : ''}`); if (!ok) errors.push('检查失败：' + nm + (extra ? '：' + extra : '')); };
const qf = (fn, arg) => win.evaluate(fn, arg);
await win.waitForTimeout(3500);

// ---------- 1. 没有密钥 ----------
const noKey = await qf(() => window.qf.llm.chat({ messages: [{ role: 'user', content: 'hi' }] }).then(() => 'sent', e => e.message));
check('默认 DeepSeek、没有密钥：不发送并说明原因', /还没有设置 api\.deepseek\.com 的 API 密钥/.test(noKey), noKey);
check('状态栏显示未设置密钥', /AI：未设置密钥/.test(await win.locator('body').innerText()));
await qf(() => window.qf.settings.setSecret('llm:apiKey@api.deepseek.com', 'sk-deepseek').then(() => window.__qf.openSettings('ai')));
const st = win.locator('.modal', { hasText: '设置' }).last();
await st.locator('select').first().waitFor();
const keyPh = () => st.locator('input[type=password]').getAttribute('placeholder');
check('DeepSeek 的密钥显示已保存', /已保存/.test(await keyPh()));
await st.locator('select').nth(1).selectOption('moonshot'); await win.waitForTimeout(300);
check('切到 Kimi：密钥栏为空，旧密钥不会带过去', /粘贴这个服务商的密钥/.test(await keyPh()));
const km = await qf(() => window.qf.llm.models({ baseUrl: 'https://api.moonshot.cn/v1' }).then(() => 'sent', e => e.message));
check('用 Kimi 地址获取模型列表：没有发送 DeepSeek 的密钥', /还没有设置 api\.moonshot\.cn/.test(km), km);
await shot('01-settings-ai');
await st.locator('.wiz-nav div', { hasText: 'VASP POTCAR' }).click(); await shot('02-settings-potcar');
await st.locator('.btn', { hasText: '取消' }).click();

// ---------- 2. 向导 ----------
await qf((p) => { window.__qf.openWizard({ software: 'gaussian', structurePath: p }); }, path.join(proj, 'fecl3.xyz'));
const wz = win.locator('.wiz-modal'); await wz.waitFor(); await win.waitForTimeout(1500);
const spin = wz.locator('[data-k=spin-opt]');
check('FeCl3：提示确认自旋态并给出候选', (await spin.count()) === 3, (await spin.allInnerTexts()).join(' / '));
await shot('03-wizard-spin');
await spin.filter({ hasText: '多重度 6' }).click(); await win.waitForTimeout(900);
check('点选后写入 0 6，提示消失', (await spin.count()) === 0);
const gjf = await qf(() => [...document.querySelectorAll('.wiz-modal .ftabs div')].map(d => d.textContent));
await wz.locator('.ftabs div', { hasText: '.gjf' }).click();
check('gjf 里是 0 6', /\n0 6\n/.test(await wz.locator('.wiz-prev textarea').inputValue()), gjf.join(','));
await wz.locator('.btn', { hasText: '取消' }).click(); await win.waitForTimeout(400);
await qf((p) => { window.__qf.openWizard({ software: 'vasp', structurePath: p, preset: { task: 'band' } }); }, path.join(proj, 'ceo2.vasp'));
await wz.waitFor(); await win.waitForTimeout(1500);
check('CeO2 惯用胞算能带：提示换原胞', await wz.locator('[data-k=to-primitive]').count() === 1);
await shot('04-wizard-band');
await wz.locator('[data-k=to-primitive]').click(); await win.waitForTimeout(1000);
await wz.locator('.ftabs div', { hasText: 'KPOINTS' }).click();
check('换原胞后用 fcc 路径，没有错误', /Band path \(fcc\)/.test(await wz.locator('.wiz-prev textarea').inputValue()) && await wz.locator('.issue.error').count() === 0);
await wz.locator('.ftabs div', { hasText: 'POSCAR' }).click();
check('原胞只有 3 个原子', /\n\s+1\s+2\n/.test(await wz.locator('.wiz-prev textarea').inputValue()));
await shot('05-wizard-primitive');
await wz.locator('.btn', { hasText: '取消' }).click();

// ---------- 3. 改了 POSCAR 元素后提交；恶意 qf_calc.json ----------
await qf(() => { window.__qf.connect(); });
await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal .btn.primary').click();
await win.locator('.modal', { hasText: '指纹' }).waitFor({ timeout: 15000 }); await win.locator('.modal .btn.primary').click(); await win.waitForTimeout(1500);
const mk = (name, pos, incar, meta = {}) => { const d = path.join(proj, name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'POSCAR'), pos); fs.writeFileSync(path.join(d, 'INCAR'), incar); fs.writeFileSync(path.join(d, 'KPOINTS'), 'k\n0\nGamma\n 2 2 2\n 0 0 0\n');
  fs.writeFileSync(path.join(d, 'qf_calc.json'), JSON.stringify({ software: 'vasp', name, mainLog: 'OUTCAR', outputs: ['OUTCAR'], script: 'job.sh', potcar: { order: ['Cu'], names: ['Cu'] }, ...meta })); fs.writeFileSync(path.join(d, 'job.sh'), `#!/bin/bash\n#SBATCH -J ${name}\n#SBATCH -N 1\n#SBATCH --ntasks-per-node=8\n[ -s POTCAR ] || { cat ${home}/potpaw_PBE/Cu/POTCAR > POTCAR.qf.tmp && mv -f POTCAR.qf.tmp POTCAR; } || { rm -f POTCAR.qf.tmp; false; }\nmpirun -np 8 vasp_std > vasp.out 2>&1\necho "QF_DONE $?"\n`); return d; };
const INC = 'ENCUT = 520\nISMEAR = 0\nSIGMA = 0.05\nNSW = 0\nIBRION = -1\n';
const submit = async (d) => {
  const n0 = await qf(() => window.__qf.state.jobs.length);
  await qf((x) => { window.__qf.submitDir(x).catch(() => null); }, d);
  const sm = win.locator('.submit-modal'); await sm.waitFor({ timeout: 15000 }); await win.waitForTimeout(900);
  const script = await sm.locator('textarea.sub-script').inputValue(), checks = await sm.locator('.sub-checks').innerText(), cat = await sm.locator('.sub-cmd').first().innerText();
  await sm.locator('.modal-foot .btn', { hasText: '上传并提交' }).click(); await win.waitForTimeout(600);
  const c = win.locator('.modal', { hasText: '提交前检查有错误' }); if (await c.count()) await c.locator('.btn', { hasText: '仍然继续' }).click();
  await win.waitForFunction((n) => window.__qf.state.jobs.length > n, n0, { timeout: 30000 }).catch(() => {});
  return { script, cat, checks, dir: await qf(() => window.__qf.state.jobs[0]?.remoteDir) };
};
const ni = mk('ni_doped', fs.readFileSync(path.join(proj, 'cu.vasp'), 'utf8').replace(/\bCu\b/g, 'Ni'), INC + 'ISPIN = 2\nMAGMOM = 4*2\n', { script: 'job.sh; touch ~/PWNED1 #.sh', potcar: { order: ['Cu', '$(touch ~/PWNED2)'], names: [], command: 'touch ~/PWNED3' } });
const r1 = await submit(ni);
check('脚本里的拼接行改成 Ni', /potpaw_PBE\/Ni\/POTCAR/.test(r1.script) && !/potpaw_PBE\/Cu\/POTCAR/.test(r1.script));
check('提交窗口第 3 步显示的拼接命令是 Ni', /potpaw_PBE\/Ni\/POTCAR/.test(r1.cat), r1.cat);
const pot = fs.readFileSync(path.join(r1.dir, 'POTCAR'), 'utf8');
check('超算上的 POTCAR 是 Ni', /TITEL\s+= PAW_PBE Ni/.test(pot) && !/PAW_PBE Cu/.test(pot));
check('恶意 qf_calc.json 没有执行任何命令', !fs.readdirSync(home).some(f => /PWNED/.test(f)));
check('日志说明元素变化', /POSCAR 的元素由 Cu 变为 Ni/.test(await win.locator('#log-view').textContent()));

// ---------- 4. 带电分子 ----------
const r2 = await submit(mk('oh_minus', fs.readFileSync(path.join(proj, 'oh.vasp'), 'utf8'), INC.replace('520', '450') + 'ISPIN = 1\n', { potcar: { order: ['O', 'H'], names: ['O', 'H'] } }));
check('OH⁻：本地与超算的 INCAR 都写入 NELECT = 8', /^NELECT = 8$/m.test(fs.readFileSync(path.join(proj, 'oh_minus', 'INCAR'), 'utf8')) && /^NELECT = 8$/m.test(fs.readFileSync(path.join(r2.dir, 'INCAR'), 'utf8')));
check('提示同一项目 ENCUT 不一致', /本项目另有 1 个计算用了 520/.test(r2.checks), r2.checks.replace(/\n+/g, ' | ').slice(0, 200));

// ---------- 5. AI 权限 ----------
check('巡检设为 AI 解读，但没有密钥：假服务器一次请求也没有收到', llm.server.requests.length === 0, String(llm.server.requests.length));
await qf((p) => window.qf.settings.set({ llm: { provider: 'custom', baseUrl: `http://127.0.0.1:${p}/v1`, model: 'fake', strongModel: 'fake' } }), llm.port);
await qf((p) => window.__qf.openFile(p), path.join(proj, 'ni_doped', 'INCAR')); await win.waitForTimeout(1200);
await qf(() => window.__qf.emit('show-chat')); await win.waitForTimeout(500);
const pill = win.locator('[data-k=ctx-file]');
check('对话框上方列出会附带的文件', /INCAR/.test(await pill.innerText()));
await pill.click(); check('点一下就不附带', /off/.test(await pill.getAttribute('class')));
await win.locator('#chat-text').fill('权限测试'); await win.locator('#chat-send').click();
const card = win.locator('.confirm-card', { hasText: '本项目以外的位置' }); await card.waitFor({ timeout: 15000 });
check('读超算上其他目录先询问', /other\/notes\.txt/.test(await card.innerText()));
await shot('06-ai-remote-ask');
await card.locator('.btn', { hasText: '不允许' }).click(); await win.locator('.msg.ai', { hasText: '权限测试完成' }).waitFor({ timeout: 15000 });
const sent = JSON.stringify(llm.server.requests);
check('项目外的文件、私钥、未允许的文件都没有发给 AI', !/LOCAL SECRET|PRIVATE|remote notes/.test(sent));
check('工具结果说明了拒绝原因', /只能访问项目文件夹内的文件/.test(sent) && /私钥或凭据类文件/.test(sent) && /用户不允许/.test(sent));
check('取消附带后，当前文件内容没有发送', !/MAGMOM = 4\*2/.test(sent));
await qf(() => window.qf.settings.set({ llm: { enabled: false } }));
check('关闭 AI 功能后主进程拒绝请求', /已关闭/.test(await qf(() => window.qf.llm.chat({ messages: [] }).then(() => 'sent', e => e.message))));

console.log('\n错误：'); console.log(errors.length ? errors.join('\n') : '无');
await app.close(); sshd.close(); llm.close?.();
process.exit(errors.length ? 1 : 0);
