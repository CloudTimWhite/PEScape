// 结构 / 波函数文件选择器：项目里文件多时，按“已打开 → 最近修改 → 按文件夹”分组，可搜索，右侧实时 3D 预览
import { h, icon, basename, dirname, relPath, fmtSize, fmtTime, debounce } from './dom.js';
import { state, api } from './state.js';
import { modal, toast } from './ui.js';
import { listProjectFiles } from './explorer.js';
import { miniViewer } from './viewer.js';
import { parseStructure, formula, latticeParams } from '../../core/structure.js';

export const STRUCT_RE = /\.(xyz|gjf|com|cif|vasp|log|out|fchk|fch)$|^(POSCAR|CONTCAR)/i;
const WFN_RE = /\.(fchk|fch|wfn|wfx|molden|chk|mwfn)$/i;

// kind: 'structure' | 'wavefunction'；返回 { path, text?, name } 或 null
export async function pickFile({ kind = 'structure', title = null, current = null } = {}) {
  if (!state.root) { toast('请先打开项目文件夹', 'warn'); return null; }
  const re = kind === 'wavefunction' ? WFN_RE : STRUCT_RE;
  const all = (await listProjectFiles({ filter: (n) => re.test(n) && !/^(POTCAR|OUTCAR)/i.test(n) && !(kind === 'structure' && /^(multiwfn|xtb|crest|slurm-.*|.*\.err)\.out$/i.test(n)), max: 2000, depth: 8 }))
    .filter(f => kind !== 'structure' || !/\.out$/i.test(f.name) || !/(multiwfn|crest|xtb)/i.test(f.name));
  const open = new Set(state.tabs.filter(t => !t.remote).map(t => t.path));
  return new Promise((resolve) => {
    let done = false, selected = null, q = '';
    const fin = (v) => { if (done) return; done = true; mv.dispose(); m.close(); resolve(v); };
    const search = h('input', { type: 'text', placeholder: '搜索文件名或文件夹（如 opt、TiO2、job.log）', 'data-k': 'pick-q', style: { width: '100%' } });
    const list = h('div', { class: 'pk-list' });
    const host = h('div', { class: 'pk-view' });
    const meta = h('div', { class: 'pk-meta muted' }, '点选左侧文件预览；双击或点“使用”确定');
    const useBtn = h('button', { class: 'btn primary', disabled: true, onclick: () => selected && fin({ path: selected.path, name: selected.name }) }, '使用这个文件');
    const m = modal({ title: title || (kind === 'wavefunction' ? '选择波函数文件' : '选择结构文件'), width: 'min(1080px, 94vw)', className: 'picker-modal', onClose: () => fin(null),
      body: h('div', { class: 'pk' }, h('div', { class: 'pk-left' }, search, list), h('div', { class: 'pk-right' }, host, meta)),
      footer: [h('span', { class: 'muted', style: { marginRight: 'auto', fontSize: '12px' } }, `项目中共 ${all.length} 个${kind === 'wavefunction' ? '波函数' : '结构'}文件`),
        h('button', { class: 'btn', onclick: async () => { const r = await api.dialog.openFile([{ name: kind === 'wavefunction' ? '波函数' : '结构', extensions: kind === 'wavefunction' ? ['fchk', 'fch', 'wfn', 'wfx', 'molden', 'chk', '*'] : ['xyz', 'gjf', 'com', 'cif', 'vasp', 'log', 'out', 'fchk', '*'] }]); if (r?.[0]) fin({ path: r[0], name: basename(r[0]) }); } }, '从电脑中选择…'),
        h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), useBtn] });
    const mv = miniViewer(host, { spin: false });
    let previewSeq = 0;
    const preview = async (f) => {
      selected = f; useBtn.disabled = false;
      list.querySelectorAll('.pk-it').forEach(e => e.classList.toggle('on', e.dataset.p === f.path));
      const my = ++previewSeq;
      meta.textContent = '读取中…';
      if (/\.(chk|wfn|wfx|molden|mwfn)$/i.test(f.name)) { mv.update(null); meta.textContent = `${f.rel} · ${fmtSize(f.size)} · ${/\.chk$/i.test(f.name) ? '二进制 .chk（运行前会用 formchk 转换）' : '波函数文件'}`; return; }
      try {
        const r = await api.fs.read(f.path, { maxBytes: /\.(fchk|fch)$/i.test(f.name) ? 80 * 1048576 : 16 * 1048576, tail: /\.(log|out)$/i.test(f.name) });
        if (my !== previewSeq) return;
        const s = parseStructure(f.name, r.text);
        mv.update(s);
        const lp = s.lattice ? latticeParams(s.lattice) : null;
        meta.textContent = `${f.rel} · ${formula(s)} · ${s.atoms.length} 原子${lp ? ` · a=${lp.a.toFixed(2)} b=${lp.b.toFixed(2)} c=${lp.c.toFixed(2)} Å` : ''}${s.charge != null ? ` · 电荷 ${s.charge}` : ''}${s.multiplicity ? ` · 多重度 ${s.multiplicity}` : ''} · ${fmtTime(f.mtime)}`;
      } catch (e) { if (my !== previewSeq) return; mv.update(null); meta.textContent = `${f.rel}：无法读取结构（${e.message}）`; }
    };
    const item = (f, extra = '') => h('div', { class: 'pk-it', 'data-p': f.path, title: f.rel, onclick: () => preview(f), ondblclick: () => fin({ path: f.path, name: f.name }) },
      h('span', { class: 'n' }, f.name), h('span', { class: 'd' }, (dirname(f.rel) === f.rel ? '' : dirname(f.rel)) || '（根目录）'), extra ? h('span', { class: 'b' }, extra) : null, h('span', { class: 't' }, fmtTime(f.mtime)));
    const draw = () => {
      list.innerHTML = '';
      const ql = q.toLowerCase();
      const hit = all.filter(f => !ql || f.rel.toLowerCase().includes(ql));
      const sec = (title, arr, tag = '') => { if (!arr.length) return; list.append(h('div', { class: 'pk-sec' }, title, h('span', { class: 'cnt' }, String(arr.length)))); for (const f of arr) list.append(item(f, tag)); };
      const opened = hit.filter(f => open.has(f.path));
      const recent = hit.filter(f => !open.has(f.path)).sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, ql ? 0 : 8);
      sec('已打开', opened, '已打开');
      sec('最近修改', recent);
      // 按文件夹分组
      const groups = new Map();
      for (const f of hit) { const d = f.rel.includes('/') ? f.rel.replace(/\/[^/]+$/, '') : '（根目录）'; if (!groups.has(d)) groups.set(d, []); groups.get(d).push(f); }
      for (const [d, arr] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        list.append(h('div', { class: 'pk-sec dir' }, icon('folder'), d, h('span', { class: 'cnt' }, String(arr.length))));
        for (const f of arr.sort((a, b) => a.name.localeCompare(b.name))) list.append(item(f));
      }
      if (!hit.length) list.append(h('div', { class: 'muted', style: { padding: '12px' } }, '没有匹配的文件'));
      if (selected) list.querySelectorAll('.pk-it').forEach(e => e.classList.toggle('on', e.dataset.p === selected.path));
    };
    search.oninput = debounce(() => { q = search.value.trim(); draw(); }, 120);
    search.onkeydown = (e) => { if (e.key === 'Enter') { const first = list.querySelector('.pk-it'); if (first) first.click(); } };
    draw();
    const init = (current && all.find(f => f.path === current)) || all.find(f => open.has(f.path)) || [...all].sort((a, b) => (b.mtime || 0) - (a.mtime || 0))[0];
    requestAnimationFrame(() => { mv.resize(); if (init) preview(init); search.focus(); });
  });
}

// ---------- 超算上的文件选择器（类似本机的波函数选择器）：浏览目录、只显示波函数，.chk 标明“需 formchk” ----------
export async function pickRemoteFile({ sid = state.serverId, start = null, kind = 'wavefunction', title = null } = {}) {
  const { ensureConnected } = await import('./remote.js');
  const { server } = await import('./state.js');
  if (!sid) { toast('还没有配置超算服务器', 'warn'); return null; }
  if (!(await ensureConnected(sid))) return null;
  const re = kind === 'wavefunction' ? WFN_RE : STRUCT_RE;
  const home = String(server(sid)?.startDir || '').trim() || state.connected?.[sid]?.home || '~';
  return new Promise((resolve) => {
    let done = false, cur = start || state.remotePath?.[sid] || home, sel = null, entries = [], q = '';
    const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const pathIn = h('input', { type: 'text', class: 'mono', value: cur, 'data-k': 'rp-path', spellcheck: false, style: { flex: 1 } });
    const search = h('input', { type: 'text', placeholder: '筛选当前目录（文件名包含…）', style: { width: '220px' } });
    const list = h('div', { class: 'pk-list rp-list' });
    const meta = h('div', { class: 'pk-meta muted' }, '双击文件夹进入；单击文件选中');
    const allBox = h('input', { type: 'checkbox' });
    const useBtn = h('button', { class: 'btn primary', disabled: true, 'data-k': 'rp-use', onclick: () => sel && fin({ path: sel.path, name: sel.name, size: sel.size, chk: /\.chk$/i.test(sel.name) }) }, '使用这个文件');
    const go = async (p) => {
      list.innerHTML = ''; list.append(h('div', { class: 'muted', style: { padding: '12px' } }, '读取中…'));
      try { const r = await api.ssh.list(sid, p); cur = r.path; pathIn.value = cur; entries = r.entries; sel = null; useBtn.disabled = true; draw(); }
      catch (e) { list.innerHTML = ''; list.append(h('div', { class: 'err', style: { padding: '12px' } }, '无法打开：' + e.message)); }
    };
    const draw = () => {
      list.innerHTML = '';
      const ql = q.toLowerCase();
      const dirs = entries.filter(e => e.type === 'dir' && !/^\./.test(e.name) && (!ql || e.name.toLowerCase().includes(ql)));
      const files = entries.filter(e => e.type !== 'dir' && (allBox.checked || re.test(e.name)) && (!ql || e.name.toLowerCase().includes(ql)));
      if (cur !== '/') list.append(h('div', { class: 'pk-it rp-dir', ondblclick: () => go(cur.replace(/\/[^/]+\/?$/, '') || '/'), onclick: () => go(cur.replace(/\/[^/]+\/?$/, '') || '/') }, h('span', { class: 'n' }, '‥ 上一级')));
      for (const d of dirs) list.append(h('div', { class: 'pk-it rp-dir', title: d.name, onclick: () => go(cur.replace(/\/+$/, '') + '/' + d.name) }, h('span', { class: 'n' }, icon('folder'), ' ', d.name)));
      for (const f of files) {
        const p = cur.replace(/\/+$/, '') + '/' + f.name;
        const it = h('div', { class: 'pk-it', 'data-p': p, title: p, onclick: () => { sel = { ...f, path: p }; useBtn.disabled = false; list.querySelectorAll('.pk-it').forEach(e => e.classList.toggle('on', e.dataset.p === p)); meta.textContent = `${p} · ${fmtSize(f.size)}${/\.chk$/i.test(f.name) ? ' · 二进制 .chk：会先在超算上 formchk 成 .fchk 再下载（会先问你确认）' : ''}`; },
          ondblclick: () => fin({ path: p, name: f.name, size: f.size, chk: /\.chk$/i.test(f.name) }) },
          h('span', { class: 'n' }, f.name), h('span', { class: 'd' }, fmtSize(f.size)), /\.chk$/i.test(f.name) ? h('span', { class: 'b warn' }, '需 formchk') : h('span', { class: 'b' }, ''), h('span', { class: 't' }, fmtTime(f.mtime)));
        list.append(it);
      }
      if (!dirs.length && !files.length) list.append(h('div', { class: 'muted', style: { padding: '12px' } }, '这个目录里没有' + (kind === 'wavefunction' ? '波函数文件（.fchk / .chk / .wfn / .molden…）' : '结构文件')));
    };
    pathIn.onkeydown = (e) => { if (e.key === 'Enter') go(pathIn.value.trim()); };
    search.oninput = () => { q = search.value.trim(); draw(); };
    allBox.onchange = draw;
    const m = modal({ title: title || `选择超算上的${kind === 'wavefunction' ? '波函数文件' : '文件'} · ${server(sid)?.name || server(sid)?.host || ''}`, width: 'min(900px, 94vw)', className: 'picker-modal rpick', onClose: () => fin(null),
      body: h('div', { class: 'rp' },
        h('div', { class: 'rp-bar' }, h('button', { class: 'icon-btn', title: '登录后进入的目录', onclick: () => go(home) }, icon('home')), pathIn, h('button', { class: 'btn sm', onclick: () => go(pathIn.value.trim()) }, '前往'), search),
        list, h('label', { class: 'check', style: { marginTop: '6px', fontSize: '12px' } }, allBox, '显示全部文件'), meta),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), useBtn] });
    go(cur);
  });
}

// ---------- 超算上的目录选择器（提交时选远程目录）：返回 { path, direct } ----------
export async function pickRemoteDir({ sid = state.serverId, start = null, subName = '', title = '选择超算上的目录' } = {}) {
  const { ensureConnected } = await import('./remote.js');
  const { server } = await import('./state.js');
  if (!sid) { toast('还没有配置超算服务器', 'warn'); return null; }
  if (!(await ensureConnected(sid))) return null;
  const home = String(server(sid)?.startDir || '').trim() || state.connected?.[sid]?.home || '~';
  return new Promise((resolve) => {
    let done = false, cur = start || home, entries = [];
    const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const pathIn = h('input', { type: 'text', class: 'mono', value: cur, 'data-k': 'rd-path', spellcheck: false, style: { flex: 1 } });
    const list = h('div', { class: 'pk-list rp-list' });
    const direct = h('input', { type: 'checkbox', 'data-k': 'rd-direct' });
    const result = h('code', { class: 'mono sd-path' });
    const upd = () => { result.textContent = direct.checked || !subName ? cur : `${cur.replace(/\/+$/, '')}/${subName}`; };
    direct.onchange = upd;
    const go = async (p, fallback = false) => {
      list.innerHTML = ''; list.append(h('div', { class: 'muted', style: { padding: '12px' } }, '读取中…'));
      try { const r = await api.ssh.list(sid, p); cur = r.path; pathIn.value = cur; entries = r.entries.filter(e => e.type === 'dir' && !/^\./.test(e.name)); draw(); upd(); }
      catch (e) {
        // 起始目录还不存在（例如还没上传过）：退回上一级，再退回登录目录
        if (fallback) { const up = p.replace(/\/+$/, '').replace(/\/[^/]+$/, ''); if (up && up !== p && up !== '~' && up.length > 1) return go(up, true); if (p !== home) return go(home, false); }
        list.innerHTML = ''; list.append(h('div', { class: 'err', style: { padding: '12px' } }, '无法打开：' + e.message));
      }
    };
    const draw = () => {
      list.innerHTML = '';
      if (cur !== '/') list.append(h('div', { class: 'pk-it rp-dir', onclick: () => go(cur.replace(/\/[^/]+\/?$/, '') || '/') }, h('span', { class: 'n' }, '‥ 上一级')));
      for (const d of entries) list.append(h('div', { class: 'pk-it rp-dir', 'data-name': d.name, onclick: () => go(cur.replace(/\/+$/, '') + '/' + d.name) }, h('span', { class: 'n' }, icon('folder'), ' ', d.name), h('span', { class: 't' }, fmtTime(d.mtime))));
      if (!entries.length) list.append(h('div', { class: 'muted', style: { padding: '12px' } }, '没有子文件夹'));
    };
    pathIn.onkeydown = (e) => { if (e.key === 'Enter') go(pathIn.value.trim()); };
    const mk = h('button', { class: 'btn sm', onclick: async () => {
      const { promptDialog } = await import('./ui.js');
      const n = await promptDialog('新建远程文件夹', `在 ${cur} 中新建（只用英文、数字、. _ -）`, ''); if (!n) return;
      try { await api.ssh.mkdir(sid, cur.replace(/\/+$/, '') + '/' + n.trim()); await go(cur.replace(/\/+$/, '') + '/' + n.trim()); } catch (e) { toast(e.message, 'error'); }
    } }, icon('folderPlus'), '新建文件夹');
    const m = modal({ title: `${title} · ${server(sid)?.name || server(sid)?.host || ''}`, width: 'min(820px, 94vw)', className: 'picker-modal rpick', onClose: () => fin(null),
      body: h('div', { class: 'rp' },
        h('div', { class: 'rp-bar' }, h('button', { class: 'icon-btn', title: '登录后进入的目录', onclick: () => go(home) }, icon('home')), pathIn, h('button', { class: 'btn sm', onclick: () => go(pathIn.value.trim()) }, '前往'), mk),
        list,
        subName ? h('label', { class: 'check', style: { marginTop: '8px', fontSize: '12.5px' } }, direct, `直接用这个目录（不在其中新建 ${subName} 文件夹）`) : null,
        h('div', { style: { marginTop: '8px', fontSize: '12.5px' } }, h('span', { class: 'dim' }, '计算会放在：'), result)),
      footer: [h('span', { class: 'muted', style: { marginRight: 'auto', fontSize: '12px' } }, '单击文件夹进入；选好后点“用这个位置”'), h('button', { class: 'btn', onclick: () => fin(null) }, '取消'),
        h('button', { class: 'btn primary', 'data-k': 'rd-ok', onclick: () => fin({ path: result.textContent, direct: direct.checked }) }, '用这个位置')] });
    go(cur, true);
  });
}
