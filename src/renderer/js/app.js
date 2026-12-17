// 应用入口：布局、活动栏、菜单命令、状态栏、欢迎页、SSH 交互提示
import { h, $, $$, icon, basename, debounce, relPath } from './dom.js';
import { state, api, emit, on, server, reloadSettings, log, bgList, aiReady } from './state.js';
import { modal, toast, confirmDialog, contextMenu, dragGutter, paintFlash } from './ui.js';
import { initMonaco, openFile, openUntitled, activeTab, saveActive, runValidation, renderResult, renderTabs, layoutEditor, getEditor, revealAtom, setPending } from './editor.js';
import { initViewer, onViewerAction, getCurrent, resize as resizeViewer, setPicked } from './viewer.js';
import { initInspector, runStructOp, selectAtoms } from './inspector.js';
import { openProject, pickProject, render as renderExplorer } from './explorer.js';
import { initRemote, connect, isConnected, refreshRemote } from './remote.js';
import { initJobs, submitDir, refreshJobs, currentCalcDir, jobsSummary, render as renderJobs } from './jobs.js';
import { initTerminal, openTerminal } from './terminal.js';
import { initChat } from './chat.js';
import { openWizard } from './wizard.js';
import { openSettings } from './settings.js';
import { openOnboarding } from './onboarding.js';
import { openBuilder } from './build.js';
import './cubeview.js';
import { applyTheme, toggleTheme, theme as curTheme, cssVar } from './theme.js';
import { logoSVG } from './logo.js';
import { writeXYZ, writePOSCAR, supercell, formula } from '../../core/structure.js';

const L = { side: true, chat: true, panel: true, sideW: 330, chatW: 420, panelH: 260 };
// 为了给右侧参数面板腾出空间而“临时收起”的侧栏（不写入用户的布局偏好；关闭参数面板后恢复）
const auto = { side: false, chat: false };
let panelTab = 'jobs';

function layout() {
  const m = $('#main');
  const side = L.side && !auto.side, chat = L.chat && !auto.chat;
  // 窗口较小时侧栏不超过窗口宽度的一定比例，保证中间编辑区够用
  const sideW = L.sideCustom ? L.sideW : Math.min(L.sideW, Math.max(220, Math.round(innerWidth * 0.2)));
  const chatW = L.chatCustom ? L.chatW : Math.min(L.chatW, Math.max(300, Math.round(innerWidth * 0.26)));
  m.style.gridTemplateColumns = `46px ${side ? sideW + 'px 4px' : '0 0'} minmax(0, 1fr) ${chat ? '4px ' + chatW + 'px' : '0 0'}`;
  $('#sidebar').classList.toggle('hidden', !side); $('#gut-left').classList.toggle('hidden', !side);
  $('#chat').classList.toggle('hidden', !chat); $('#gut-right').classList.toggle('hidden', !chat);
  const panelH = L.panelCustom ? L.panelH : Math.min(L.panelH, Math.max(140, Math.round(innerHeight * 0.26)));
  $('#center').style.gridTemplateRows = L.panel ? `minmax(0, 1fr) 4px ${panelH}px` : 'minmax(0, 1fr) 0 0';
  $('#panel').classList.toggle('hidden', !L.panel); $('#gut-panel').classList.toggle('hidden', !L.panel);
  $$('#activity .act').forEach(a => {
    const k = a.dataset.k;
    a.classList.toggle('on', (k === 'files' && side) || (k === 'chat' && chat) || (k === 'jobs' && L.panel && panelTab === 'jobs') || (k === 'term' && L.panel && panelTab === 'term'));
  });
  layoutEditor(); resizeViewer();
  saveLayout();
}
const toggleSide = () => { const vis = L.side && !auto.side; auto.side = false; L.side = !vis; layout(); };
const toggleChat = () => { const vis = L.chat && !auto.chat; auto.chat = false; L.chat = !vis; layout(); if (L.chat) $('#chat-text').focus(); };
// 打开右侧参数面板后中间太窄：先临时收起 AI 助手（Ctrl+L 可随时打开），仍不够再收起资源管理器；关闭参数面板后恢复
function ensureRoom() {
  const insp = !$('#inspector').classList.contains('hidden');
  if (insp) {
    if ($('#views').clientWidth < 460 && L.chat && !auto.chat) { auto.chat = true; layout(); toast('编辑区较窄：已临时收起 AI 助手（Ctrl+L 可重新打开），关闭参数面板后恢复', 'info', 5000); }
    if ($('#views').clientWidth < 400 && L.side && !auto.side) { auto.side = true; layout(); toast('编辑区较窄：已临时收起左侧资源管理器，关闭参数面板后恢复', 'info', 5000); }
  } else if (auto.side || auto.chat) { auto.side = false; auto.chat = false; layout(); }
}
const saveLayout = debounce(() => api.settings.set({ ui: { layout: L } }), 800);

function initLayout() {
  Object.assign(L, state.settings?.ui?.layout || {});
  let s0, c0, p0;
  dragGutter($('#gut-left'), { onMove: (d) => { s0 ??= $('#sidebar').getBoundingClientRect().width; L.sideW = Math.max(200, Math.min(640, s0 + d)); L.sideCustom = true; layout(); }, onEnd: () => { s0 = null; } });
  dragGutter($('#gut-right'), { onMove: (d) => { c0 ??= $('#chat').getBoundingClientRect().width; L.chatW = Math.max(280, Math.min(800, c0 - d)); L.chatCustom = true; layout(); }, onEnd: () => { c0 = null; } });
  dragGutter($('#gut-panel'), { axis: 'y', onMove: (d) => { p0 ??= $('#panel').getBoundingClientRect().height; L.panelH = Math.max(110, Math.min(innerHeight - 260, p0 - d)); L.panelCustom = true; layout(); }, onEnd: () => { p0 = null; } });
  let side0;
  dragGutter($('#gut-side'), { axis: 'y', onMove: (d) => { side0 ??= $('#local-pane').getBoundingClientRect().height; const tot = $('#sidebar').getBoundingClientRect().height; const hgt = Math.max(100, Math.min(tot - 140, side0 + d)); $('#local-pane').style.flex = `0 0 ${hgt}px`; $('#remote-pane').style.flex = '1 1 0'; }, onEnd: () => { side0 = null; } });
  // 结构视图：宽度足够时 3D 与编辑器左右排列，窄时（例如打开了右侧参数面板）上下排列，避免挤压和遮挡
  const split = $('#struct-split');
  let stacked = null;
  new ResizeObserver(() => {
    const w = $('#views').clientWidth; if (!w) return;
    const st = w < 820;
    if (st !== stacked) { stacked = st; split.classList.toggle('stack', st); split.style.gridTemplateColumns = ''; split.style.gridTemplateRows = ''; setTimeout(() => { layoutEditor(); resizeViewer(); }, 0); }
  }).observe($('#views'));
  let st0;
  dragGutter($('#gut-struct'), { axis: 'xy', onMove: (d, dy) => {
    if (stacked) { st0 ??= $('#viewer-wrap').getBoundingClientRect().height; const tot = split.getBoundingClientRect().height; const hh = Math.max(140, Math.min(tot - 140, st0 + dy)); split.style.gridTemplateRows = `${hh}px 4px minmax(0, 1fr)`; }
    else { st0 ??= $('#viewer-wrap').getBoundingClientRect().width; const tot = split.getBoundingClientRect().width; const w = Math.max(220, Math.min(tot - 240, st0 + d)); split.style.gridTemplateColumns = `${w}px 4px minmax(0, 1fr)`; }
    layoutEditor(); resizeViewer();
  }, onEnd: () => { st0 = null; } });
  addEventListener('resize', debounce(() => { layout(); }, 100));
}

function initActivity() {
  const act = $('#activity');
  const A = (k, ic, title, fn) => { const a = h('div', { class: 'act', title, onclick: fn }, icon(ic)); a.dataset.k = k; act.append(a); return a; };
  A('files', 'files', '资源管理器（本地 + 远程）', () => toggleSide());
  A('build', 'atom', '新建结构（分子 / 晶体 / 表面）', () => openBuilder());
  A('new', 'flask', '新建计算', () => openWizard());
  A('jobs', 'list', '作业', () => { if (L.panel && panelTab === 'jobs') L.panel = false; else showPanel('jobs'); layout(); });
  A('term', 'terminal', 'SSH 终端', () => openTerminal());
  A('chat', 'chat', 'AI 助手（Ctrl+L）', () => toggleChat());
  const b = A('settings', 'settings', '设置', () => openSettings()); b.classList.add('bottom');
  $('#local-actions').append(
    h('button', { class: 'icon-btn', title: '打开项目文件夹', onclick: () => pickProject() }, icon('folder')),
    h('button', { class: 'icon-btn', title: '新建计算', onclick: () => openWizard() }, icon('plus')),
    h('button', { class: 'icon-btn', title: '刷新', onclick: () => renderExplorer() }, icon('refresh')));
  $('#remote-actions').append(
    h('button', { class: 'icon-btn', title: '上传本地选中项', onclick: () => { if (state.selectedLocal) emit('upload', { items: [{ path: state.selectedLocal, name: basename(state.selectedLocal), type: 'file' }] }); else toast('先在上方资源管理器中选中文件或文件夹', 'warn'); } }, icon('upload')),
    h('button', { class: 'icon-btn', title: '站点管理（新建、导入 WinSCP / PuTTY 站点）', onclick: () => openSettings('servers') }, icon('settings')));
}
function showPanel(k) {
  panelTab = k; L.panel = true;
  $$('#panel-tabs .ptab').forEach(t => t.classList.toggle('on', t.dataset.k === k));
  for (const [kk, id] of [['jobs', '#jobs-view'], ['term', '#term-view'], ['log', '#log-view'], ['problems', '#problems-view']]) $(id).classList.toggle('hidden', kk !== k);
  layout();
}
function initPanel() {
  const tabs = $('#panel-tabs');
  for (const [k, l] of [['jobs', '作业'], ['problems', '问题'], ['log', '日志'], ['term', '终端']]) {
    const t = h('div', { class: 'ptab', onclick: () => (k === 'term' ? openTerminal() : showPanel(k)) }, l, k === 'problems' ? h('span', { class: 'cnt', id: 'prob-cnt' }) : null);
    t.dataset.k = k; tabs.append(t);
  }
  tabs.append(h('span', { style: { flex: 1 } }), h('button', { class: 'icon-btn', title: '收起面板（Ctrl+J）', onclick: () => { L.panel = false; layout(); } }, icon('x')));
  on('panel', (k) => showPanel(k));
  on('problems', ({ list, tab }) => {
    const v = $('#problems-view'); v.innerHTML = '';
    const ne = list.filter(i => i.level === 'error').length, nw = list.filter(i => i.level === 'warning').length;
    $('#prob-cnt').textContent = list.length ? `${ne ? ne + '✕ ' : ''}${nw ? nw + '⚠' : ''}${!ne && !nw ? list.length : ''}` : '';
    if (!list.length) { v.append(h('div', { class: 'empty' }, tab ? '没有发现问题' : '打开输入文件后这里会显示校验结果')); return; }
    for (const i of list) v.append(h('div', { class: 'prob', onclick: () => { if (i.line) { const ed = getEditor(); ed.revealLineInCenter(i.line); ed.setPosition({ lineNumber: i.line, column: 1 }); ed.focus(); } } },
      h('span', { class: i.level === 'error' ? 'err' : i.level === 'warning' ? 'warn' : 'muted' }, i.level === 'error' ? '✕' : i.level === 'warning' ? '⚠' : 'ℹ'),
      h('span', {}, i.msg, i.fix ? h('span', { class: 'muted' }, '  建议：' + i.fix) : null), h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '8px', alignItems: 'center' } },
        i.line ? h('span', { class: 'dim' }, `第 ${i.line} 行`) : null,
        i.rule ? h('span', { class: 'rule-id', title: '规则编号（规则说明见 docs/RULES.md）' }, i.rule) : null,
        i.edit && tab && !tab.readOnly ? h('button', { class: 'btn sm ghost', 'data-k': i.rule === 'G-DUP-KEYWORD' ? 'fix-route' : 'fix-edit', title: '自动修改（先显示红绿对比，确认后才写入）', onclick: async (e) => { e.stopPropagation(); const { applyEdit } = await import('../../core/rules/engine.js'); setPending(tab, applyEdit(tab.model.getValue(), i.edit), { title: i.edit.label || '一键修复', by: 'user' }); } }, icon('check'), i.edit.label || '一键修复') : null,
        i.genecp && tab && !tab.readOnly ? h('button', { class: 'btn sm ghost', 'data-k': 'fix-genecp-tab', title: '为重元素选择基组和赝势（SDD / LANL2DZ / def2-ECP / Stuttgart / 镧系大核）', onclick: async (e) => {
          e.stopPropagation();
          const [{ genEcpDialog }, { applyGenEcpToGjf }] = await Promise.all([import('./basisdlg.js'), import('../../core/basis.js')]);
          const g = await genEcpDialog(i.genecp); if (!g) return;
          try { setPending(tab, applyGenEcpToGjf(tab.model.getValue(), g), { title: `改为 ${g.keyword}（重元素：${g.heavy.join('、')}）`, by: 'user' }); } catch (er) { toast(er.message, 'warn'); }
        } }, icon('atom'), '改为 GenECP…') : null,
        i.atoms && tab?.kind === 'structure' ? h('button', { class: 'btn sm ghost', title: '在 3D 视窗中选中这两个原子', onclick: (e) => { e.stopPropagation(); selectAtoms(i.atoms); } }, icon('eye'), '查看') : null,
        i.kind === 'close-contact' && tab?.kind === 'structure' ? h('button', { class: 'btn sm ghost', title: '删除序号较大的那个原子（先显示红绿对比，确认后才写入）', onclick: (e) => { e.stopPropagation(); runStructOp([{ op: 'delete', atoms: [i.atoms[1] + 1] }], `删除重复原子 ${i.atoms[1] + 1}`); } }, icon('trash'), `删除原子 ${i.atoms[1] + 1}`) : null,
        i.level !== 'info' && tab && !tab.untitled ? h('button', { class: 'btn sm ghost', title: '让 AI 按这条提示修改文件（会先显示对比）', onclick: (e) => { e.stopPropagation(); emit('inline-edit', { tab, selection: null, instruction: `修复这个问题：${i.msg}${i.fix ? `（建议：${i.fix}）` : ''}` }); } }, icon('sparkle'), 'AI 修复') : null)));
    renderStatus();
  });
}
function initToolbar() {
  const lab = (id, ic, text) => { $(id).append(icon(ic), text); };
  lab('#tb-open', 'open', '打开'); lab('#tb-build', 'atom', '新建结构'); lab('#tb-new', 'flask', '新建计算');
  lab('#tb-validate', 'validate', '校验'); lab('#tb-analyze', 'chart', '分析'); lab('#tb-submit', 'play', '提交作业');
  $('#tb-settings').append(icon('settings'));
  const themeIcon = () => { $('#tb-theme').innerHTML = ''; $('#tb-theme').append(icon(curTheme() === 'dark' ? 'sun' : 'moon')); };
  themeIcon(); on('theme', () => { themeIcon(); renderWelcome(); const t = activeTab(); if (t?.kind === 'result') renderResult(t); });
  $('#tb-theme').onclick = () => toggleTheme();
  $('#brand .brand-mark').innerHTML = logoSVG({ compact: true });
  $('#brand').onclick = (e) => appMenu(e.currentTarget);
  if (api.app.platform === 'darwin') document.documentElement.style.setProperty('--tb-pad-left', '72px');
  // 给窗口按钮（最小化/最大化/关闭）留出位置
  const reserve = () => {
    const o = navigator.windowControlsOverlay; let right = 0;
    if (o?.visible) { const r = o.getTitlebarAreaRect(); right = Math.max(0, Math.round(innerWidth - (r.x + r.width))); }
    else if (api.app.platform === 'win32') right = 138;
    document.documentElement.style.setProperty('--tb-right', right + 'px');
  };
  reserve(); navigator.windowControlsOverlay?.addEventListener?.('geometrychange', reserve); addEventListener('resize', reserve);
  $('#tb-open').onclick = () => pickProject();
  $('#tb-new').onclick = () => openWizard();
  $('#tb-build').onclick = () => openBuilder();
  $('#tb-validate').onclick = () => validateCmd();
  $('#tb-analyze').onclick = () => analyzeCmd();
  $('#tb-submit').onclick = () => submitDir(currentCalcDir()).catch(() => {});
  $('#tb-settings').onclick = () => openSettings();
  $('#tb-conn').onclick = () => (isConnected() ? refreshRemote() : (server() ? connect() : openSettings('servers')));
  $('#tb-conn').style.cursor = 'pointer';
}
async function validateCmd() { const t = activeTab(); if (!t) return toast('先打开一个输入文件', 'warn'); await runValidation(t); showPanel('problems'); const n = state.problems.length; toast(n ? `发现 ${n} 条提示` : '校验通过', n ? 'warn' : 'ok', 2000); }
function analyzeCmd() { const t = activeTab(); if (!t) return toast('先打开一个输出文件（log / OUTCAR / xtb.out …）', 'warn'); if (t.kind === 'result') return renderResult(t, true); openFile(t.path, { remote: t.remote, as: 'result' }); }

function renderStatus() {
  const sb = $('#statusbar'); sb.innerHTML = '';
  const I = (content, title, fn) => h('div', { class: 'it' + (fn ? ' click' : ''), title: title || '', onclick: fn || null }, content);
  const srv = server(); const c = jobsSummary();
  sb.append(I([h('span', { class: 'dot' + (isConnected() ? ' on' : '') }), srv ? `${srv.username}@${srv.name || srv.host}` : '未配置超算'], '连接状态', () => (srv ? (isConnected() ? null : connect()) : openSettings('servers'))));
  sb.append(I(`作业：${c.running} 运行 · ${c.queued} 排队`, '点击查看作业', () => showPanel('jobs')));
  const ne = state.problems.filter(i => i.level === 'error').length, nw = state.problems.filter(i => i.level === 'warning').length;
  sb.append(I([h('span', { class: ne ? 'err' : 'muted' }, `✕ ${ne}`), h('span', { class: nw ? 'warn' : 'muted' }, `⚠ ${nw}`)], '问题', () => showPanel('problems')));
  for (const b of bgList()) sb.append(I([h('span', { class: 'bg-spin' + (b.kind === 'run' ? '' : ' ' + b.kind) }), `${b.label}${b.progress ? ' · ' + b.progress : ''}`], '后台任务：点击查看详情', b.open || null));
  sb.append(h('span', { class: 'grow' }));
  const t = activeTab();
  if (t) { sb.append(I(t.fileKind || ''), I(t.model.getLanguageId())); if (state.cursor) sb.append(I(`行 ${state.cursor.lineNumber}，列 ${state.cursor.column}`)); }
  sb.append(I(`AI：${state.settings?.llm?.enabled === false ? '已关闭' : aiReady() ? state.settings.llm.model : '未设置密钥'}`, 'AI 模型', () => openSettings('ai')), I(`PEScape v${state.info?.version || ''}`));
  paintFlash();
}

let heroViewer = null;
function renderWelcome() {
  const w = $('#welcome');
  heroViewer?.dispose(); heroViewer = null;
  w.innerHTML = '';
  const recent = (state.settings?.recentProjects || []).slice(0, 6);
  const act = (ic, title, desc, fn, hk, cls = '') => h('div', { class: 'wl-act ' + cls, onclick: fn, tabindex: 0, onkeydown: (e) => { if (e.key === 'Enter') fn(); } }, icon(ic), h('div', {}, h('b', {}, title), h('span', {}, desc)), hk ? h('kbd', {}, hk) : '');
  const srv = server();
  const hero = h('div', { class: 'wl-hero' });
  w.append(h('div', { class: 'wl' },
    h('div', {},
      h('h1', { class: 'wl-title' }, h('span', { class: 'wl-mark', html: logoSVG() }), '化境 PEScape'),
      h('p', { class: 'lede' }, '结构、输入文件、超算作业和 AI 助手放在同一个窗口里。支持 Gaussian 16、VASP、xTB / CREST 与 Multiwfn。'),
      h('div', { class: 'wl-actions' },
        act('open', '打开项目文件夹', '结构、输入文件、作业记录和 AI 对话都存放在这里', () => pickProject(), 'Ctrl+O'),
        act('atom', '新建结构', '用 SMILES 或名称建分子，搭晶体，按 Miller 指数切表面并放吸附分子', () => openBuilder(), 'Ctrl+Shift+N'),
        act('flask', '新建计算', '四种软件的输入向导，边填边校验，一键提交', () => openWizard(), 'Ctrl+N'),
        act('chat', '让 AI 来做', '例如：“建一个咖啡因分子并生成 B3LYP 优化输入”', () => { emit('show-chat'); $('#chat-text').focus(); }, 'Ctrl+L', 'ai'),
        act('server', srv ? `连接 ${srv.name || srv.host}` : '添加超算', srv ? `${srv.username}@${srv.host}` : '填写登录信息，自动识别调度系统与软件环境', () => (srv ? connect() : openSettings('servers'))),
        act('settings', '首次设置向导', 'AI 模型、超算和示例项目，三步完成', () => openOnboarding({ force: true }))),
      recent.length ? h('div', { class: 'wl-recent' }, h('h3', {}, '最近的项目'), recent.map(p => h('a', { onclick: () => openProject(p), title: p }, p))) : '',
      h('h3', { style: { marginTop: '24px' } }, '一个完整的流程'),
      h('ol', { class: 'wl-steps' },
        h('li', {}, '新建结构，或把已有的 xyz / POSCAR / cif / gjf 放进项目文件夹，单击即可 3D 查看。'),
        h('li', {}, '用“新建计算”或对 AI 说出需求，生成输入；所有输入实时校验。'),
        h('li', {}, '提交作业：自动上传、拼接 POTCAR、提交到调度系统，在底部“作业”面板跟踪。'),
        h('li', {}, '作业结束后下载结果，F8 查看曲线、频率、电荷，或让 AI 解读。'))),
    h('div', { class: 'wl-hero-col' }, hero)));
  requestAnimationFrame(() => drawHero(hero));
}
// 欢迎页主视觉：苯的 HOMO（e1g）π 轨道示意，两种相位分别用青色与橙色
function drawHero(host) {
  if (!host.isConnected) return;
  let v; try { v = $3Dmol.createViewer(host, { backgroundColor: cssVar('--canvas'), backgroundAlpha: 0, antialias: true }); } catch { return; }
  const atoms = [];
  for (let k = 0; k < 6; k++) { const t = k * Math.PI / 3; atoms.push(['C', 1.39 * Math.cos(t), 1.39 * Math.sin(t), 0]); }
  for (let k = 0; k < 6; k++) { const t = k * Math.PI / 3; atoms.push(['H', 2.47 * Math.cos(t), 2.47 * Math.sin(t), 0]); }
  const m = v.addModel(`12\n\n` + atoms.map(a => a.join(' ')).join('\n'), 'xyz');
  m.setStyle({}, { stick: { radius: 0.14, colorscheme: 'Jmol' }, sphere: { scale: 0.3, colorscheme: 'Jmol' } });
  const pos = cssVar('--accent'), neg = cssVar('--ai');
  for (let k = 0; k < 6; k++) {
    const c = Math.cos(k * Math.PI / 3);            // e1g 轨道系数 ∝ cos(θ)
    if (Math.abs(c) < 1e-6) continue;
    const r = 0.42 + 0.5 * Math.abs(c), x = atoms[k][1], y = atoms[k][2];
    v.addSphere({ center: { x, y, z: 0.62 + r * 0.5 }, radius: r, color: c > 0 ? pos : neg, opacity: 0.8 });
    v.addSphere({ center: { x, y, z: -(0.62 + r * 0.5) }, radius: r, color: c > 0 ? neg : pos, opacity: 0.8 });
  }
  v.rotate(-58, 'x'); v.rotate(18, 'y'); v.zoomTo(); v.zoom(1.35); v.render();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) v.spin('z', 0.35);
  heroViewer = { dispose() { try { v.spin(false); v.clear(); } catch { /* */ } } };
  host.append(h('div', { class: 'cap' }, h('span', {}, '苯的 HOMO（π 轨道示意）'), h('span', {}, h('i', { style: { background: pos } }), '正相位'), h('span', {}, h('i', { style: { background: neg } }), '负相位')));
}

function initSSHPrompts() {
  api.ssh.onHostKey(async ({ reqId, host, fingerprint, changed }) => {
    const ok = await confirmDialog(changed ? '⚠ 服务器指纹已改变' : '首次连接：确认服务器指纹',
      changed ? `${host} 的主机指纹与上次记录的不一致！\n这可能是服务器重装，也可能是中间人攻击。请向超算管理员核实后再继续。` : `首次连接 ${host}。\n请核对下面的 SHA256 指纹（可向超算管理员索取），确认后会记住。`,
      { ok: changed ? '我已核实，继续' : '信任并继续', danger: changed, detail: fingerprint });
    api.ssh.answer(reqId, ok);
  });
  api.ssh.onPrompt(({ reqId, server: srv, name, instructions, prompts }) => {
    const inputs = prompts.map(p => (p.prefilled ? null : h('input', { type: p.echo ? 'text' : 'password', style: { width: '100%' }, placeholder: p.prompt })));
    let done = false;
    const fin = (v) => { if (done) return; done = true; m.close(); api.ssh.answer(reqId, v); };
    const m = modal({ title: `${srv} 需要验证`, width: 440, onClose: () => fin(null),
      body: h('div', { class: 'form', style: { gridTemplateColumns: '1fr' } }, name ? h('div', {}, name) : null, instructions ? h('div', { class: 'muted', style: { whiteSpace: 'pre-wrap' } }, instructions) : null,
        ...prompts.flatMap((p, i) => (p.prefilled ? [] : [h('label', { style: { textAlign: 'left' } }, p.prompt.trim()), inputs[i]]))),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), h('button', { class: 'btn primary', onclick: () => fin(inputs.map(x => (x ? x.value : null))) }, '确定')] });
    m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter') fin(inputs.map(x => (x ? x.value : null))); });
    setTimeout(() => inputs.find(Boolean)?.focus(), 30);
  });
}

function structureToolsMenu(btn) {
  const s = getCurrent(); if (!s) return;
  const r = btn.getBoundingClientRect();
  const ev = { preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 4 };
  const t = activeTab();
  const dir = t && !t.remote && !t.untitled ? t.path.replace(/[\\/][^\\/]*$/, '') : state.root;
  const struct = { structureText: writeXYZ(s, formula(s)), structureName: (t?.title || 'structure').replace(/\.[^.]+$/, '') + '.xyz' };
  const viaPath = t && !t.remote && !t.untitled && !t.dirty ? { structurePath: t.path } : struct;
  contextMenu(ev, [
    { label: '用这个结构新建 Gaussian 计算…', action: () => openWizard({ software: 'gaussian', ...viaPath, dir }) },
    { label: '用这个结构新建 VASP 计算…', action: () => openWizard({ software: 'vasp', ...viaPath, dir }) },
    { label: '用这个结构新建 xTB / CREST 计算…', action: () => openWizard({ software: 'xtb', ...viaPath, dir }) },
    '-',
    { label: '导出为 XYZ（新标签页）', action: () => openUntitled((t?.title || 'structure').replace(/\.[^.]+$/, '') + '.xyz', writeXYZ(s, formula(s)), { kind: 'structure', dir }) },
    s.lattice ? { label: '导出为 POSCAR（新标签页）', action: () => openUntitled('POSCAR_' + formula(s).replace(/\s/g, ''), writePOSCAR(s, { title: formula(s) }).text, { kind: 'structure', dir }) } : null,
    s.lattice ? { label: '生成 2×2×1 超胞（新标签页）', action: () => { const sc = supercell(s, 2, 2, 1); openUntitled('POSCAR_2x2x1', writePOSCAR(sc, { title: formula(sc) }).text, { kind: 'structure', dir }); } } : null,
    !s.lattice ? { label: '整理多分子体系（类似 GaussView Clean：消除重叠、形成氢键）', action: () => runStructOp([{ op: 'clean_clusters' }], '整理多分子体系') } : null,
    '-',
    { label: '让 AI 分析这个结构', action: () => emit('ask-ai', { text: t && !t.untitled ? `请分析这个结构 @${t.remote ? 'remote:' + t.path : relPath(state.root, t.path)}，并建议合适的计算方案。` : '请分析当前打开的结构，并建议合适的计算方案。' }) },
  ]);
}

// 导出不含对话、服务器信息和 POTCAR 的项目副本（发给别人、公开数据时用）
async function shareCopy() {
  const dest = await api.dialog.openFolder(); if (!dest) return;
  try { const r = await api.fs.exportCopy(state.root, dest); toast(`已导出 ${r.count} 个文件到 ${r.path}（不含 AI 对话、服务器信息、作业记录和 POTCAR）`, 'ok', 8000); api.app.reveal(r.path); }
  catch (e) { toast('导出失败：' + e.message, 'error', 8000); }
}
// 应用内菜单（Windows / Linux 隐藏了系统菜单栏）
function appMenu(anchor) {
  const r = anchor.getBoundingClientRect();
  const ev = { preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 4 };
  const run = (c) => () => onMenu(c);
  contextMenu(ev, [
    { head: '文件' },
    { label: '打开项目文件夹…', hint: 'Ctrl+O', action: run('open-project') },
    state.root ? { label: '导出可分享的副本…', action: shareCopy } : null,
    { label: '新建结构…', hint: 'Ctrl+Shift+N', action: run('new-structure') },
    { label: '新建计算…', hint: 'Ctrl+N', action: run('new-calc') },
    { label: '保存', hint: 'Ctrl+S', action: run('save') },
    '-', { head: '计算' },
    { label: '校验当前文件', hint: 'F7', action: run('validate') },
    { label: '分析当前结果', hint: 'F8', action: run('analyze') },
    { label: '刷新作业状态', hint: 'F5', action: run('refresh-jobs') },
    { label: '连接超算', action: run('connect') },
    { label: '打开终端', hint: 'Ctrl+`', action: run('terminal') },
    '-', { head: '视图' },
    { label: 'AI 助手', hint: 'Ctrl+L', action: run('toggle-chat') },
    { label: '底部面板', hint: 'Ctrl+J', action: run('toggle-panel') },
    { label: curTheme() === 'dark' ? '切换到浅色主题' : '切换到深色主题', action: () => toggleTheme() },
    { label: '放大', hint: 'Ctrl+=', action: () => api.app.zoom(0.5) }, { label: '缩小', hint: 'Ctrl+-', action: () => api.app.zoom(-0.5) }, { label: '实际大小', hint: 'Ctrl+0', action: () => api.app.zoom(0) },
    '-',
    { label: '设置…', hint: 'Ctrl+,', action: run('settings') },
    { label: '首次设置向导…', action: run('onboarding') },
    { label: '使用说明', action: run('help') },
    { label: '关于 化境 PEScape', action: run('about') },
    { label: '开发者工具', hint: 'F12', action: () => api.app.devtools() },
    { label: '退出', action: () => api.app.quit() },
  ]);
}
function initShortcuts() {
  addEventListener('keydown', (e) => {
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    const inEditor = !!e.target.closest?.('.monaco-editor');
    const act = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
    if (k === 'F5') return act(() => refreshJobs());
    if (k === 'F7') return act(() => validateCmd());
    if (k === 'F8') return act(() => analyzeCmd());
    if (k === 'F12' || (mod && e.shiftKey && k.toLowerCase() === 'i')) return act(() => api.app.devtools());
    if (!mod) return;
    const lk = k.toLowerCase();
    if (lk === 'o' && !e.shiftKey) return act(() => onMenu('open-project'));
    if (lk === 'n' && e.shiftKey) return act(() => onMenu('new-structure'));
    if (lk === 'n') return act(() => onMenu('new-calc'));
    if (lk === 's' && !inEditor) return act(() => onMenu('save'));
    if (k === ',') return act(() => onMenu('settings'));
    if (lk === 'l') return act(() => onMenu('toggle-chat'));
    if (lk === 'j') return act(() => onMenu('toggle-panel'));
    if (k === '`') return act(() => onMenu('terminal'));
    if (k === '=' || k === '+') return act(() => api.app.zoom(0.5));
    if (k === '-') return act(() => api.app.zoom(-0.5));
    if (k === '0' && !inEditor) return act(() => api.app.zoom(0));
  }, true);
}

function onMenu(cmd) {
  const map = {
    'open-project': () => pickProject(), 'new-calc': () => openWizard(), 'new-structure': () => openBuilder(), save: () => saveActive(), settings: () => openSettings(),
    'toggle-chat': () => toggleChat(), 'toggle-panel': () => { L.panel = !L.panel; layout(); },
    'new-gaussian': () => openWizard({ software: 'gaussian' }), 'new-vasp': () => openWizard({ software: 'vasp' }), 'new-xtb': () => openWizard({ software: 'xtb' }), 'new-multiwfn': () => openWizard({ software: 'multiwfn' }),
    validate: () => validateCmd(), analyze: () => analyzeCmd(), connect: () => connect(), 'refresh-jobs': () => refreshJobs(), terminal: () => openTerminal(),
    help: () => showHelp(), about: () => openSettings('about'), onboarding: () => openOnboarding({ force: true }),
  };
  map[cmd]?.();
}
function showHelp() {
  modal({ title: '使用说明', width: 780, body: h('div', { style: { lineHeight: 1.8 } },
    h('h4', {}, '界面'), h('p', {}, '左侧：本地项目（上）与超算文件（下），可互相拖拽上传/下载；中间：3D 结构 + 编辑器 / 结果分析，右边一栏是“参数 / 结构”面板；底部：作业、问题、日志、终端；最右：AI 助手。窗口较窄时，打开参数面板会临时收起左侧栏，关闭后恢复。'),
    h('h4', {}, '修改输入文件（像 Cursor 一样先看红绿对比）'), h('p', {}, '打开 gjf / INCAR / KPOINTS / job.sh，点编辑区上方的“参数”：用表单改泛函、基组、溶剂、电荷多重度、ENCUT、核数、时长等，或在顶部用一句话描述需求自动填写（“按描述填写”离线识别，“AI 分析”调用大模型）。每次改动都在左侧以红色（删除）/ 绿色（新增）显示，点“接受并保存”才写入，点“放弃”恢复原样。AI 的修改（Ctrl+K、对话里的修改）也一样。'),
    h('h4', {}, '修改结构'), h('p', {}, '结构文件（xyz / gjf / POSCAR）点“结构编辑”：在 3D 视窗或原子表中选原子（Ctrl 多选，选中的原子显示品红色光晕和 1–4 的点选顺序），可删除、替换元素、加原子、平移、旋转、镜像、冻结、加真空、扩胞、改电荷多重度；双击表格单元格可直接改坐标。也可以在面板底部用一句话让 AI 修改。'),
    h('h4', {}, '键长 / 键角 / 二面角（类似 GaussView）'), h('p', {}, '依次点选 2 / 3 / 4 个原子，面板顶部出现对应卡片：输入数值或拖动滑块，编辑区实时红绿对比。两端分别选“固定 / 只移动（转动）原子 / 移动（转动）基团”，两端都动时各动一半。Gaussian 输入可“优化时冻结此坐标”或“扫描此坐标”（写入 ModRedundant 段，路由自动加 Opt=ModRedundant）。'),
    h('h4', {}, 'AI 对话'), h('p', {}, '把左侧文件、上方标签页或远程文件拖进对话框即可引用（也可输入 @）。右上角 ＋ 新建对话，之前的对话保留在时钟按钮的历史列表里，可以切换、重命名、删除。'),
    h('h4', {}, '红色波浪线'), h('p', {}, '表示校验发现了问题，原因写在该行末尾（例如“与原子 8 只相距 0.16 Å（几乎重合）”），3D 视窗里会用红色标出相关原子，底部“问题”面板可以一键查看、删除重复原子或让 AI 修复。'),
    h('h4', {}, '提交作业是怎么进行的'), h('p', {}, '点“提交”后会先显示确认窗口，逐步列出：① 连接超算；② 在 登录后进入的目录/项目名/计算名 建文件夹（可在确认窗口修改），只上传勾选的输入文件（不上传 POTCAR 和本地记录）；③ VASP 在超算上拼接 POTCAR；④ cd 到该目录执行 sbatch job.sh / bsub < job.sh / qsub job.sh；⑤ 记录作业号并定时查询。确认窗口里能改远程目录、改作业脚本，并做提交前检查（中文字符、调度指令是否与集群一致、危险命令、核数/内存是否匹配）。也可以选“只上传，到终端手动提交”，或在左下角远程面板里右键脚本“提交到队列”。'),
    h('h4', {}, '运行中巡检'), h('p', {}, '作业运行时按设置的间隔（设置 → 作业巡检，默认 10 分钟）读取输出，在作业面板显示“到哪一步 + 提醒”，点开看详情和 AI 解读。眼睛按钮可暂停/恢复单个作业的巡检。巡检只读、只报告，不会自动取消或重新提交作业。'),
    h('h4', {}, '超算站点'), h('p', {}, '设置 → 超算服务器 是类似 WinSCP 的站点管理：可新建站点，也可从 WinSCP / PuTTY / OpenSSH 配置导入（不导入密码）。支持密码、密钥、ssh-agent、Pageant、动态口令与跳板机。需要 VPN 的集群请先连 VPN。'),
    h('h4', {}, '快捷键'), h('pre', { class: 'summary' }, 'Ctrl+O 打开项目    Ctrl+Shift+N 新建结构    Ctrl+N 新建计算    Ctrl+S 保存\nF7 校验当前文件      F8 分析当前结果      F5 刷新作业\nCtrl+K 让 AI 修改当前文件（可先选中几行），结果以红绿对比显示\nCtrl+L 显示/隐藏 AI  Ctrl+J 显示/隐藏面板  Ctrl+` 终端\n结构视窗：单击原子选择/测量（2 个测距、3 个测角、4 个二面角），再次单击取消'),
    h('h4', {}, 'VASP 与 POTCAR'), h('p', {}, '本软件不处理 POTCAR 内容。提交时在超算上按“设置 → 集群配置 → POTCAR 库路径”拼接，并只读取 ENMAX 检查 ENCUT。'),
    h('h4', {}, 'Multiwfn（默认在本机运行）'), h('p', {}, '在“设置 → 本机程序”里选择 Multiwfn.exe。推荐在 Gaussian 计算目录上右键 → 新建计算 → Multiwfn；运行时如果本机没有 .fchk，会提示从超算下载（.chk 先在超算上 formchk）。右键 .fchk 等文件可用本机 Multiwfn 交互打开。标记“需核对”的配方请先交互运行一次确认菜单编号。'),
    h('h4', {}, 'xTB / CREST'), h('p', {}, '设置 → 超算服务器 → “xTB / CREST 检测 / 一键安装…”：检测超算上能否运行；没有时由本机下载官方安装包上传到“登录后进入的目录”并解压，自动更新集群配置。')) });
}

// 启动进度显示在启动页上（没有启动页时主进程直接忽略）
const boot = (text, pct) => { api.app.boot(text, pct).catch(() => {}); };
async function main() {
  boot('正在读取设置…', 42);
  state.info = await api.app.info();
  await reloadSettings();
  applyTheme(state.settings?.ui?.theme || 'dark', { save: false });
  initLayout(); initActivity(); initPanel(); initToolbar(); initSSHPrompts();
  boot('正在加载编辑器…', 55);
  try { await initMonaco(); } catch (e) { toast('编辑器加载失败：' + e.message, 'error', 10000); }
  boot('正在准备 3D 视图、终端与 AI 助手…', 72);
  initViewer();
  initInspector();
  on('validate-cmd', () => validateCmd());
  onViewerAction((k, arg) => { if (k === 'tools') structureToolsMenu(arg); if (k === 'pick') revealAtom(arg); });
  initRemote(); initJobs(); initTerminal(); initChat();
  api.app.onMenu(onMenu);
  api.fs.onChanged(() => emit('fs-changed'));
  on('open-settings', (sec) => openSettings(sec));
  on('new-calc', (o) => openWizard(o || {}));
  on('new-structure', (o) => openBuilder(o || {}));
  on('need-project', () => pickProject());
  on('open-project-path', (d) => openProject(d));
  on('show-chat', () => { if (!L.chat || auto.chat) { L.chat = true; auto.chat = false; layout(); } });
  on('show-explorer', () => { if (!L.side || auto.side) { L.side = true; auto.side = false; layout(); } });
  on('inspector-state', () => setTimeout(ensureRoom, 0));
  on('cursor', (p) => { state.cursor = p; renderStatusSoon(); });
  for (const ev of ['active-tab', 'conn', 'jobs-changed', 'settings', 'project', 'bg-changed']) on(ev, () => renderStatusSoon());
  on('settings', () => { if (!activeTab()) renderWelcome(); });
  on('project', () => { if (!activeTab()) renderWelcome(); });
  initShortcuts();
  // 把系统里的文件拖到窗口上没被处理的地方时，阻止 Electron 默认“打开这个文件”导致页面跳转
  addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files') && !e.defaultPrevented) e.preventDefault(); });
  addEventListener('drop', (e) => { if (!e.defaultPrevented) e.preventDefault(); });
  addEventListener('beforeunload', (e) => { if (state.tabs.some(t => t.dirty && !t.untitled)) { e.preventDefault(); e.returnValue = ''; } });
  showPanel('jobs'); layout(); renderWelcome(); renderStatus(); renderExplorer();
  const last = state.settings?.recentProjects?.[0];
  if (last && (await api.fs.exists(last).catch(() => false))) { boot('正在打开上次的项目…', 86); await openProject(last); }
  log(`化境 PEScape v${state.info.version} 已启动（${state.info.platform}）`);
  boot('就绪', 100);
  api.app.ready().catch(() => {});
  if (!state.settings.onboarded) openOnboarding();
  window.__qf = { state, openFile, setPending, activeTab, openWizard, openSettings, submitDir, emit, openProject, connect, refreshJobs, openTerminal, openBuilder, openOnboarding,
    openInstaller: (...a) => import('./clustertools.js').then(m => m.openInstaller(...a)) };
}
const renderStatusSoon = debounce(renderStatus, 60);
main().catch((e) => { console.error(e); api.app.ready().catch(() => {}); document.body.append(h('pre', { style: { color: '#f88', padding: '20px' } }, '启动失败：' + e.stack)); });
void renderTabs; void renderJobs; void openUntitled;
