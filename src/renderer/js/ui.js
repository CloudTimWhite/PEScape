// 通用界面组件：弹窗、确认、输入、提示、右键菜单、分隔条拖动
import { h, icon } from './dom.js';

export function modal({ title, body, footer = [], width = 560, onClose, className = '' }) {
  const back = h('div', { class: 'modal-back' });
  const close = () => { back.remove(); onClose?.(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', key);
  const m = h('div', { class: 'modal ' + className, style: { width: typeof width === 'number' ? width + 'px' : width } },
    h('div', { class: 'modal-head' }, h('span', { class: 'grow' }, title), h('button', { class: 'icon-btn', onclick: close, title: '关闭' }, icon('x'))),
    h('div', { class: 'modal-body' }, body),
    footer.length ? h('div', { class: 'modal-foot' }, footer) : null);
  back.append(m);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  return { close, el: m, back };
}
export function confirmDialog(title, message, { ok = '确定', cancel = '取消', danger = false, detail = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    const body = h('div', {}, h('div', { style: { whiteSpace: 'pre-wrap', lineHeight: 1.7 } }, message),
      detail ? h('pre', { class: 'summary', style: { marginTop: '10px', maxHeight: '320px', overflow: 'auto' } }, detail) : null);
    const m = modal({ title, body, width: 520, onClose: () => fin(false),
      footer: [h('button', { class: 'btn', onclick: () => fin(false) }, cancel), h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => fin(true) }, ok)] });
    setTimeout(() => m.el.querySelector('.btn.primary, .btn.danger')?.focus(), 30);
  });
}
export function promptDialog(title, label, value = '', { placeholder = '', password = false, multiline = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const inp = multiline ? h('textarea', { rows: 6, style: { width: '100%' }, placeholder }) : h('input', { type: password ? 'password' : 'text', value, placeholder, style: { width: '100%' } });
    if (multiline) inp.value = value;
    const fin = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multiline) fin(inp.value); });
    const m = modal({ title, width: 480, onClose: () => fin(null), body: h('div', {}, label ? h('div', { style: { marginBottom: '8px', color: 'var(--muted)', whiteSpace: 'pre-wrap' } }, label) : null, inp),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), h('button', { class: 'btn primary', onclick: () => fin(inp.value) }, '确定')] });
    setTimeout(() => { inp.focus(); inp.select?.(); }, 30);
  });
}
// 提示：成功/普通消息显示在底部状态栏（不遮挡任何内容）；警告和错误才浮在右上角
let flash = null, flashTimer = null;
export function toast(msg, kind = 'info', ms = 4200) {
  if (kind === 'ok' || kind === 'info') {
    flash = { msg: String(msg), kind, until: Date.now() + Math.max(ms, 3500) };
    paintFlash(); clearTimeout(flashTimer); flashTimer = setTimeout(() => { flash = null; paintFlash(); }, Math.max(ms, 3500));
    return null;
  }
  const t = h('div', { class: 'toast ' + kind, title: '点击关闭', onclick: () => t.remove() }, msg);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), ms);
  return t;
}
export function paintFlash() {
  const sb = document.getElementById('statusbar'); if (!sb) return;
  let el = document.getElementById('sb-flash');
  if (!el) { el = h('div', { id: 'sb-flash', class: 'it' }); const g = sb.querySelector('.grow'); g ? g.after(el) : sb.append(el); }
  el.className = 'it flash ' + (flash ? flash.kind : 'hidden');
  el.textContent = flash ? (flash.kind === 'ok' ? '✓ ' : '') + flash.msg : '';
  el.title = flash ? flash.msg : '';
}
export const lastFlash = () => flash;
export function contextMenu(e, items) {
  e.preventDefault(); e.stopPropagation();
  document.querySelectorAll('.ctx-menu').forEach(x => x.remove());
  const m = h('div', { class: 'ctx-menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { m.append(h('hr')); continue; }
    if (it.head) { m.append(h('div', { class: 'head' }, it.head)); continue; }
    m.append(h('div', { class: it.disabled ? 'disabled' : '', onclick: () => { m.remove(); it.action(); } }, h('span', {}, it.label), it.hint ? h('span', { class: 'hk' }, it.hint) : null));
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(e.clientX, innerWidth - r.width - 6) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - r.height - 6) + 'px';
  const off = (ev) => { if (!m.contains(ev.target)) { m.remove(); document.removeEventListener('mousedown', off, true); } };
  setTimeout(() => document.addEventListener('mousedown', off, true), 0);
}
// 拖动分隔条修改 CSS 变量
export function dragGutter(el, { axis = 'x', onMove, onEnd }) {
  // axis 'xy'：同时回传 dx、dy（结构视图上下/左右两种排列共用一个分隔条）
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    el.classList.add('drag');
    document.body.style.cursor = axis === 'y' ? 'row-resize' : axis === 'xy' ? getComputedStyle(el).cursor : 'col-resize';
    const mv = (ev) => (axis === 'xy' ? onMove(ev.clientX - sx, ev.clientY - sy) : onMove((axis === 'x' ? ev.clientX - sx : ev.clientY - sy), ev));
    const up = () => { el.classList.remove('drag'); document.body.style.cursor = ''; removeEventListener('mousemove', mv); removeEventListener('mouseup', up); onEnd?.(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
}
export function field(label, input, hint) {
  return [h('label', {}, label), input, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);
}
export function select(options, value, attrs = {}) {
  const s = h('select', attrs);
  for (const o of options) { const [v, l] = Array.isArray(o) ? o : [o, o]; s.append(h('option', { value: v, selected: String(v) === String(value) }, l)); }
  return s;
}

// ---------- 可搜索下拉框（可选可输） ----------
// 取代浏览器的 <input list>：那种下拉只显示“包含当前文字”的项，值是 B3LYP 时只剩 B3LYP / CAM-B3LYP，看不到其余选项。
// 这里：点开（点输入框、点 ▾、按 ↓ 或 Alt+↓）显示全部选项（分组 + 说明，当前项打勾并滚到可见处）；开始打字才按文字过滤；
// ↑↓ 选择、回车确定、Esc 取消；列表里没有的写法也可以直接输入（如 UB3LYP、自定义基组）。
// options：['a', 'b'] | [['值', '说明'], …] | [{ group, items: [{ v, d, a: [别名] }] }]
const comboNorm = (s) => String(s ?? '').toLowerCase().replace(/[\s_()*,+-]/g, '');
function comboGroups(options) {
  const list = typeof options === 'function' ? options() : options || [];
  if (list.length && list[0] && typeof list[0] === 'object' && !Array.isArray(list[0]) && 'items' in list[0]) return list;
  return [{ group: '', items: list.map(o => (Array.isArray(o) ? { v: String(o[0]), d: o[1] || '' } : typeof o === 'object' ? o : { v: String(o), d: '' })) }];
}
export function combo({ value = '', options = [], onChange = null, onInput = null, placeholder = '', attrs = {}, mono = true, maxHeight = 340 } = {}) {
  const input = h('input', { type: 'text', value: value ?? '', placeholder, spellcheck: false, autocomplete: 'off', class: 'combo-in' + (mono ? ' mono' : ''), ...attrs });
  const btn = h('button', { type: 'button', class: 'combo-btn', tabindex: -1, title: '显示全部选项' }, icon('chevron'));
  const wrap = h('div', { class: 'combo' }, input, btn);
  let pop = null, rows = [], active = -1, committed = String(value ?? '');
  const commit = () => { const v = input.value.trim(); if (v !== committed) { committed = v; onChange?.(v); } };
  const set = (v) => { input.value = v; onInput?.(v); commit(); };
  const close = () => { if (!pop) return; pop.remove(); pop = null; rows = []; active = -1; wrap.classList.remove('open'); removeEventListener('scroll', onScroll, true); removeEventListener('resize', close); document.removeEventListener('mousedown', outside, true); };
  const onScroll = (e) => { if (pop && !pop.contains(e.target)) close(); };
  // 点在别处、或表单重画后输入框已不在页面上（例如关闭了对话框）：收起列表，不留下悬空的浮层
  const outside = (e) => { if (!wrap.isConnected || (!wrap.contains(e.target) && !pop?.contains(e.target))) close(); };
  const highlight = (i, block = 'nearest') => {
    rows[active]?.el.classList.remove('on');
    active = Math.max(0, Math.min(rows.length - 1, i));
    const r = rows[active]; if (!r) return;
    r.el.classList.add('on'); r.el.scrollIntoView({ block });
  };
  const place = () => {
    const b = wrap.getBoundingClientRect(), below = innerHeight - b.bottom - 8, above = b.top - 8;
    const up = below < 220 && above > below;
    Object.assign(pop.style, { left: Math.max(6, Math.min(b.left, innerWidth - Math.max(b.width, 340) - 6)) + 'px', minWidth: b.width + 'px',
      maxHeight: Math.min(maxHeight, up ? above : below) + 'px', top: up ? '' : b.bottom + 3 + 'px', bottom: up ? innerHeight - b.top + 3 + 'px' : '' });
  };
  // filter：null 显示全部；否则按值 / 说明 / 别名过滤（忽略大小写、空格、连字符、括号）
  const open = (filter = null) => {
    const q = filter == null ? '' : comboNorm(filter);
    const groups = comboGroups(options);
    if (!pop) {
      pop = h('div', { class: 'combo-pop', role: 'listbox' });
      pop.addEventListener('mousedown', (e) => e.preventDefault());   // 点列表时输入框不失去焦点
      document.body.append(pop); wrap.classList.add('open');
      addEventListener('scroll', onScroll, true); addEventListener('resize', close); document.addEventListener('mousedown', outside, true);
    }
    pop.innerHTML = ''; rows = []; active = -1;
    const cur = comboNorm(input.value);
    let total = 0, shown = 0;
    for (const g of groups) {
      const items = g.items.filter(x => { total++; return !q || [x.v, x.l, x.d, ...(x.a || [])].some(t => comboNorm(t).includes(q)); });
      if (!items.length) continue;
      if (g.group) pop.append(h('div', { class: 'combo-group' }, g.group, h('span', {}, String(items.length))));
      for (const x of items) {
        const el = h('div', { class: 'combo-item' + (comboNorm(x.v) === cur ? ' cur' : ''), role: 'option', title: x.d || x.v, onclick: () => { set(x.v); close(); } },
          h('span', { class: 'combo-v' + (mono ? ' mono' : '') }, x.l ?? x.v), x.d ? h('span', { class: 'combo-d' }, x.d) : null);
        rows.push({ el, v: x.v }); pop.append(el); shown++;
      }
    }
    if (q && input.value.trim() && !rows.some(r => comboNorm(r.v) === q)) pop.append(h('div', { class: 'combo-note' }, `列表里没有“${input.value.trim()}”，回车或移开即按输入的写法使用`));
    if (!shown && !q) pop.append(h('div', { class: 'combo-note' }, '没有可选项'));
    pop.prepend(h('div', { class: 'combo-head' }, q ? `匹配 ${shown} / ${total} 项` : `共 ${total} 项 · 可直接输入列表外的写法`));
    place();
    const ci = rows.findIndex(r => comboNorm(r.v) === cur);
    if (ci >= 0) highlight(ci, 'center'); else if (q && rows.length) highlight(0);   // 打开时当前项放在列表中间
  };
  btn.onclick = () => { if (pop) close(); else { input.focus(); open(); } };
  input.addEventListener('mousedown', () => { if (!pop) setTimeout(() => open(), 0); });
  input.addEventListener('input', () => { onInput?.(input.value); open(input.value); });
  input.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== input || !wrap.isConnected) close(); }, 120); commit(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!pop) { open(); return; } highlight(active + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Enter') { if (pop && active >= 0 && rows[active]) { e.preventDefault(); set(rows[active].v); } else commit(); close(); }
    else if (e.key === 'Escape' && pop) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close();
  });
  wrap.input = input;
  wrap.setValue = (v) => { input.value = v ?? ''; committed = String(v ?? ''); };
  wrap.setOptions = (o) => { options = o; if (pop) open(); };
  return wrap;
}
