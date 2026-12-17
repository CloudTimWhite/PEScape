// 远程文件浏览器（类 WinSCP）：连接、浏览、上传下载、拖拽、传输队列
import { safeLocalName } from '../../core/shell.js';
import { h, $, icon, fileColor, fileBadge, fmtSize, fmtTime, basename, joinPath } from './dom.js';
import { state, api, emit, on, server, log } from './state.js';
import { contextMenu, promptDialog, confirmDialog, toast } from './ui.js';
import { openFile } from './editor.js';

let entries = [];
let sel = new Set();
const transfers = new Map();
let tagSeq = 0;

export function initRemote() {
  $('#rp-up').append(icon('up')); $('#rp-home').append(icon('home')); $('#rp-refresh').append(icon('refresh'));
  const star = h('button', { class: 'icon-btn', id: 'rp-star', title: '收藏夹' }, '★');
  $('#rp-refresh').after(star);
  star.onclick = (e) => bookmarksMenu(e);
  $('#srv-select').onchange = (e) => { state.serverId = e.target.value || null; api.settings.set({ ui: { lastServer: state.serverId } }); renderAll(); emit('server-changed', state.serverId); };
  $('#srv-connect').onclick = () => (isConnected() ? disconnect() : connect());
  $('#rp-up').onclick = () => { const p = cur(); if (p && p !== '/') go(p.replace(/\/[^/]+\/?$/, '') || '/'); };
  $('#rp-home').onclick = () => go(state.connected[state.serverId]?.home || '~');
  $('#rp-refresh').onclick = () => go(cur());
  $('#rp-path').onkeydown = (e) => { if (e.key === 'Enter') go(e.target.value.trim()); };
  const list = $('#remote-list');
  list.ondragover = (e) => { if (isConnected() && (e.dataTransfer.types.includes('text/qf-local') || e.dataTransfer.types.includes('Files'))) { e.preventDefault(); list.classList.add('drop'); } };
  list.ondragleave = () => list.classList.remove('drop');
  list.ondrop = (e) => {
    list.classList.remove('drop');
    const d = e.dataTransfer.getData('text/qf-local');
    if (d) { e.preventDefault(); upload(JSON.parse(d), cur()); return; }
    if (e.dataTransfer.files?.length) {
      e.preventDefault();
      const items = [...e.dataTransfer.files].map(f => ({ path: api.app.pathForFile(f), name: f.name, type: 'file' })).filter(x => x.path);
      if (items.length) upload(items, cur()); else toast('无法获取拖入文件的路径，请从左侧资源管理器拖动', 'warn');
    }
  };
  list.oncontextmenu = (e) => { if (e.target === list || e.target.closest('.empty')) contextMenu(e, dirMenu()); };
  api.ssh.onStatus(({ id, connected, home }) => {
    const was = !!state.connected[id];
    if (connected) state.connected[id] = { home }; else delete state.connected[id];
    renderAll();
    // 在别处（首次向导、设置页、提交作业）建立的连接也要刷新文件列表
    if (connected && !was && id === state.serverId) go(state.remotePath[id] || server(id)?.startDir || home);
    emit('conn', { id, connected });
  });
  api.ssh.onProgress((p) => {
    const t = transfers.get(p.tag); if (!t) return;
    t.file = p.file; t.index = p.index; t.count = p.count; t.frac = p.total ? p.transferred / p.total : 0;
    renderTransfers();
  });
  on('settings', () => renderAll());
  on('upload', ({ items }) => { if (!isConnected()) return toast('请先连接服务器', 'warn'); upload(items, cur()); });
  on('download-to', ({ items, dir }) => download(items, dir));
  // 远程标签页右键“在远程面板中定位”：进入所在目录并选中
  on('remote-reveal', async ({ path, sid }) => { if (sid && sid !== state.serverId) return toast('这个文件在另一台服务器上，请先在远程面板切换服务器', 'warn'); const dir = path.replace(/\/[^/]+$/, '') || '/'; await go(dir); sel = new Set([path.split('/').pop()]); renderList(); document.querySelector('#remote-list tr.sel')?.scrollIntoView({ block: 'center' }); });
  renderAll();
}
const cur = () => state.remotePath[state.serverId] || state.connected[state.serverId]?.home || '~';
export const isConnected = (id = state.serverId) => !!(id && state.connected[id]);

export function renderAll() {
  if (!$('#srv-select')) return;
  const sel0 = $('#srv-select');
  const servers = state.settings?.servers || [];
  if (!state.serverId && servers.length) state.serverId = state.settings.ui?.lastServer && servers.find(s => s.id === state.settings.ui.lastServer) ? state.settings.ui.lastServer : servers[0].id;
  if (state.serverId && !servers.find(s => s.id === state.serverId)) state.serverId = servers[0]?.id || null;
  sel0.innerHTML = '';
  if (!servers.length) sel0.append(h('option', { value: '' }, '（未配置服务器）'));
  for (const s of servers) sel0.append(h('option', { value: s.id, selected: s.id === state.serverId }, `${s.name || s.host}${state.connected[s.id] ? ' ●' : ''}`));
  const conn = isConnected();
  $('#srv-connect').textContent = conn ? '断开' : '连接';
  $('#srv-connect').classList.toggle('primary', !conn && !!servers.length);
  $('#remote-title').textContent = conn ? (server()?.name || server()?.host) : '未连接';
  const pill = $('#tb-conn');
  pill.querySelector('.dot').classList.toggle('on', conn);
  pill.querySelector('span:last-child').textContent = conn ? `${server()?.username}@${server()?.name || server()?.host}` : (servers.length ? '未连接' : '未配置超算');
  if (!conn) {
    $('#rp-path').value = '';
    const list = $('#remote-list'); list.innerHTML = '';
    list.append(h('div', { class: 'empty' }, servers.length ? `选择服务器后点击“连接”` : '还没有配置超算服务器',
      h('br'), servers.length ? h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => connect() }, '连接') : h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => emit('open-settings', 'servers') }, '添加服务器')));
  }
}

export async function connect(id = state.serverId) {
  if (!id) { emit('open-settings', 'servers'); return false; }
  const s = server(id);
  $('#srv-connect').disabled = true; $('#srv-connect').textContent = '连接中…';
  log(`正在连接 ${s.username}@${s.host}:${s.port || 22}${s.jump?.host ? `（经跳板机 ${s.jump.host}）` : ''}…`);
  try {
    const need = await api.ssh.needsPassword(id).catch(() => ({}));
    const once = {};
    if (need.jump) { once.jumpPassword = await promptDialog('跳板机密码', `${s.jump.username}@${s.jump.host} 的密码（本次使用，不保存）`, '', { password: true }); if (once.jumpPassword == null) throw new Error('已取消'); }
    if (need.main) { once.password = await promptDialog('登录密码', `${s.username}@${s.host} 的密码（本次使用，不保存；可在设置中选择保存）`, '', { password: true }); if (once.password == null) throw new Error('已取消'); }
    const r = await api.ssh.connect(id, once);
    state.connected[id] = { home: r.home };
    log(`已连接 ${s.name || s.host}，主目录 ${r.home}`, 'ok');
    toast(`已连接 ${s.name || s.host}`, 'ok', 2000);
    renderAll();
    await go(state.remotePath[id] || s.startDir || r.home);
    emit('conn', { id, connected: true });
    return true;
  } catch (e) {
    log('连接失败：' + e.message, 'error');
    toast('连接失败：' + e.message, 'error', 7000);
    renderAll();
    return false;
  } finally { $('#srv-connect').disabled = false; renderAll(); }
}
export async function ensureConnected(id = state.serverId) { return isConnected(id) || connect(id); }
async function disconnect() { await api.ssh.disconnect(state.serverId); delete state.connected[state.serverId]; renderAll(); emit('conn', { id: state.serverId, connected: false }); }

export async function go(p) {
  if (!isConnected()) return;
  const list = $('#remote-list');
  try {
    const r = await api.ssh.list(state.serverId, p);
    state.remotePath[state.serverId] = r.path;
    entries = r.entries; sel = new Set();
    $('#rp-path').value = r.path;
    renderList();
  } catch (e) { toast(e.message, 'error'); list.querySelector('.empty')?.remove(); }
}
export const refreshRemote = () => go(cur());

function renderList() {
  const list = $('#remote-list');
  const t = h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, '名称'), h('th', {}, '大小'), h('th', {}, '修改时间'))));
  const tb = h('tbody');
  for (const e of entries) {
    const full = joinPath(cur(), e.name);
    const isDir = e.type === 'dir';
    const ic = fileBadge(e.name, isDir);
    const tr = h('tr', { class: sel.has(e.name) ? 'sel' : '', draggable: true, title: `${full}\n${e.perm || ''}  ${fmtSize(e.size)}` },
      h('td', {}, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, ic, e.name, /^POTCAR/i.test(e.name) ? icon('lock') : null)),
      h('td', { class: 'num' }, isDir ? '' : fmtSize(e.size)), h('td', { class: 'num' }, fmtTime(e.mtime)));
    tr.onclick = (ev) => {
      if (ev.ctrlKey || ev.metaKey) { sel.has(e.name) ? sel.delete(e.name) : sel.add(e.name); }
      else if (ev.shiftKey && sel.size) { const names = entries.map(x => x.name); const last = names.indexOf([...sel].pop()); const i = names.indexOf(e.name); names.slice(Math.min(last, i), Math.max(last, i) + 1).forEach(n => sel.add(n)); }
      else sel = new Set([e.name]);
      state.selectedRemote = full; renderList();
    };
    tr.ondblclick = () => (isDir ? go(full) : openFile(full, { remote: state.serverId }));
    tr.oncontextmenu = (ev) => { if (!sel.has(e.name)) { sel = new Set([e.name]); renderList(); } contextMenu(ev, itemMenu(e, full)); };
    tr.ondragstart = (ev) => {
      const items = (sel.has(e.name) ? entries.filter(x => sel.has(x.name)) : [e]).map(x => ({ path: joinPath(cur(), x.name), name: x.name, type: x.type }));
      ev.dataTransfer.setData('text/qf-remote', JSON.stringify(items)); ev.dataTransfer.effectAllowed = 'copy';
    };
    if (isDir) {
      tr.ondragover = (ev) => { if (ev.dataTransfer.types.includes('text/qf-local')) { ev.preventDefault(); tr.classList.add('sel'); } };
      tr.ondragleave = () => tr.classList.toggle('sel', sel.has(e.name));
      tr.ondrop = (ev) => { const d = ev.dataTransfer.getData('text/qf-local'); if (d) { ev.preventDefault(); ev.stopPropagation(); upload(JSON.parse(d), full); } };
    }
    tb.append(tr);
  }
  t.append(tb);
  list.innerHTML = '';
  if (!entries.length) list.append(h('div', { class: 'empty' }, '空目录 · 可把左侧文件拖到这里上传'));
  else list.append(t);
}
function selectedItems() { return entries.filter(x => sel.has(x.name)).map(x => ({ path: joinPath(cur(), x.name), name: x.name, type: x.type })); }
function itemMenu(e, full) {
  const isDir = e.type === 'dir';
  const many = sel.size > 1;
  return [
    isDir ? { label: '进入', action: () => go(full) } : { label: '打开 / 编辑', action: () => openFile(full, { remote: state.serverId }) },
    !isDir ? { label: '分析结果', action: () => openFile(full, { remote: state.serverId, as: 'result' }) } : null,
    !isDir ? { label: '查看末尾（tail）', action: () => openFile(full, { remote: state.serverId, as: 'text', tail: true }) } : null,
    !isDir && /\.(sh|lsf|slurm|pbs|bsub|job)$/i.test(e.name) ? { label: `提交到队列（${submitHint(e.name)}）…`, action: () => import('./jobs.js').then(m => m.submitRemoteScript(full)) } : null,
    isDir ? { label: '提交其中的 job.sh…', action: async () => { const st = await api.ssh.stat(state.serverId, joinPath(full, 'job.sh')).catch(() => null); if (!st) return toast(`${e.name} 里没有 job.sh`, 'warn'); import('./jobs.js').then(m => m.submitRemoteScript(joinPath(full, 'job.sh'))); } } : null,
    isDir ? { label: '在此目录打开终端', action: () => emit('terminal', { cwd: full }) } : null,
    isDir ? { label: '在此目录安装 xTB / CREST…', action: async () => { const { openInstaller } = await import('./clustertools.js'); openInstaller(state.serverId, { dir: full }); } } : null,
    !isDir && /\.(fchk|fch|wfn|wfx|molden|mwfn|chk)$/i.test(e.name) ? { label: `使用 wfn（Multiwfn）计算…${/\.chk$/i.test(e.name) ? '（需 formchk）' : ''}`, action: () => emit('new-calc', { software: 'multiwfn', remoteWfn: { path: full, sid: state.serverId } }) } : null,
    !isDir && /\.(log|out)$/i.test(e.name) && !/^(multiwfn|xtb|crest|vasp)\.out$/i.test(e.name) ? { label: '用这个 Gaussian 输出新建 Multiwfn 分析…', action: () => emit('new-calc', { software: 'multiwfn', remoteWfn: { path: full.replace(/\.(log|out)$/i, '.fchk'), sid: state.serverId, fromLog: full } }) } : null,
    { label: '让 AI 看看', action: () => emit('ask-ai', { text: `请看一下远程${isDir ? '目录' : '文件'} @remote:${full}，判断计算状态、有无问题、下一步怎么做。` }) },
    '-',
    { label: `下载到项目${many ? `（${sel.size} 项）` : ''}`, action: () => download(selectedItems(), state.root) },
    { label: '下载到…', action: async () => { const d = await api.dialog.openFolder(); if (d) download(selectedItems(), d); } },
    '-',
    { label: '重命名…', action: async () => { const n = await promptDialog('重命名', '新名称', e.name); if (n && n !== e.name) { try { await api.ssh.rename(state.serverId, full, joinPath(cur(), n)); refreshRemote(); } catch (er) { toast(er.message, 'error'); } } } },
    { label: `删除${many ? `（${sel.size} 项）` : ''}…`, action: async () => {
      const items = selectedItems();
      if (!(await confirmDialog('删除远程文件', `确定永久删除以下 ${items.length} 项？此操作不可恢复。`, { ok: '删除', danger: true, detail: items.map(i => i.path).join('\n') }))) return;
      for (const i of items) { try { await api.ssh.remove(state.serverId, i.path); } catch (er) { toast(er.message, 'error'); } }
      refreshRemote();
    } },
    '-', ...dirMenu(),
    !/^POTCAR/i.test(e.name) ? { label: '在 AI 对话中引用（也可直接拖到对话框）', action: () => emit('chat-ref', { path: full, remote: true, isDir }) } : null,
    { label: '复制路径', action: () => navigator.clipboard.writeText(full) },
  ];
}
function dirMenu() {
  return [
    { label: '新建文件夹…', action: async () => { const n = await promptDialog('新建远程文件夹', '名称', ''); if (n) { try { await api.ssh.mkdir(state.serverId, joinPath(cur(), n)); refreshRemote(); } catch (e) { toast(e.message, 'error'); } } } },
    { label: '新建文件…', action: async () => { const n = await promptDialog('新建远程文件', '名称', ''); if (n) { await api.ssh.write(state.serverId, joinPath(cur(), n), ''); refreshRemote(); openFile(joinPath(cur(), n), { remote: state.serverId }); } } },
    { label: '在这里打开终端', action: () => emit('terminal', { cwd: cur() }) },
    { label: '在这里安装 xTB / CREST…', action: async () => { const { openInstaller } = await import('./clustertools.js'); openInstaller(state.serverId, { dir: cur() }); } },
    { label: '刷新', action: () => refreshRemote() },
  ];
}

function submitHint(name) {
  const sched = server()?.profile?.scheduler || 'slurm';
  return { slurm: `sbatch ${name}`, pbs: `qsub ${name}`, lsf: `bsub < ${name}`, none: `bash ${name}` }[sched] || name;
}
// ---------- 收藏夹（每台服务器单独保存） ----------
function bookmarksMenu(e) {
  const s = server(); if (!s) return;
  const bm = s.bookmarks || [];
  const p = cur();
  const save = async (list) => { const servers = state.settings.servers.map(x => (x.id === s.id ? { ...x, bookmarks: list } : x)); await api.settings.replace('servers', servers); state.settings.servers = servers; };
  contextMenu(e, [
    ...bm.map(b => ({ label: '📁 ' + b, action: () => go(b) })),
    bm.length ? '-' : null,
    isConnected() && !bm.includes(p) ? { label: '收藏当前目录', action: () => save([...bm, p]) } : null,
    isConnected() && bm.includes(p) ? { label: '取消收藏当前目录', action: () => save(bm.filter(x => x !== p)) } : null,
    { label: '默认提交目录', action: async () => { const { mergeProfile } = await import('./calc.js'); const { submitRoot } = await import('./jobs.js'); go(submitRoot(mergeProfile(s.profile), s.id)); } },
  ]);
}

// ---------- 传输 ----------
export async function upload(items, remoteDir, { quiet = false } = {}) {
  if (!(await ensureConnected())) return [];
  const results = [];
  for (const it of items) {
    if (/^POTCAR/i.test(it.name || basename(it.path))) { toast('POTCAR 不经本软件传输，请在超算上用 POTCAR 库生成', 'warn'); continue; }
    const tag = ++tagSeq;
    const dest = joinPath(remoteDir, it.name || basename(it.path));
    transfers.set(tag, { dir: 'up', name: it.name || basename(it.path), frac: 0, state: 'run' });
    renderTransfers();
    try {
      const r = await api.ssh.upload(state.serverId, it.path, dest, tag);
      transfers.get(tag).state = 'done'; transfers.get(tag).frac = 1; results.push(r);
      if (!quiet) log(`上传完成：${it.path} → ${dest}（${r.count} 个文件）`, 'ok');
    } catch (e) { transfers.get(tag).state = 'fail'; transfers.get(tag).err = e.message; log('上传失败：' + e.message, 'error'); toast('上传失败：' + e.message, 'error'); }
    renderTransfers();
  }
  if (isConnected() && remoteDir === cur()) refreshRemote();
  cleanupTransfers();
  return results;
}
// 一批文件上传到同一个目录（提交作业）：一个传输条目，显示 (i/n)
export async function uploadBatch(items, remoteDir) {
  if (!(await ensureConnected())) throw new Error('未连接');
  const tag = ++tagSeq;
  transfers.set(tag, { dir: 'up', name: `${items.length} 个文件 → ${remoteDir}`, frac: 0, state: 'run', count: items.length });
  renderTransfers();
  try {
    const r = await api.ssh.uploadMany(state.serverId, items.map(i => ({ path: i.path, name: i.name })), remoteDir, tag);
    transfers.get(tag).state = 'done'; transfers.get(tag).frac = 1; renderTransfers(); cleanupTransfers();
    if (isConnected() && (remoteDir === cur() || r.path === cur())) refreshRemote();
    return r;
  } catch (e) { transfers.get(tag).state = 'fail'; transfers.get(tag).err = e.message; renderTransfers(); cleanupTransfers(); throw e; }
}
export async function download(items, localDir, { opts = null, quiet = false } = {}) {
  if (!localDir) { toast('请先打开一个项目文件夹，或选择“下载到…”', 'warn'); return []; }
  const results = [];
  for (const it of items) {
    const tag = ++tagSeq;
    transfers.set(tag, { dir: 'down', name: it.name, frac: 0, state: 'run' });
    renderTransfers();
    try {
      const r = await api.ssh.download(state.serverId, it.path, joinPath(localDir, safeLocalName(it.name)), tag, opts);
      transfers.get(tag).state = 'done'; transfers.get(tag).frac = 1; results.push(r);
      if (!quiet) log(`下载完成：${it.path} → ${r.path}（${r.count} 个文件${r.skipped ? '，已跳过 WAVECAR/CHGCAR/chk 等大文件与 POTCAR' : ''}）`, 'ok');
    } catch (e) { transfers.get(tag).state = 'fail'; transfers.get(tag).err = e.message; log('下载失败：' + e.message, 'error'); toast('下载失败：' + e.message, 'error'); }
    renderTransfers();
  }
  cleanupTransfers();
  return results;
}
function renderTransfers() {
  const box = $('#transfers');
  box.classList.toggle('hidden', !transfers.size);
  box.innerHTML = '';
  for (const [, t] of [...transfers].reverse()) {
    box.append(h('div', { class: 'transfer ' + (t.state === 'done' ? 'done' : t.state === 'fail' ? 'fail' : '') },
      h('div', {}, `${t.dir === 'up' ? '↑' : '↓'} ${t.name}${t.count > 1 ? `  (${(t.index || 0) + 1}/${t.count}) ${t.file || ''}` : ''}${t.state === 'fail' ? '  失败：' + t.err : t.state === 'done' ? '  完成' : ''}`),
      h('div', { class: 'bar' }, h('div', { style: { width: Math.round((t.state === 'done' ? 1 : t.count > 1 ? ((t.index || 0) + t.frac) / t.count : t.frac) * 100) + '%' } }))));
  }
}
function cleanupTransfers() {
  setTimeout(() => { for (const [k, t] of transfers) if (t.state === 'done') transfers.delete(k); renderTransfers(); }, 6000);
}
