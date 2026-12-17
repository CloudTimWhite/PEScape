// 化境 PEScape 主进程
import { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, safeStorage, session, Menu } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from './store.js';
import { SSHManager } from './ssh.js';
import * as lfs from './localfs.js';
import { llmBlocked, llmKeyName } from '../core/net.js';
import { chat, PROVIDERS, listModels, testConnection, abort as abortLLM } from './llm.js';
import { importSites } from './sites.js';
import { checkMultiwfn, runMultiwfn, stopRun, openMultiwfn, runFormchk, checkXtb, runXtb } from './local.js';
import * as tools from './tools.js';
import { createSplash } from './splash.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');
const IS_TEST = !!process.env.QF_TEST_USERDATA;
if (IS_TEST) app.setPath('userData', process.env.QF_TEST_USERDATA);
else migrateUserData();

// 软件改名前（QuantaForge）的设置、站点、加密密钥在 %APPDATA%\QuantaForge：新目录还没有设置时整体复制过来。
// 必须在 Chromium 创建新目录里的文件之前执行；整个目录一起复制，加密密钥（Local State）才能继续解密。
function migrateUserData() {
  try {
    const dst = app.getPath('userData'), src = path.join(app.getPath('appData'), 'QuantaForge');
    if (path.resolve(src) === path.resolve(dst) || !fs.existsSync(path.join(src, 'settings.json')) || fs.existsSync(path.join(dst, 'settings.json'))) return;
    fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false, filter: (p) => !/[\\/](Cache|Code Cache|GPUCache|DawnCache|Crashpad)([\\/]|$)/.test(p) });
  } catch { /* 迁移失败不影响启动：等同于全新安装 */ }
}

// 没有可用 GPU（远程桌面、虚拟机、老显卡）时允许 WebGL 回退到软件渲染，保证 3D 结构视窗可用
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
protocol.registerSchemesAsPrivileged([{ scheme: 'qf', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

let win = null;
let splash = null;       // 启动页（界面就绪后关闭）
let splashClosing = false;
let readyTimer = null;
let store = null;
let ssh = null;
const pending = new Map(); // 渲染进程应答（动态口令、主机指纹）
let reqSeq = 0;

// 化学式 → COD 使用的 Hill 写法（元素间空格，C、H 在前，其余按字母序），如 Co3O4 → "Co3 O4"
function codFormula(f) {
  const t = String(f || '').replace(/\s+/g, ''); if (!/^([A-Z][a-z]?\d*(\.\d+)?)+$/.test(t)) return null;
  const cnt = {}; for (const m of t.matchAll(/([A-Z][a-z]?)(\d*(?:\.\d+)?)/g)) cnt[m[1]] = (cnt[m[1]] || 0) + (m[2] ? +m[2] : 1);
  const els = Object.keys(cnt).sort((a, b) => { const r = (e) => (cnt.C && e === 'C' ? 0 : cnt.C && e === 'H' ? 1 : 2); return r(a) - r(b) || a.localeCompare(b); });
  return els.map(e => e + (cnt[e] === 1 ? '' : cnt[e])).join(' ');
}
function askRenderer(channel, payload) {
  return new Promise((resolve) => {
    const id = ++reqSeq;
    pending.set(id, resolve);
    win?.webContents.send(channel, { reqId: id, ...payload });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve(null); } }, 300000);
  });
}

function createWindow() {
  const theme = store?.get().ui?.theme === 'light' ? 'light' : 'dark';
  const bar = theme === 'light' ? { color: '#e8edf2', symbolColor: '#536173' } : { color: '#0e131a', symbolColor: '#8996a8' };
  win = new BrowserWindow({
    width: 1600, height: 1000, minWidth: 1100, minHeight: 700, backgroundColor: theme === 'light' ? '#ffffff' : '#161d27', title: '化境 PEScape',
    icon: path.join(APP_ROOT, 'src', 'assets', 'icon.png'),
    // Windows / Linux：隐藏系统标题栏，窗口按钮叠加在应用自己的工具栏上
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : { titleBarStyle: 'hidden', titleBarOverlay: { ...bar, height: 42 } }),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  // 有启动页时等界面初始化完成（app:ready）再显示；15 秒仍未就绪（例如界面脚本出错）也显示，避免卡在启动页
  win.once('ready-to-show', () => { if (!splash) { if (!splashClosing) win.show(); return; } splash.status('正在加载界面…', 35); readyTimer = setTimeout(showMain, 15000); });
  win.webContents.on('did-fail-load', (_e, _code, _desc, _url, isMainFrame) => { if (isMainFrame) showMain(); });
  win.webContents.on('render-process-gone', () => showMain());
  win.loadURL('qf://app/src/renderer/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('qf://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  // 有未保存的修改时，关闭窗口前确认
  win.webContents.on('will-prevent-unload', (e) => {
    if (IS_TEST) { e.preventDefault(); return; }
    const c = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['放弃修改并退出', '取消'], defaultId: 1, cancelId: 1, title: '化境 PEScape', message: '有未保存的修改', detail: '确定放弃未保存的修改并退出吗？' });
    if (c === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
}

function showMain() {
  clearTimeout(readyTimer);
  const s = splash; splash = null;
  if (s) splashClosing = true;
  const reveal = () => { splashClosing = false; if (win && !win.isDestroyed() && !win.isVisible()) { win.show(); win.focus(); } };
  if (s) s.close(reveal); else reveal();
}

function buildMenu() {
  const send = (cmd) => () => win?.webContents.send('menu', cmd);
  const tpl = [
    { label: '文件', submenu: [
      { label: '打开项目文件夹…', accelerator: 'CmdOrCtrl+O', click: send('open-project') },
      { label: '新建结构…', accelerator: 'CmdOrCtrl+Shift+N', click: send('new-structure') },
      { label: '新建计算…', accelerator: 'CmdOrCtrl+N', click: send('new-calc') },
      { label: '保存', accelerator: 'CmdOrCtrl+S', click: send('save') },
      { type: 'separator' }, { label: '设置…', accelerator: 'CmdOrCtrl+,', click: send('settings') },
      { type: 'separator' }, { role: 'quit', label: '退出' }] },
    { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
    { label: '视图', submenu: [{ label: 'AI 助手', accelerator: 'CmdOrCtrl+L', click: send('toggle-chat') },
      { label: '底部面板', accelerator: 'CmdOrCtrl+J', click: send('toggle-panel') }, { type: 'separator' },
      { role: 'reload', label: '重新加载' }, { role: 'toggleDevTools', label: '开发者工具' },
      { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'resetZoom', label: '实际大小' }] },
    { label: '计算', submenu: [{ label: '新建 Gaussian 计算…', click: send('new-gaussian') }, { label: '新建 VASP 计算…', click: send('new-vasp') },
      { label: '新建 xTB / CREST 计算…', click: send('new-xtb') }, { label: '新建 Multiwfn 分析…', click: send('new-multiwfn') },
      { type: 'separator' }, { label: '校验当前文件', accelerator: 'F7', click: send('validate') }, { label: '分析当前结果', accelerator: 'F8', click: send('analyze') }] },
    { label: '超算', submenu: [{ label: '连接服务器', click: send('connect') }, { label: '刷新作业状态', accelerator: 'F5', click: send('refresh-jobs') },
      { label: '打开终端', accelerator: 'CmdOrCtrl+`', click: send('terminal') }] },
    { label: '帮助', submenu: [{ label: '使用说明', click: send('help') }, { label: '首次设置向导…', click: send('onboarding') }, { label: '关于 化境 PEScape', click: send('about') }] },
  ];
  // Windows / Linux 使用应用内菜单（标题栏左上角），快捷键由界面处理；macOS 保留系统菜单
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate(tpl) : null);
}

function registerIpc() {
  // 只接受本软件界面（qf://app）发来的请求
  const trusted = (e) => e.sender === win?.webContents && e.senderFrame === e.sender.mainFrame && String(e.senderFrame?.url || '').startsWith('qf://app/');
  const listen = (ch, fn) => ipcMain.on(ch, (e, ...args) => { if (trusted(e)) fn(...args); });
  const h = (ch, fn) => ipcMain.handle(ch, async (e, ...args) => {
    if (!trusted(e)) return { ok: false, error: '请求来源不受信任' };
    try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: err?.message || String(err) }; }
  });
  // 应用
  h('app:info', () => ({ version: app.getVersion(), platform: process.platform, userData: app.getPath('userData'), home: app.getPath('home'), encryption: store.canEncrypt(), providers: PROVIDERS }));
  h('app:openExternal', (url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
  h('app:reveal', (p) => shell.showItemInFolder(p));
  h('app:openPath', (p) => { if (lfs.EXECUTABLE.test(p)) throw new Error('为安全起见，不从软件里直接运行程序或脚本；需要时请在文件管理器里打开'); return shell.openPath(p); });
  h('app:titlebar', (o) => { try { if (process.platform !== 'darwin') win?.setTitleBarOverlay({ color: o.color, symbolColor: o.symbolColor, height: 42 }); } catch { /* 部分平台不支持 */ } return true; });
  h('app:zoom', (d) => { const wc = win.webContents; wc.setZoomLevel(d === 0 ? 0 : Math.max(-3, Math.min(4, wc.getZoomLevel() + d))); return wc.getZoomLevel(); });
  h('app:devtools', () => { win.webContents.toggleDevTools(); return true; });
  h('app:quit', () => { app.quit(); return true; });
  // 启动进度（显示在启动页上）与界面就绪
  h('app:boot', (text, pct) => { splash?.status(text, pct); return true; });
  h('app:ready', () => { showMain(); return true; });
  // 对话框
  h('dialog:openFolder', async (defaultPath = null) => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], ...(defaultPath && fs.existsSync(defaultPath) ? { defaultPath } : {}) }); return r.canceled ? null : r.filePaths[0]; });
  h('dialog:openFile', async (filters) => { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters }); return r.canceled ? [] : r.filePaths; });
  h('dialog:openKey', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'showHiddenFiles'], defaultPath: path.join(app.getPath('home'), '.ssh') }); return r.canceled ? null : r.filePaths[0]; });
  h('sites:import', (kind, file) => importSites(kind, file));
  h('dialog:saveFile', async (defaultPath) => { const r = await dialog.showSaveDialog(win, { defaultPath }); return r.canceled ? null : r.filePath; });
  // 本地文件
  h('fs:inside', (root, p) => lfs.inside(root, p));
  h('fs:exportCopy', (root, dest) => lfs.exportCopy(root, dest));
  h('fs:list', (d) => lfs.list(d));
  h('fs:read', (p, o) => lfs.readText(p, o));
  h('fs:write', (p, t) => lfs.writeText(p, t));
  h('fs:mkdir', (p) => lfs.mkdir(p));
  h('fs:rename', (a, b) => lfs.rename(a, b));
  h('fs:trash', async (p) => { await shell.trashItem(p); return true; });
  h('fs:exists', (p) => lfs.exists(p));
  h('fs:stat', (p) => lfs.stat(p));
  h('fs:copy', (s, d) => lfs.copy(s, d));
  h('fs:siblings', (p, names) => lfs.siblings(p, names));
  h('fs:join', (...p) => path.join(...p));
  h('fs:dirname', (p) => path.dirname(p));
  let watcher = null;
  h('fs:watch', (root) => {
    try { watcher?.close(); } catch { /* */ }
    let t = null;
    try {
      watcher = fs.watch(root, { recursive: true }, (_ev, file) => {
        if (file && /(^|[\\/])\.qforge[\\/]/.test(file)) return;
        clearTimeout(t); t = setTimeout(() => win?.webContents.send('fs:changed', { root }), 400);
      });
    } catch { watcher = null; }
    return !!watcher;
  });
  // 设置与密钥
  h('settings:get', () => ({ ...store.get(), secrets: Object.fromEntries(store.secretNames().map(k => [k, true])) }));
  h('settings:set', (patch) => store.set(patch));
  h('settings:replace', (k, v) => store.replace(k, v));
  h('settings:setSecret', (k, v) => store.setSecret(k, v));
  h('settings:hasSecret', (k) => store.hasSecret(k));
  // SSH
  h('ssh:connect', async (id, once) => { const c = await ssh.connect(id, once || {}); return { home: c.home }; });
  h('ssh:needsPassword', (id) => ssh.needsPassword(id));
  h('ssh:disconnect', (id) => ssh.disconnect(id));
  h('ssh:status', (id) => ssh.status(id));
  h('ssh:list', (id, p) => ssh.list(id, p));
  h('ssh:read', (id, p, o) => ssh.readText(id, p, o));
  h('ssh:write', (id, p, t) => ssh.writeText(id, p, t));
  h('ssh:mkdir', (id, p) => ssh.mkdirp(id, p));
  h('ssh:rename', (id, a, b) => ssh.rename(id, a, b));
  h('ssh:remove', (id, p) => ssh.remove(id, p));
  h('ssh:stat', (id, p) => ssh.stat(id, p));
  h('ssh:realpath', (id, p) => ssh.realpath(id, p));
  h('ssh:exec', (id, cmd, o) => ssh.exec(id, cmd, o));
  // 本机程序（Multiwfn）：只运行设置里选择的 Multiwfn
  const mwfnExe = () => store.get().local?.multiwfn?.exe || '';
  h('local:checkMultiwfn', (exe) => checkMultiwfn(exe || mwfnExe()));
  h('local:runMultiwfn', (o) => runMultiwfn({ ...o, exe: mwfnExe(), threads: o?.threads ?? store.get().local?.multiwfn?.threads }, (p) => win?.webContents.send('local:progress', p)));
  h('local:stop', (reqId) => stopRun(reqId));
  h('local:openMultiwfn', (file) => openMultiwfn({ exe: mwfnExe(), file }));
  h('local:formchk', (o) => runFormchk({ exe: store.get().local?.formchk || '', chk: o?.chk, fchk: o?.fchk || null }));
  h('local:checkXtb', (exe) => checkXtb(exe || store.get().local?.xtb || ''));
  h('local:xtb', (o) => runXtb({ exe: store.get().local?.xtb || '', files: o?.files || {}, args: o?.args || [], threads: o?.threads || 0 }));
  // xTB / CREST 安装包（本机下载后上传到超算）
  const toolCache = () => path.join(app.getPath('userData'), 'tools-cache');
  h('tools:latest', (tool, variant) => tools.latest(net.fetch.bind(net), tool, variant));
  h('tools:download', (info) => tools.download(net.fetch.bind(net), toolCache(), info, (p) => win?.webContents.send('transfer:progress', { tag: 'tools', dir: 'down', ...p })));
  h('tools:localPackage', (file) => tools.localPackage(file));
  h('ssh:upload', (id, l, r, tag) => ssh.upload(id, l, r, (p) => win?.webContents.send('transfer:progress', { tag, dir: 'up', ...p })));
  h('ssh:uploadMany', (id, items, r, tag) => ssh.uploadMany(id, items, r, (p) => win?.webContents.send('transfer:progress', { tag, dir: 'up', ...p })));
  h('ssh:download', (id, r, l, tag, opts) => ssh.download(id, r, l, (p) => win?.webContents.send('transfer:progress', { tag, dir: 'down', ...p }), opts ? { skip: opts.skip ? new RegExp(opts.skip, 'i') : null, maxFileMB: opts.maxFileMB } : undefined));
  h('ssh:shellOpen', (id, c, r) => ssh.openShell(id, c, r));
  listen('ssh:shellWrite', (sid, d) => ssh.writeShell(sid, d));
  listen('ssh:shellResize', (sid, c, r) => ssh.resizeShell(sid, c, r));
  h('ssh:shellClose', (sid) => ssh.closeShell(sid));
  listen('renderer:answer', ({ reqId, value }) => { const r = pending.get(reqId); if (r) { pending.delete(reqId); r(value); } });
  // 大模型
  h('llm:chat', async ({ messages, tools, strong = false, model = null, reqId = null }) => {
    const s = store.get().llm;
    const blocked = llmBlocked(s, (k) => store.hasSecret(k));
    if (blocked) throw new Error(blocked);
    const apiKey = store.getSecret(llmKeyName(s.baseUrl));
    const m = model || (strong ? s.strongModel || s.model : s.model);
    return chat(net.fetch.bind(net), { baseUrl: s.baseUrl, apiKey, model: m, messages, tools, temperature: s.temperature, maxTokens: s.maxTokens, reqId });
  });
  h('llm:abort', (reqId) => abortLLM(reqId));
  // 测试与模型列表可以用“尚未保存”的参数（设置页、首次向导里先测再存）；未提供密钥时用这个服务商自己已保存的
  h('llm:models', ({ baseUrl, apiKey = null }) => listModels(net.fetch.bind(net), { baseUrl, apiKey: apiKey || store.getSecret(llmKeyName(baseUrl)) }));
  h('llm:test', ({ baseUrl, model, apiKey = null }) => testConnection(net.fetch.bind(net), { baseUrl, model, apiKey: apiKey || store.getSecret(llmKeyName(baseUrl)) }));
  // PubChem：按名称获取 3D 结构（SDF）；没有 3D 记录时返回 SMILES 由界面生成构象
  h('chem:pubchem', async (name) => {
    const base = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/' + encodeURIComponent(String(name).trim());
    const get = async (url) => {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
      try { const r = await net.fetch(url, { signal: ctrl.signal }); return { ok: r.ok, status: r.status, text: await r.text() }; }
      catch (e) { throw new Error('无法访问 PubChem（' + (ctrl.signal.aborted ? '超时' : e.message) + '）。可以改用 SMILES'); }
      finally { clearTimeout(t); }
    };
    const r3 = await get(base + '/SDF?record_type=3d');
    if (r3.ok && /M\s+END/.test(r3.text)) return { sdf: r3.text.split('$$$$')[0] };
    const rp = await get(base + '/property/IsomericSMILES,SMILES,MolecularFormula/JSON');
    if (rp.ok) { try { const p = JSON.parse(rp.text).PropertyTable.Properties[0]; const smi = p.IsomericSMILES || p.SMILES || p.ConnectivitySMILES; if (smi) return { smiles: smi, formula: p.MolecularFormula }; } catch { /* */ } }
    if (rp.status === 404 || r3.status === 404) throw new Error(`PubChem 找不到 “${name}”，请用英文名或 SMILES`);
    throw new Error(`PubChem 返回错误 ${rp.status || r3.status}`);
  });
  // COD（Crystallography Open Database，开放晶体数据库，CC0）：按化学式查找晶体结构，或按编号下载 CIF
  h('chem:cod', async ({ formula = null, id = null } = {}) => {
    const get = async (url, ms = 25000) => {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
      try { const r = await net.fetch(url, { signal: ctrl.signal }); return { ok: r.ok, status: r.status, text: await r.text() }; }
      catch (e) { throw new Error('无法访问 COD 晶体数据库（' + (ctrl.signal.aborted ? '超时' : e.message) + '）。可以手动下载 CIF 后导入'); }
      finally { clearTimeout(t); }
    };
    if (id) {
      if (!/^\d{7}$/.test(String(id))) throw new Error('COD 编号应为 7 位数字');
      const r = await get(`https://www.crystallography.net/cod/${id}.cif`);
      if (!r.ok || !/_cell_length_a/.test(r.text)) throw new Error(`COD ${id} 下载失败（${r.status}）`);
      const title = (r.text.match(/_chemical_name_mineral\s+'?([^'\n]+)/) || r.text.match(/_chemical_formula_sum\s+'([^']+)'/) || [])[1];
      return { id, cif: r.text, title: title ? `${String(title).trim()} (COD ${id})` : `COD ${id}` };
    }
    const hill = codFormula(formula);
    if (!hill) throw new Error('化学式格式不对，例如 Co3O4、LiCoO2、BiVO4');
    const r = await get('https://www.crystallography.net/cod/result?format=json&formula=' + encodeURIComponent(hill));
    if (!r.ok) throw new Error(`COD 查询失败（${r.status}）`);
    let list = []; try { list = JSON.parse(r.text); } catch { throw new Error('COD 返回的数据无法解析'); }
    const rows = (Array.isArray(list) ? list : []).map(e => ({ id: String(e.file), sg: e.sg || '', a: +e.a, b: +e.b, c: +e.c, alpha: +e.alpha, beta: +e.beta, gamma: +e.gamma, vol: +e.vol, year: e.year || '', title: String(e.title || '').slice(0, 160), mineral: e.mineral || '', formula: e.formula || hill, temp: e.celltemp || null }))
      .filter(e => /^\d{7}$/.test(e.id)).sort((x, y) => (+(y.year || 0)) - (+(x.year || 0))).slice(0, 60);
    return { formula: hill, rows };
  });
  // Basis Set Exchange：按元素下载基组 / 赝势（gaussian94 格式），缓存在用户数据目录，离线时用缓存
  h('chem:bse', async ({ basis, elements = [] } = {}) => {
    const name = String(basis || '').toLowerCase().trim();
    const zs = [...new Set(elements.map(Number))].filter(z => z > 0 && z < 120).sort((a, b) => a - b);
    if (!/^[a-z0-9 ()+*,.-]{2,60}$/.test(name) || !zs.length) throw new Error('基组名或元素无效');
    const dir = path.join(app.getPath('userData'), 'bse-cache'); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name.replace(/[^a-z0-9]+/g, '_')}__${zs.join('-')}.g94`);
    if (fs.existsSync(file)) return { text: fs.readFileSync(file, 'utf8'), cached: true };
    const base = (process.env.QF_BSE_URL || store.get().bseUrl || 'https://www.basissetexchange.org').replace(/\/+$/, '');
    const url = `${base}/api/basis/${encodeURIComponent(name)}/format/gaussian94/?elements=${zs.join(',')}`;
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 25000);
    let r;
    try { r = await net.fetch(url, { signal: ctrl.signal }); }
    catch (e) { throw new Error('无法访问 Basis Set Exchange（' + (ctrl.signal.aborted ? '超时' : e.message) + '）。可以改用 Gaussian 内置的 SDD / LANL2DZ，或在网页上下载后粘贴到附加段'); }
    finally { clearTimeout(t); }
    const text = await r.text();
    if (!r.ok || !/\*{4}/.test(text)) throw new Error(`Basis Set Exchange 没有返回 ${basis} 的数据（${r.status}）：${text.slice(0, 120)}`);
    fs.writeFileSync(file, text);
    return { text, cached: false };
  });
  // 作业记录（存在项目目录 .qforge/jobs.json）
  h('jobs:load', (root) => { try { return JSON.parse(fs.readFileSync(path.join(root, '.qforge', 'jobs.json'), 'utf8')); } catch { return []; } });
  // .qforge 里有服务器名、远程路径和对话：放一个忽略自身的 .gitignore，项目提交到 Git 时不会带上
  const qforge = (root) => { const d = path.join(root, '.qforge'); fs.mkdirSync(d, { recursive: true }); const g = path.join(d, '.gitignore'); if (!fs.existsSync(g)) fs.writeFileSync(g, '*\n'); return d; };
  h('jobs:save', (root, jobs) => { qforge(root); fs.writeFileSync(path.join(root, '.qforge', 'jobs.json'), JSON.stringify(jobs, null, 2)); return true; });
  h('provenance:append', (root, rec) => {
    qforge(root);
    fs.appendFileSync(path.join(root, '.qforge', 'provenance.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...rec }) + '\n');
    return true;
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), safeStorage);
  protocol.handle('qf', (req) => {
    const u = new URL(req.url);
    const p = path.normalize(path.join(APP_ROOT, decodeURIComponent(u.pathname)));
    if (!p.startsWith(APP_ROOT + path.sep)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(p).toString());
  });
  // 启动页（设置 → 界面与安全 可关闭；自动化测试默认不显示）。便携版解压时已显示过静态启动图，跳过入场动画
  if ((!IS_TEST || process.env.QF_TEST_SPLASH) && store.get().ui?.splash !== false) splash = createSplash({ version: app.getVersion(), intro: !process.env.PORTABLE_EXECUTABLE_DIR });
  // 界面只用到系统通知和写剪贴板（复制），其余权限（摄像头、定位、USB …）一律拒绝
  const ALLOW = new Set(['notifications', 'clipboard-sanitized-write', 'clipboard-read']);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(ALLOW.has(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => ALLOW.has(perm));
  lfs.protect(app.getPath('userData'));
  ssh = new SSHManager({
    getServer: (id) => store.get().servers.find(s => s.id === id),
    getSecret: (k) => store.getSecret(k),
    askPrompt: (p) => askRenderer('ssh:prompt', p),
    askHostKey: (p) => askRenderer('ssh:hostkey', p),
    knownHosts: () => store.get().knownHosts,
    saveKnownHost: (k, v) => store.set({ knownHosts: { [k]: v } }),
  });
  ssh.on('shell-data', (d) => win?.webContents.send('ssh:shellData', d));
  ssh.on('shell-exit', (d) => win?.webContents.send('ssh:shellExit', d));
  ssh.on('status', (d) => win?.webContents.send('ssh:status', d));
  registerIpc();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { ssh?.disconnectAll(); if (process.platform !== 'darwin') app.quit(); });
