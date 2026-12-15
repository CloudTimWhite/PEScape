// 本地项目资源管理器
import { h, $, icon, fileColor, fileBadge, basename, dirname, joinPath, relPath } from './dom.js';
import { state, api, emit, on, log } from './state.js';
import { contextMenu, promptDialog, confirmDialog, toast } from './ui.js';
import { openFile } from './editor.js';

const expanded = new Set();
const cache = new Map();

export async function openProject(dir) {
  if (!dir) return;
  state.root = dir;
  expanded.clear(); cache.clear(); expanded.add(dir);
  $('#proj-name').textContent = dir;
  $('#local-title').textContent = basename(dir);
  document.title = `${basename(dir)} — 化境 PEScape`;
  const s = await api.settings.get();
  const recent = [dir, ...(s.recentProjects || []).filter(p => p !== dir)].slice(0, 10);
  await api.settings.set({ recentProjects: recent });
  state.settings.recentProjects = recent;
  await api.fs.watch(dir);
  await render();
  emit('project', dir);
  log('打开项目：' + dir);
}
export async function refresh() { cache.clear(); await render(); }

async function listDir(d) {
  if (cache.has(d)) return cache.get(d);
  try { const r = await api.fs.list(d); cache.set(d, r.entries); return r.entries; } catch (e) { return []; }
}
export async function render() {
  const box = $('#local-tree');
  if (!state.root) {
    box.innerHTML = '';
    box.append(h('div', { class: 'empty' }, '还没有打开项目文件夹', h('br'), h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => pickProject() }, '打开项目文件夹')));
    return;
  }
  const tree = h('div', { class: 'tree' });
  const rootRow = row({ name: basename(state.root), path: state.root, type: 'dir' }, 0, true);
  tree.append(rootRow);
  await addChildren(tree, state.root, 1);
  box.innerHTML = ''; box.append(tree);
  // 根目录接受远程文件拖入
  box.ondragover = (e) => { if (e.dataTransfer.types.includes('text/qf-remote') || e.dataTransfer.types.includes('Files')) e.preventDefault(); };
  box.ondrop = (e) => dropInto(e, state.root);
}
async function addChildren(container, dir, depth) {
  const items = (await listDir(dir)).filter(it => it.name !== '.qforge');
  for (const it of items) {
    container.append(row(it, depth));
    if (it.type === 'dir' && expanded.has(it.path)) await addChildren(container, it.path, depth + 1);
  }
}
function row(it, depth, isRoot = false) {
  const isDir = it.type === 'dir';
  const r = h('div', { class: 'row' + (state.selectedLocal === it.path ? ' sel' : ''), style: { paddingLeft: 6 + depth * 14 + 'px' }, draggable: !isRoot, title: it.path },
    h('span', { class: 'tw' }, isDir ? (expanded.has(it.path) ? '▾' : '▸') : ''),
    fileBadge(it.name, isDir),
    h('span', { class: 'name' }, it.name),
    /^POTCAR/i.test(it.name) ? h('span', { class: 'badge dim', title: '受许可保护，不读取内容' }, icon('lock')) : null);
  r.onclick = async () => {
    state.selectedLocal = it.path; state.selectedLocalType = it.type;
    if (isDir) { if (!isRoot) { expanded.has(it.path) ? expanded.delete(it.path) : expanded.add(it.path); } await render(); emit('local-select', it); }
    else { document.querySelectorAll('#local-tree .row.sel').forEach(x => x.classList.remove('sel')); r.classList.add('sel'); openFile(it.path); emit('local-select', it); }
  };
  r.oncontextmenu = (e) => contextMenu(e, menuFor(it, isRoot));
  r.ondragstart = (e) => { e.dataTransfer.setData('text/qf-local', JSON.stringify([{ path: it.path, type: it.type, name: it.name }])); e.dataTransfer.effectAllowed = 'copy'; };
  if (isDir) {
    r.ondragover = (e) => { if (e.dataTransfer.types.includes('text/qf-remote') || e.dataTransfer.types.includes('Files')) { e.preventDefault(); r.classList.add('drop'); } };
    r.ondragleave = () => r.classList.remove('drop');
    r.ondrop = (e) => { r.classList.remove('drop'); dropInto(e, it.path); };
  }
  return r;
}
// 拖入：远程文件 → 下载；系统文件管理器中的文件 → 复制进项目
async function dropInto(e, dir) {
  const d = e.dataTransfer.getData('text/qf-remote');
  if (d) { e.preventDefault(); e.stopPropagation(); emit('download-to', { items: JSON.parse(d), dir }); return; }
  if (e.dataTransfer.files?.length) {
    e.preventDefault(); e.stopPropagation();
    let n = 0;
    for (const f of [...e.dataTransfer.files]) {
      const p = api.app.pathForFile(f);
      if (!p || p.startsWith(dir)) continue;
      try { await api.fs.copy(p, dir); n++; } catch (er) { toast('复制失败：' + er.message, 'error'); }
    }
    if (n) { expanded.add(dir); await refresh(); toast(`已复制 ${n} 项到 ${basename(dir)}`, 'ok', 2000); }
  }
}
function menuFor(it, isRoot) {
  const isDir = it.type === 'dir';
  const dir = isDir ? it.path : dirname(it.path);
  return [
    !isDir ? { label: '打开', action: () => openFile(it.path) } : null,
    !isDir ? { label: '以文本方式打开', action: () => openFile(it.path, { as: 'text' }) } : null,
    !isDir ? { label: '分析结果', action: () => openFile(it.path, { as: 'result' }) } : null,
    { label: '新建计算（以此为结构）…', action: () => emit('new-calc', { structurePath: isDir ? null : it.path, dir }) },
    { label: '新建结构（分子 / 晶体 / 表面）…', action: () => emit('new-structure', {}) },
    { label: '让 AI 看看这个' + (isDir ? '文件夹' : '文件'), action: () => emit('ask-ai', { text: `请看一下 @${relPath(state.root, it.path)}，告诉我它是什么、有没有问题、下一步怎么做。` }) },
    '-',
    { label: '上传到当前远程目录', action: () => emit('upload', { items: [{ path: it.path, type: it.type, name: it.name }] }) },
    isDir ? { label: '提交此计算目录', action: () => emit('submit-dir', it.path) } : null,
    isDir ? { label: '检查其中的输入文件（规则库）…', action: async () => { const { checkFolder } = await import('./gate.js'); checkFolder(it.path); } } : null,
    !isDir && /\.(fchk|fch|wfn|wfx|molden|mwfn|chk)$/i.test(it.name) ? { label: '新建 Multiwfn 波函数分析…', action: () => emit('new-calc', { software: 'multiwfn', wfnPath: it.path }) } : null,
    !isDir && /\.(log|out)$/i.test(it.name) && !/^(multiwfn|xtb|crest)\.out$/i.test(it.name) ? { label: '用这个输出新建 Multiwfn 分析…', action: () => emit('new-calc', { software: 'multiwfn', fromLog: { path: it.path, title: it.name, remote: null, text: '' } }) } : null,
    !isDir && /\.(cub|cube)$/i.test(it.name) ? { label: '查看等值面', action: () => emit('view-cube', { path: it.path }) } : null,
    !isDir && /\.(fchk|fch|wfn|wfx|molden|mwfn|cub|cube)$/i.test(it.name) ? { label: '用本机 Multiwfn 打开（交互窗口）', action: async () => { const { openInMultiwfn } = await import('./localrun.js'); openInMultiwfn(it.path); } } : null,
    '-',
    { label: '新建文件…', action: async () => { const n = await promptDialog('新建文件', '文件名', ''); if (n) { const p = joinPath(dir, n); await api.fs.write(p, ''); expanded.add(dir); await refresh(); openFile(p); } } },
    { label: '新建文件夹…', action: async () => { const n = await promptDialog('新建文件夹', '文件夹名', ''); if (n) { await api.fs.mkdir(joinPath(dir, n)); expanded.add(dir); await refresh(); } } },
    !isRoot ? { label: '重命名…', action: async () => { const n = await promptDialog('重命名', '新名称', it.name); if (n && n !== it.name) { try { await api.fs.rename(it.path, joinPath(dirname(it.path), n)); await refresh(); } catch (e) { toast(e.message, 'error'); } } } } : null,
    !isRoot ? { label: '删除（移到回收站）', action: async () => { if (await confirmDialog('删除', `把 ${it.name} 移到回收站？`, { ok: '删除', danger: true })) { await api.fs.trash(it.path); await refresh(); } } } : null,
    '-',
    { label: '在系统文件管理器中显示', action: () => api.app.reveal(it.path) },
    { label: '在 AI 对话中引用（也可直接拖到对话框）', action: () => emit('chat-ref', { path: it.path, isDir: it.type === 'dir' }) },
    { label: '复制路径', action: () => navigator.clipboard.writeText(it.path) },
    { label: '刷新', action: () => refresh() },
  ];
}
export async function pickProject() { const d = await api.dialog.openFolder(); if (d) await openProject(d); }
export function expand(p) { expanded.add(p); }
// 在资源管理器中定位：展开所有上级文件夹、选中并滚动到这个文件，短暂高亮
export async function reveal(p) {
  if (!state.root || !String(p).startsWith(String(state.root))) { toast('这个文件不在当前项目里', 'warn'); return false; }
  emit('show-explorer');
  let d = p.replace(/[\\/][^\\/]+$/, '');
  const root = String(state.root).replace(/[\\/]+$/, '');
  while (d.length > root.length) { expanded.add(d); d = d.replace(/[\\/][^\\/]+$/, ''); }
  state.selectedLocal = p; state.selectedLocalType = 'file';
  await render();
  const row = [...document.querySelectorAll('#local-tree .row')].find(r => r.title === p);
  if (row) { row.scrollIntoView({ block: 'center' }); row.classList.add('flash'); setTimeout(() => row.classList.remove('flash'), 1600); }
  return !!row;
}

// 列出项目文件（AI 与向导使用）
export async function listProjectFiles({ dir = state.root, depth = 4, max = 400, filter = null } = {}) {
  const out = [];
  const walk = async (d, lv) => {
    if (lv > depth || out.length >= max) return;
    let items; try { items = (await api.fs.list(d)).entries; } catch { return; }
    for (const it of items) {
      if (it.name === '.qforge') continue;
      if (it.type === 'dir') { if (!filter) out.push({ ...it, rel: relPath(state.root, it.path) + '/' }); await walk(it.path, lv + 1); }
      else if (!filter || filter(it.name)) out.push({ ...it, rel: relPath(state.root, it.path) });
      if (out.length >= max) return;
    }
  };
  if (dir) await walk(dir, 1);
  return out;
}
on('fs-changed', () => refresh());
