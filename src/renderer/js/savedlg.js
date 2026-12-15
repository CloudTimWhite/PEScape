// 保存位置对话框：项目文件夹树（点选、展开、新建文件夹）+ 常用位置 + 文件名；新建结构与新建计算共用
//   结构：选文件夹 + 文件名
//   计算：选文件夹 +（可选）新建子文件夹 + 计算名称 / 输入文件名 / 作业脚本名，实时列出将要写入的文件和会被覆盖的文件
import { h, icon, basename, dirname, joinPath, relPath } from './dom.js';
import { state, api, emit } from './state.js';
import { modal, toast, promptDialog } from './ui.js';
import { safeFileName, SAFE_NAME } from '../../core/ascii.js';

const lastDir = {};          // kind → 上次保存的文件夹（本次运行内）
const rootOf = () => String(state.root || '').replace(/[\\/]+$/, '');
const absOf = (rel) => (rel ? joinPath(rootOf(), ...String(rel).split('/').filter(Boolean)) : rootOf());
const relOf = (abs) => (abs && abs !== rootOf() ? relPath(rootOf(), abs) : '');

// 文件夹树：懒加载；selected 为相对路径（'' 为项目根目录）
function folderTree({ selected = '', onSelect }) {
  const box = h('div', { class: 'ft' });
  const open = new Set(['']);
  { const parts = String(selected).split('/').filter(Boolean); let acc = ''; for (const p of parts) { acc = acc ? acc + '/' + p : p; open.add(acc); } }
  let sel = selected;
  const cache = new Map();
  const kids = async (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    let list = []; try { list = (await api.fs.list(absOf(rel))).entries.filter(e => e.type === 'dir' && !/^\./.test(e.name)); } catch { /* */ }
    const r = list.map(e => ({ name: e.name, rel: rel ? rel + '/' + e.name : e.name })); cache.set(rel, r); return r;
  };
  const row = async (node, depth, host) => {
    const isOpen = open.has(node.rel);
    const sub = await kids(node.rel);
    const r = h('div', { class: 'ft-row' + (sel === node.rel ? ' on' : ''), style: { paddingLeft: 8 + depth * 16 + 'px' }, 'data-rel': node.rel, title: node.rel || '项目根目录',
      onclick: () => { sel = node.rel; onSelect(sel); box.querySelectorAll('.ft-row').forEach(e => e.classList.toggle('on', e.dataset.rel === sel)); },
      ondblclick: () => { if (open.has(node.rel)) open.delete(node.rel); else open.add(node.rel); draw(); } },
      h('span', { class: 'tw', onclick: (e) => { e.stopPropagation(); if (!sub.length) return; if (open.has(node.rel)) open.delete(node.rel); else open.add(node.rel); draw(); } }, sub.length ? (isOpen ? '▾' : '▸') : ''),
      icon('folder'), h('span', { class: 'nm' }, node.name));
    host.append(r);
    if (isOpen) for (const c of sub) await row(c, depth + 1, host);
  };
  let drawing = null;
  const draw = async () => {
    const my = drawing = {};
    const host = h('div');
    await row({ name: basename(rootOf()) + '（项目根目录）', rel: '' }, 0, host);
    if (my !== drawing) return;
    box.innerHTML = ''; box.append(host);
    box.querySelector('.ft-row.on')?.scrollIntoView({ block: 'nearest' });
  };
  draw();
  return {
    el: box,
    get selected() { return sel; },
    async select(rel) { sel = rel; const parts = rel.split('/').filter(Boolean); let acc = ''; for (const p of parts) { acc = acc ? acc + '/' + p : p; open.add(acc); } cache.clear(); await draw(); onSelect(sel); },
    async refresh() { cache.clear(); await draw(); },
  };
}

// 常用位置：上次保存、资源管理器选中、当前文件所在、项目根目录
function quickPlaces(kind, extra = []) {
  const out = [];
  const add = (label, rel) => { if (rel == null || (rel === '' && label !== '项目根目录') || out.some(x => x.rel === rel)) return; out.push({ label, rel }); };
  for (const [l, r] of extra) add(l, r);
  if (lastDir[kind] != null) add('上次保存', lastDir[kind]);
  const sel = state.selectedLocal;
  if (sel && sel.startsWith(rootOf())) add('资源管理器选中', relOf(state.selectedLocalType === 'dir' ? sel : dirname(sel)));
  const t = state.tabs.find(x => x.id === state.active && !x.remote && !x.untitled);
  if (t && t.path.startsWith(rootOf())) add('当前文件所在', relOf(dirname(t.path)));
  add('项目根目录', '');
  return out;
}

async function existing(dirAbs) { try { return (await api.fs.list(dirAbs)).entries; } catch { return []; } }

// ---------- 结构：选文件夹 + 文件名 ----------
export function saveStructureDialog({ defaultName, defaultDir = null, title = '保存结构' } = {}) {
  return new Promise((resolve) => {
    let done = false; const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const start = defaultDir ?? lastDir.structure ?? quickPlaces('structure')[0]?.rel ?? '';
    const path = h('code', { class: 'mono sd-path' });
    const nameIn = h('input', { type: 'text', class: 'mono', value: defaultName, 'data-k': 'sd-name', spellcheck: false });
    const warn = h('div', { class: 'sd-warn' });
    const okBtn = h('button', { class: 'btn primary', 'data-k': 'sd-ok', onclick: () => go() }, icon('check'), '保存到这里');
    const upd = async () => {
      const rel = tree.selected;
      const nm = nameIn.value.trim();
      path.textContent = (rel ? rel + '/' : '') + (nm || '…');
      warn.innerHTML = '';
      if (!nm) { okBtn.disabled = true; return; }
      okBtn.disabled = false;
      const ents = await existing(absOf(rel));
      if (!SAFE_NAME.test(nm)) warn.append(h('div', { class: 'warn' }, `文件名含中文、空格或特殊字符，会改为 ${safeFileName(nm.replace(/\.[^.]+$/, ''), 'structure') + (nm.match(/\.[^.]+$/)?.[0] || '')}（以后要上传到超算）`));
      if (ents.some(e => e.name === nm)) warn.append(h('div', { class: 'err' }, `这个文件夹里已经有 ${nm}，保存会覆盖它`));
    };
    const tree = folderTree({ selected: start, onSelect: upd });
    const places = h('div', { class: 'sd-places' }, ...quickPlaces('structure').map(p => h('button', { class: 'chip', onclick: () => tree.select(p.rel) }, p.label)));
    const mk = h('button', { class: 'btn sm', 'data-k': 'sd-mkdir', onclick: () => newFolder(tree) }, icon('folderPlus'), '新建文件夹');
    nameIn.oninput = upd;
    const go = async () => {
      let nm = nameIn.value.trim(); if (!nm) return;
      nm = safeFileName(nm.replace(/\.[^.]+$/, ''), 'structure') + (nm.match(/\.[^.]+$/)?.[0] || '');
      lastDir.structure = tree.selected;
      fin({ dir: absOf(tree.selected), rel: (tree.selected ? tree.selected + '/' : '') + nm, name: nm });
    };
    nameIn.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    const m = modal({ title, width: 760, className: 'save-modal', onClose: () => fin(null),
      body: h('div', { class: 'sd' },
        h('div', { class: 'sd-l' }, h('div', { class: 'sd-h' }, '保存到哪个文件夹', mk), places, tree.el),
        h('div', { class: 'sd-r' }, h('div', { class: 'sd-h' }, '文件名'), nameIn, h('div', { class: 'hint' }, '只用英文、数字、. _ -；扩展名决定格式（分子 .xyz，周期性结构 .vasp）'),
          h('div', { class: 'sd-h', style: { marginTop: '14px' } }, '将保存为'), path, warn)),
      footer: [h('span', { class: 'muted', style: { marginRight: 'auto', fontSize: '12px' } }, '单击选择文件夹，双击展开；不会自动新建文件夹'), h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), okBtn] });
    setTimeout(() => { nameIn.focus(); nameIn.setSelectionRange(0, nameIn.value.replace(/\.[^.]+$/, '').length); upd(); }, 60);
  });
}
async function newFolder(tree) {
  const parent = tree.selected;
  const n = await promptDialog('新建文件夹', `在 ${parent || '项目根目录'} 中新建文件夹（只用英文、数字、. _ -）`, '');
  if (!n) return;
  const name = safeFileName(n.trim(), 'folder');
  if (name !== n.trim()) toast(`文件夹名已改为 ${name}`, 'info');
  await api.fs.mkdir(absOf(parent ? parent + '/' + name : name));
  emit('fs-changed');
  await tree.select(parent ? parent + '/' + name : name);
}

// ---------- 计算：文件夹 + 子文件夹 + 名称 ----------
// files(names) → 根据当前名称生成将要写入的文件名列表；opts.inputExt：'.gjf' / '.xyz' / null（VASP、Multiwfn 文件名固定）
export function saveCalcDialog({ software, calcName, inputBase = null, inputExt = null, scriptName, defaultDir = '', subfolder = true, subName = null, fixedFiles = [], submit = false, title = null } = {}) {
  return new Promise((resolve) => {
    let done = false; const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const st = { name: calcName, base: inputBase, script: scriptName, sub: subfolder, subName: subName || calcName, baseTouched: inputBase && inputBase !== calcName, scriptTouched: scriptName && scriptName !== calcName + '.sh', subTouched: !!subName && subName !== calcName };
    const target = h('code', { class: 'mono sd-path' });
    const list = h('div', { class: 'sd-files' });
    const warn = h('div', { class: 'sd-warn' });
    const okBtn = h('button', { class: 'btn primary', 'data-k': 'sc-ok', onclick: () => go() }, icon(submit ? 'play' : 'check'), submit ? '保存并继续提交' : '保存到这里');
    const I = (k, attrs = {}) => { const e = h('input', { type: 'text', class: 'mono', value: st[k] ?? '', spellcheck: false, ...attrs }); return e; };
    const nameIn = I('name', { 'data-k': 'sc-name' }), baseIn = inputExt ? I('base', { 'data-k': 'sc-base' }) : null, scriptIn = I('script', { 'data-k': 'sc-script' });
    const subCb = h('input', { type: 'checkbox', checked: st.sub, 'data-k': 'sc-sub' }), subIn = I('subName', { 'data-k': 'sc-subname' });
    nameIn.oninput = () => {
      st.name = nameIn.value.trim();
      if (!st.baseTouched && baseIn) { st.base = st.name; baseIn.value = st.base; }
      if (!st.scriptTouched) { st.script = st.name + '.sh'; scriptIn.value = st.script; }
      if (!st.subTouched) { st.subName = st.name; subIn.value = st.subName; }
      upd();
    };
    if (baseIn) baseIn.oninput = () => { st.base = baseIn.value.trim(); st.baseTouched = true; upd(); };
    scriptIn.oninput = () => { st.script = scriptIn.value.trim(); st.scriptTouched = true; upd(); };
    subIn.oninput = () => { st.subName = subIn.value.trim(); st.subTouched = true; upd(); };
    subCb.onchange = () => { st.sub = subCb.checked; subIn.disabled = !st.sub; upd(); };
    const names = () => [...(inputExt && st.base ? [st.base + inputExt] : []), ...fixedFiles, st.script, 'qf_calc.json'].filter(Boolean);
    const upd = async () => {
      const rel = tree.selected; const full = st.sub ? (rel ? rel + '/' : '') + (st.subName || '…') : rel;
      target.textContent = (full || '（项目根目录）') + '/';
      const bad = [['计算名称', st.name], ['输入文件名', inputExt ? st.base : 'x'], ['脚本名', st.script], ['子文件夹', st.sub ? st.subName : 'x']].filter(([, v]) => !v || !SAFE_NAME.test(v));
      const ents = await existing(absOf(full));
      const clash = names().filter(n => ents.some(e => e.name === n));
      list.innerHTML = '';
      for (const n of names()) list.append(h('div', { class: 'sd-file' + (clash.includes(n) ? ' clash' : '') }, h('span', { class: 'mono' }, n),
        h('span', { class: 'dim' }, n === st.script ? '作业脚本' : n === 'qf_calc.json' ? '计算记录（本地 ⇄ 超算对应关系）' : inputExt && n === st.base + inputExt ? '输入文件' + (software === 'gaussian' ? `（输出 ${st.base}.log / ${st.base}.chk / ${st.base}.fchk）` : '') : '输入文件'),
        clash.includes(n) ? h('span', { class: 'err' }, '会覆盖') : null));
      warn.innerHTML = '';
      for (const [l, v] of bad) warn.append(h('div', { class: 'err' }, `${l}${v ? `“${v}”` : ''}${v ? '含中文、空格或特殊字符' : '不能为空'}：超算上只能用英文、数字、. _ -`));
      const meta = ents.find(e => e.name === 'qf_calc.json');
      if (meta) {
        let other = ''; try { other = JSON.parse((await api.fs.read(absOf(full) + '/qf_calc.json')).text).name || ''; } catch { /* */ }
        if (other && other !== st.name) warn.append(h('div', { class: 'warn' }, `这个文件夹里已经有另一个计算“${other}”。每个文件夹对应超算上的一个作业目录，直接保存会替换它的计算记录；建议勾选“新建子文件夹”。`));
      }
      okBtn.disabled = bad.length > 0;
    };
    const tree = folderTree({ selected: defaultDir, onSelect: upd });
    const places = h('div', { class: 'sd-places' }, ...quickPlaces('calc', [['默认位置', defaultDir]]).map(p => h('button', { class: 'chip', onclick: () => tree.select(p.rel) }, p.label)));
    const mk = h('button', { class: 'btn sm', onclick: () => newFolder(tree) }, icon('folderPlus'), '新建文件夹');
    const go = () => {
      lastDir.calc = tree.selected;
      const rel = st.sub ? (tree.selected ? tree.selected + '/' : '') + st.subName : tree.selected;
      fin({ dir: absOf(rel), rel, name: st.name, base: st.base, script: st.script, sub: st.sub });
    };
    const R = (l, el, hint) => [h('label', {}, l), el, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);
    const m = modal({ title: title || (submit ? '保存计算，然后提交' : '保存计算'), width: 900, className: 'save-modal', onClose: () => fin(null),
      body: h('div', { class: 'sd' },
        h('div', { class: 'sd-l' }, h('div', { class: 'sd-h' }, '保存到项目中的哪个文件夹', mk), places, tree.el),
        h('div', { class: 'sd-r' },
          h('div', { class: 'form sd-form' },
            ...R('计算名称', nameIn, '也是超算上的作业名'),
            ...(baseIn ? R(software === 'gaussian' ? '输入文件名' : '结构文件名', h('div', { class: 'inline' }, baseIn, h('span', { class: 'mono dim', style: { flex: 'none' } }, inputExt))) : []),
            ...R('作业脚本名', scriptIn),
            h('label', {}, ''), h('label', { class: 'check' }, subCb, '在所选文件夹中新建子文件夹'),
            ...R('子文件夹名', subIn, '每个计算单独一个文件夹，提交时在超算上建同名文件夹')),
          h('div', { class: 'sd-h', style: { marginTop: '12px' } }, '将写入'), target, list, warn)),
      footer: [h('span', { class: 'muted', style: { marginRight: 'auto', fontSize: '12px' } }, submit ? '保存后会打开提交窗口，可以再核对一次脚本和远程目录' : '单击选择文件夹，双击展开'), h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), okBtn] });
    subIn.disabled = !st.sub;
    setTimeout(() => { upd(); nameIn.focus(); }, 60);
  });
}

// ---------- 只选文件夹（例如波函数下载到哪里）：返回绝对路径 ----------
export function pickFolderDialog({ title = '选择文件夹', defaultDir = '' } = {}) {
  return new Promise((resolve) => {
    let done = false; const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const path = h('code', { class: 'mono sd-path' });
    const tree = folderTree({ selected: defaultDir || '', onSelect: (r) => { path.textContent = (r || '（项目根目录）') + '/'; } });
    path.textContent = (defaultDir || '（项目根目录）') + '/';
    const m = modal({ title, width: 560, className: 'save-modal', onClose: () => fin(null),
      body: h('div', { class: 'sd-l', style: { height: 'min(460px, 60vh)' } }, h('div', { class: 'sd-h' }, '项目文件夹', h('button', { class: 'btn sm', onclick: () => newFolder(tree) }, icon('folderPlus'), '新建文件夹')),
        h('div', { class: 'sd-places' }, ...quickPlaces('folder', [['默认位置', defaultDir]]).map(p => h('button', { class: 'chip', onclick: () => tree.select(p.rel) }, p.label))), tree.el, h('div', { style: { marginTop: '8px' } }, path)),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), h('button', { class: 'btn primary', 'data-k': 'pf-ok', onclick: () => { lastDir.folder = tree.selected; fin(absOf(tree.selected)); } }, '选择这个文件夹')] });
  });
}
