// 界面遮挡审计：多种窗口尺寸 × 主要界面状态，自动检查
//   ① 两个可见元素互相重叠（排除父子关系、Monaco/3D/终端内部）
//   ② 文字被截断却没有省略号（overflow:hidden 且 scrollWidth > clientWidth）
//   ③ 控件超出窗口或被不可滚动的容器裁掉
// 每个状态都截图，报告写到 $SHOTS/audit.json
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startMockSSHD } from '../mock-sshd.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FX = path.join(root, 'test', 'fixtures');
const out = process.env.SHOTS || '/tmp/qf-audit';
fs.mkdirSync(out, { recursive: true });
const SIZES = (process.env.SIZES || '1280x720,1366x768,1536x864,1920x1080').split(',').map(s => s.split('x').map(Number));
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const sshd = await startMockSSHD({ scheduler: 'lsf' });

function makeProject() {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-audit-'));
  fs.mkdirSync(path.join(proj, 'c2_opt'));
  fs.writeFileSync(path.join(proj, 'c2_opt', 'job.gjf'), '%nprocshared=8\n%mem=8GB\n#p B3LYP/def2SVP Opt Freq EmpiricalDispersion=GD3BJ\n\nC2H2O6 opt\n\n0 1\n C -0.456866 0.880284 0.117395\n C -0.951316 -0.574162 0.117540\n O -1.111260 1.819977 0.450924\n H 2.130160 -0.719603 0.349003\n O -0.612251 -1.347273 0.977409\n O -1.809807 -0.779598 -0.865933\n H -2.165799 -1.686823 -0.818108\n O 2.241828 -0.620674 0.281331\n O 1.484190 -0.100268 -0.737265\n O 0.867891 1.099046 -0.224030\n\n');
  fs.mkdirSync(path.join(proj, 'pt_relax'));
  fs.copyFileSync(path.join(FX, 'POSCAR'), path.join(proj, 'pt_relax', 'POSCAR'));
  fs.writeFileSync(path.join(proj, 'orb.cub'), 'cube\n orbital\n    1   -2.0  -2.0  -2.0\n    2    4.0   0.0   0.0\n    2    0.0   4.0   0.0\n    2    0.0   0.0   4.0\n    8    8.0   0.0   0.0   0.0\n 0.1 -0.1\n 0.2 -0.2\n 0.1 -0.1\n 0.2 -0.2\n');
  fs.writeFileSync(path.join(proj, 'pt_relax', 'INCAR'), 'SYSTEM = Pt\nENCUT = 400\nISPIN = 1\nIBRION = 2\nISIF = 2\nNSW = 300\n');
  fs.writeFileSync(path.join(proj, 'pt_relax', 'KPOINTS'), 'k\n0\nGamma\n 4 4 1\n 0 0 0\n');
  fs.writeFileSync(path.join(proj, 'pt_relax', 'job.sh'), '#!/bin/bash\n#BSUB -J pt\n#BSUB -q normal\n#BSUB -n 40\n#BSUB -R "span[ptile=40]"\n#BSUB -W 24:00\ncd "${LS_SUBCWD:-$PWD}"\nmpirun vasp_std > vasp.out\n');
  for (const f of ['opt_freq.log', 'water.xyz']) fs.copyFileSync(path.join(FX, f), path.join(proj, f));
  return proj;
}

// 在页面里运行的检查
function auditPage(scope) {
  // 弹出层（右键菜单、对话框、历史对话下拉）单独检查：它们本来就盖在页面上
  const roots = scope === 'auto' ? (document.querySelector('.ctx-menu') ? [document.querySelector('.ctx-menu')] : document.querySelector('.modal-back:last-of-type .modal') ? [document.querySelector('.modal-back:last-of-type .modal')] : document.querySelector('.chat-list') ? [document.querySelector('.chat-list')] : [document.querySelector('#app')]) : [document.querySelector(scope)];
  const SKIP = '.monaco-editor, .monaco-diff-editor, #viewer3d, .build-view canvas, .chat-3d, #term-host, .wl-hero, .toast-wrap, .xterm, canvas, svg, option, datalist, .monaco-aria-container, .ta-hl';   // .ta-hl：AI 输入框 @引用高亮层，故意与输入框重叠、不接收鼠标
  const isText = (el) => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const interactive = (el) => /^(BUTTON|INPUT|SELECT|TEXTAREA|A|LABEL|H1|H2|H3|H4|KBD|CODE|B)$/.test(el.tagName) || el.classList.contains('tab') || el.classList.contains('it') || el.classList.contains('ptab') || el.classList.contains('site');
  const visRect = (el) => {
    let r = el.getBoundingClientRect();
    let x1 = r.left, y1 = r.top, x2 = r.right, y2 = r.bottom;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') { const q = p.getBoundingClientRect(); x1 = Math.max(x1, q.left); y1 = Math.max(y1, q.top); x2 = Math.min(x2, q.right); y2 = Math.min(y2, q.bottom); }
    }
    x1 = Math.max(x1, 0); y1 = Math.max(y1, 0); x2 = Math.min(x2, innerWidth); y2 = Math.min(y2, innerHeight);
    return x2 - x1 > 1 && y2 - y1 > 1 ? { x1, y1, x2, y2 } : null;
  };
  const name = (el) => {
    const id = el.id ? '#' + el.id : ''; const cls = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    const t = (el.innerText || el.value || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    return `${el.tagName.toLowerCase()}${id}${cls}${t ? ` "${t}"` : ''}`;
  };
  const problems = [];
  const els = [];
  for (const rootEl of roots) for (const el of rootEl.querySelectorAll('*')) {
    if (el.closest(SKIP)) continue;
    if (!(interactive(el) || isText(el))) continue;
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const vr = visRect(el); if (!vr) continue;
    els.push({ el, vr });
    // ② 文字截断无省略号
    const cs = getComputedStyle(el);
    if (isText(el) && el.scrollWidth > el.clientWidth + 2 && (cs.overflowX === 'hidden' || cs.overflow === 'hidden') && cs.textOverflow !== 'ellipsis' && cs.whiteSpace === 'nowrap')
      problems.push({ type: 'clipped-text', a: name(el), w: el.clientWidth, sw: el.scrollWidth });
    // ③ 被裁掉一部分（真实矩形比可见矩形大，且裁剪它的容器不可滚动）
    const r = el.getBoundingClientRect();
    const cut = (r.width - (vr.x2 - vr.x1) > 4 && r.width < 600) || (r.height - (vr.y2 - vr.y1) > 4 && r.height < 120);
    if (cut && /^(BUTTON|INPUT|SELECT)$/.test(el.tagName)) {
      let scrollable = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const c2 = getComputedStyle(p); if (/(auto|scroll)/.test(c2.overflowX + c2.overflowY) && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)) { scrollable = true; break; } }
      if (!scrollable) problems.push({ type: 'cut-off', a: name(el), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] });
    }
  }
  // ⑤ 被其他东西盖住：在控件可见区域的中心点取最上层元素，不是它自己（或它的子元素）就说明被遮挡
  for (const { el, vr } of els) {
    if (!/^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName) && !el.classList.contains('tab') && !el.classList.contains('ptab') && !el.classList.contains('it')) continue;
    if (getComputedStyle(el).pointerEvents === 'none') continue;
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5]]) {
      const x = vr.x1 + (vr.x2 - vr.x1) * fx, y = vr.y1 + (vr.y2 - vr.y1) * fy;
      const top = document.elementFromPoint(x, y);
      if (!top || el.contains(top) || top.contains(el) || top.closest('.toast-wrap')) continue;
      if (el.tagName === 'LABEL' || (top.tagName === 'LABEL' && top.control === el)) continue;
      problems.push({ type: 'covered', a: name(el), b: name(top) });
      break;
    }
  }
  // ④ 关键区域被挤得太小
  for (const [sel, w, hh, label] of [['#viewer-canvas', 160, 110, '3D 画布'], ['#monaco-host', 280, 120, '编辑器'], ['#diff-host', 280, 120, '对比视图'], ['#inspector', 250, 200, '参数面板'], ['.wiz-form', 300, 200, '向导表单'], ['.wiz-prev', 300, 200, '向导预览'], ['#chat-msgs', 240, 120, 'AI 对话']]) {
    const el = document.querySelector(sel);
    if (!el || !el.checkVisibility() || (scope === 'auto' && !roots[0].contains(el))) continue;
    const r = el.getBoundingClientRect();
    if (r.width < w || r.height < hh) problems.push({ type: 'squeezed', a: `${label} ${sel}`, rect: [Math.round(r.width), Math.round(r.height)] });
  }
  // ① 重叠
  for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
    const A = els[i], B = els[j];
    if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
    const ox = Math.min(A.vr.x2, B.vr.x2) - Math.max(A.vr.x1, B.vr.x1), oy = Math.min(A.vr.y2, B.vr.y2) - Math.max(A.vr.y1, B.vr.y1);
    if (ox > 3 && oy > 3) {
      // label 包住 input 的情况（label 后面紧跟控件）不算
      if (A.el.tagName === 'LABEL' && A.el.control === B.el) continue;
      problems.push({ type: 'overlap', a: name(A.el), b: name(B.el), area: Math.round(ox * oy) });
    }
  }
  problems.n = els.length;
  return { problems, n: els.length };
}

const report = {};
let total = 0;
for (const [W, H] of SIZES) {
  const proj = makeProject();
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ud-'));
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
    onboarded: true, recentProjects: [proj], local: { multiwfn: { mode: 'local', exe: '/opt/Multiwfn/Multiwfn' } },
    servers: [{ id: 's1', name: '课题组超算', host: '127.0.0.1', port: sshd.port, username: 'zhang', auth: 'password', profile: { scheduler: 'lsf', partition: 'normal', coresPerNode: 40, memPerNodeGB: 187, nodes: 1, walltime: '24:00:00', potcarRoot: sshd.home + '/potpaw_PBE' } }],
    llm: { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'test-model' },
  }));
  const app = await electron.launch({ args: [root, '--no-sandbox', '--disable-gpu'], env: { ...process.env, QF_TEST_USERDATA: ud }, timeout: 60000 });
  const win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }, [w, hh]) => { const b = BrowserWindow.getAllWindows()[0]; b.setContentSize(w, hh); }, [W, H]);
  await win.waitForTimeout(3500);
  const qf = (fn, arg) => win.evaluate(fn, arg);
  const tag = `${W}x${H}`;
  const states = [
    ['welcome', async () => { await qf(() => { for (const t of [...window.__qf.state.tabs]) window.__qf.state.tabs.splice(0); }); await qf(() => window.__qf.emit('active-tab', null)); }],
    ['gjf', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'c2_opt', 'job.gjf')); await qf(() => window.__qf.emit('inspector', { tab: 'params' })); await qf(() => { window.__qf.state.inspector.open = false; window.__qf.emit('view', null); }); }],
    ['gjf-params', async () => { await qf(() => window.__qf.emit('inspector', { tab: 'params' })); }],
    ['gjf-struct', async () => { await qf(() => window.__qf.emit('inspector', { tab: 'struct' })); await win.locator('#inspector .atoms tbody tr').nth(3).click().catch(() => {}); await win.locator('#inspector .atoms tbody tr').nth(7).click({ modifiers: ['Control'] }).catch(() => {}); }],
    ['gjf-pending', async () => { await qf(() => window.__qf.emit('inspector', { tab: 'params' })); await win.locator('#inspector [data-k="method"]').fill('M062X'); await win.waitForTimeout(600); }],
    ['incar', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'pt_relax', 'INCAR')); }],
    ['script', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'pt_relax', 'job.sh')); }],
    ['poscar', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'pt_relax', 'POSCAR')); await qf(() => window.__qf.emit('inspector', { tab: 'struct' })); }],
    ['result', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'opt_freq.log')); }],
    ['panel-problems', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'c2_opt', 'job.gjf')); await qf(() => window.__qf.emit('panel', 'problems')); }],
    ['wizard-gaussian', async () => { qf(() => { window.__qf.openWizard({ software: 'gaussian' }); }); await win.locator('.wiz-modal').waitFor(); }, true],
    ['wizard-vasp', async () => { qf((p) => { window.__qf.openWizard({ software: 'vasp', structurePath: p }); }, path.join(proj, 'pt_relax', 'POSCAR')); await win.locator('.wiz-modal').waitFor(); }, true],
    ['builder-describe', async () => { qf(() => { window.__qf.openBuilder(); }); await win.locator('.modal .wiz-nav').waitFor(); }, true],
    ['builder-surface', async () => { qf(() => { window.__qf.openBuilder({ kind: 'surface' }); }); await win.locator('.modal .wiz-nav').waitFor(); await win.waitForTimeout(1500); }, true],
    ['settings-servers', async () => { qf(() => { window.__qf.openSettings('servers'); }); await win.locator('.site-mgr').waitFor(); }, true],
    ['settings-ai', async () => { qf(() => { window.__qf.openSettings('ai'); }); await win.locator('.settings').waitFor(); }, true],
    ['submit', async () => { qf((d) => { window.__qf.submitDir(d).catch(() => {}); }, path.join(proj, 'pt_relax')); await win.locator('.submit-modal').waitFor(); await win.waitForTimeout(900); }, true],
    ['onboarding', async () => { qf(() => { window.__qf.openOnboarding({ force: true }); }); await win.locator('.onboarding').waitFor(); }, true],
    // 1.0.1 / 1.0.2
    ['geom-card', async () => { await qf((p) => window.__qf.openFile(p), path.join(proj, 'c2_opt', 'job.gjf')); await qf(() => window.__qf.emit('inspector', { tab: 'struct' })); const r = win.locator('#inspector .atoms tbody tr'); await r.nth(0).click(); await r.nth(1).click({ modifiers: ['Control'] }); await r.nth(2).click({ modifiers: ['Control'] }); }],
    ['chat-history', async () => { await qf(() => { document.querySelector('#chat-hist')?.click(); }); await win.locator('.chat-list').waitFor({ timeout: 3000 }).catch(() => {}); }],
    ['jobs-patrol', async () => { await qf(() => { document.querySelector('#chat-hist')?.click(); }); await qf(() => { const j = { id: '884201', server: 's1', serverName: '课题组超算', scheduler: 'lsf', name: 'c2_opt', software: 'gaussian', remoteDir: '/home/zhang/p/c2_opt', mainLog: 'job.log', state: 'running', elapsed: '01:20:00', submitted: Date.now() - 4.8e6,
      patrol: { on: true, last: Date.now(), hist: [], seen: [], report: { t: Date.now(), kind: 'opt', stage: '第 1/2 个子任务 · 几何优化第 12 步（上限 100） · 收敛判据 2/4 已满足', progress: null, count: 12, metrics: [['最大受力', '1.20e-3（阈值 4.50e-4）Hartree/Bohr'], ['最新能量', '-230.123456 Hartree']], alerts: [{ key: 'walltime-90', level: 'warn', msg: '已用掉 91% 的作业时长，只剩约 7 分钟', fix: '到时会被终止' }], series: { label: 'SCF 能量 / Hartree', y: [-230.1, -230.11, -230.115, -230.12] } },
        ai: { text: '进度：几何优化第 12 步。\n提醒：时长快用完。\n建议：准备续算。', t: Date.now() } } };
      window.__qf.state.jobs.unshift(j); window.__qf.emit('panel', 'jobs'); window.__qf.emit('jobs-render'); }); await win.waitForTimeout(300); }],
    ['patrol-modal', async () => { await win.locator('#jobs-view td.pcell').first().click(); await win.locator('.patrol-modal').waitFor({ timeout: 3000 }); }, true],
    ['settings-patrol', async () => { qf(() => { window.__qf.openSettings('patrol'); }); await win.locator('.settings').waitFor(); }, true],
    ['settings-local', async () => { qf(() => { window.__qf.openSettings('local'); }); await win.locator('.settings').waitFor(); }, true],
    ['tools-installer', async () => { qf(() => { window.__qf.openInstaller('s1'); }); await win.locator('.tools-form').waitFor(); }, true],
    // 1.0.3
    ['builder-complex', async () => { qf(() => { window.__qf.openBuilder({ kind: 'complex' }); }); await win.locator('.modal .cx-list').waitFor(); }, true],
    ['wizard-multiwfn', async () => { qf(() => { window.__qf.openWizard({ software: 'multiwfn' }); }); await win.locator('.wiz-modal').waitFor(); await win.waitForTimeout(500); }, true],
    ['picker', async () => { qf(() => { window.__qf.openWizard({ software: 'gaussian' }); }); await win.locator('.wiz-modal [data-k="wiz-pick"]').click(); await win.locator('.picker-modal .pk-it').first().waitFor({ timeout: 5000 }); await win.waitForTimeout(400); }, true],
    ['save-calc', async () => { qf((p) => { window.__qf.openWizard({ software: 'gaussian', structurePath: p }); }, path.join(proj, 'c2_opt', 'job.gjf')); await win.locator('.wiz-modal').waitFor(); await win.waitForTimeout(800); await win.locator('.modal-foot .btn', { hasText: '保存到项目' }).click(); await win.locator('.modal .btn.danger', { hasText: '仍然保存' }).click({ timeout: 3000 }).catch(() => {}); await win.locator('.save-modal .ft-row').first().waitFor(); await win.waitForTimeout(500); }, true],
    ['wfn-prep', async () => { fs.mkdirSync(path.join(proj, 'mw'), { recursive: true }); fs.writeFileSync(path.join(proj, 'mw', 'mwfn_cmds.txt'), '7\n11\n1\nq\n'); qf(async (d) => { const m = await import('./js/localrun.js'); m.runMultiwfnLocal(d, { wavefunction: 'job.fchk', server: 's1' }); }, path.join(proj, 'mw')); await win.locator('.wf2-modal').waitFor({ timeout: 5000 }); await win.waitForTimeout(400); }, true],
    // 1.0.5
    ['crest-result', async () => { fs.mkdirSync(path.join(proj, 'conf'), { recursive: true }); fs.writeFileSync(path.join(proj, 'conf', 'crest.out'), fs.readFileSync(path.join(FX, 'crest.out'))); fs.writeFileSync(path.join(proj, 'conf', 'crest_conformers.xyz'), [0, 1, 2, 3].map(() => '3\nc\nO 0 0 0.117\nH 0 0.757 -0.467\nH 0 -0.757 -0.467\n').join('')); await qf((p) => window.__qf.openFile(p), path.join(proj, 'conf', 'crest.out')); await win.waitForTimeout(800); await qf(() => { const v = document.querySelector('#result-view'); v.scrollTop = v.scrollHeight; }); }],
    ['builder-surface-preset', async () => { qf(() => { window.__qf.openBuilder({ kind: 'surface' }); }); await win.locator('.modal [data-k="slab-preset"]').waitFor(); const v = await qf(() => [...document.querySelectorAll('[data-k="slab-preset"] option')].find(o => /^TiO2\(110\)/.test(o.textContent))?.value); await win.locator('[data-k="slab-preset"]').selectOption(v); await win.waitForTimeout(1500); }, true],
    ['remote-dir-picker', async () => { qf((d) => { window.__qf.submitDir(d).catch(() => {}); }, path.join(proj, 'pt_relax')); await win.locator('.submit-modal').waitFor(); await win.locator('[data-k="sub-browse"]').click(); await win.locator('.modal', { hasText: '登录密码' }).waitFor({ timeout: 3000 }).catch(() => {}); if (await win.locator('.modal', { hasText: '登录密码' }).count()) { await win.locator('.modal input[type=password]').fill('secret'); await win.locator('.modal', { hasText: '登录密码' }).locator('.btn.primary').click(); } await win.locator('.modal .btn', { hasText: '信任并继续' }).click({ timeout: 3000 }).catch(() => {}); await win.locator('.rpick [data-k="rd-path"]').waitFor({ timeout: 8000 }); await win.waitForTimeout(600); }, true],
    // 1.0.6
    ['ecp-dialog', async () => { qf(async () => { const m = await import('./js/basisdlg.js'); m.genEcpDialog({ elements: ['Ce', 'O', 'H', 'Pt'], basis: 'def2SVP' }); }); await win.locator('.ecp-modal').waitFor(); await win.locator('[data-k="ecp-ln-large"]').check(); await win.waitForTimeout(300); }, true],
    ['gate-dialog', async () => { qf(async () => { const m = await import('./js/gate.js'); m.gateFiles({ 'ts.gjf': '%mem=8GB\n#p B3LYP-D3BJ/def2SVP Opt=TS Opt Solvent=Water\n\nts\n\n0 2\nO 0 0 0.1173\nH 0 0.7572 -0.4692\nH 0 -0.7572 -0.4692\n\n', 'Ce.gjf': '%mem=8GB\n#p B3LYP/def2SVP Opt\n\nce\n\n0 1\nCe 0 0 0\nO 0 0 1.85\nO 0 0 -1.85\n\n' }, { action: '提交' }); }); await win.locator('.gate-modal').waitFor(); }, true],
    ['folder-check', async () => { qf(async (d) => { const m = await import('./js/gate.js'); m.checkFolder(d); }, proj); await win.locator('.gate-modal').waitFor(); await win.waitForTimeout(400); }, true],
    ['wizard-qcg', async () => { qf((p) => { window.__qf.openWizard({ software: 'xtb', structurePath: p, preset: { mode: 'crest_qcg', nsolv: 12 } }); }, path.join(proj, 'water.xyz')); await win.locator('.wiz-modal [data-k="qcg-solvent"]').waitFor(); await win.waitForTimeout(600); }, true],
    ['cube', async () => { qf((p) => { window.__qf.emit('view-cube', { path: p }); }, path.join(proj, 'orb.cub')); await win.locator('.cube-modal').waitFor(); await win.waitForTimeout(500); }, true],
  ];
  for (const [name, fn, modal] of states) {
    if (ONLY && !ONLY.includes(name)) continue;
    try { await fn(); } catch (e) { console.log(`  ${tag} ${name}: 准备失败 ${e.message.split('\n')[0]}`); }
    await win.waitForTimeout(900);
    if (process.env.INJECT2) await win.evaluate(() => { const d = document.createElement('div'); Object.assign(d.style, { position: 'fixed', left: '300px', top: '0', width: '400px', height: '40px', background: 'red', zIndex: 50 }); document.body.append(d); });
    if (process.env.INJECT) await win.evaluate(() => { const b = document.createElement('button'); b.textContent = 'INJECTED'; Object.assign(b.style, { position: 'fixed', left: '400px', top: '8px', zIndex: 9 }); document.querySelector('#app').append(b); });
    const { problems: probs, n } = await win.evaluate(auditPage, 'auto');
    await win.screenshot({ path: path.join(out, `${tag}-${name}.png`) });
    report[`${tag} ${name}`] = probs;
    total += probs.length;
    console.log(`${probs.length ? '✗' : '✓'} ${tag} ${name}（检查 ${n} 个元素）${probs.length ? '：' + probs.length + ' 处' : ''}`);
    for (const p of probs.slice(0, 8)) console.log('    ', p.type, p.a, p.b ? '↔ ' + p.b : '', p.area ? `(${p.area}px²)` : p.sw ? `(${p.w}/${p.sw})` : p.rect ? JSON.stringify(p.rect) : '');
    if (modal) { await win.keyboard.press('Escape'); await win.waitForTimeout(300); await win.evaluate(() => document.querySelectorAll('.modal-back').forEach(m => m.remove())); }
  }
  await app.close();
}
fs.writeFileSync(path.join(out, 'audit.json'), JSON.stringify(report, null, 2));
console.log(`\n共 ${total} 处问题，详情见 ${path.join(out, 'audit.json')}`);
sshd.close();
process.exit(0);
