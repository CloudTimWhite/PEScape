// 编辑区：Monaco 编辑器、计算化学语法高亮与悬停说明、标签页、结构/结果视图、实时校验、改动对比确认
import { h, $, icon, basename, debounce, esc, relPath } from './dom.js';
import { state, api, emit, on, log, profileOf } from './state.js';
import { modal, toast, confirmDialog, contextMenu } from './ui.js';
import { INCAR_DOCS, GAUSSIAN_DOCS } from './docs.js';
import { cssVar } from './theme.js';
import { EDITOR_WORKER } from '../vendor/monaco-worker.js';
import { showStructure, showFrames, initViewer, resize as resizeViewer, setProblemMarks } from './viewer.js';
import { chart } from './charts.js';
import { parseStructure, parseXYZ, parseGaussianLogGeometries } from '../../core/structure.js';
import { analyzeFile, detectKind, STRUCTURE_KINDS } from '../../core/analyze.js';
import { canRewrite } from '../../core/inputedit.js';
import { validateGaussianInput } from '../../core/gaussian.js';
import { inputCheckOpts } from './gate.js';
import { mergeProfile } from './calc.js';
import { validateVaspInputs } from '../../core/vasp.js';

export let monaco = null;
let editor = null;
let seq = 0;

export function initMonaco() {
  return new Promise((resolve, reject) => {
    window.MonacoEnvironment = { getWorker: () => new Worker(new URL(EDITOR_WORKER, location.href)) };
    window.require.config({ paths: { vs: new URL('vendor/monaco/vs', location.href).href } });
    window.require(['vs/editor/editor.main'], () => {
      monaco = window.monaco;
      defineLanguages();
      defineThemes();
      editor = monaco.editor.create($('#monaco-host'), {
        theme: themeName(), automaticLayout: true, fontSize: state.settings?.ui?.fontSize || 13.5, lineHeight: 21, fontFamily: '"IBM Plex Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
        padding: { top: 8 }, smoothScrolling: true, cursorBlinking: 'smooth', renderLineHighlight: 'all',
        minimap: { enabled: false }, scrollBeyondLastLine: false, renderWhitespace: 'selection', wordWrap: 'off', tabSize: 2, unicodeHighlight: { ambiguousCharacters: false },
      });
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveActive());
      editor.addAction({ id: 'qf.inlineEdit', label: 'AI 修改（Ctrl+K）', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK], contextMenuGroupId: 'navigation', contextMenuOrder: 0, run: () => inlineEditPrompt() });
      editor.addAction({ id: 'qf.explain', label: 'AI 解释选中内容', contextMenuGroupId: 'navigation', contextMenuOrder: 1, run: () => {
        const t = activeTab(); const sel = editor.getSelection(); if (!t) return;
        const txt = sel && !sel.isEmpty() ? t.model.getValueInRange(sel) : '';
        emit('ask-ai', { text: txt ? `请解释 ${t.title} 中选中的这部分（第 ${sel.startLineNumber}-${sel.endLineNumber} 行）：\n\`\`\`\n${txt.slice(0, 4000)}\n\`\`\`` : `请解释 ${t.title} 的内容和每个关键参数的作用。` });
      } });
      editor.onDidChangeCursorPosition((e) => emit('cursor', e.position));
      resolve();
    }, reject);
  });
}

// 编辑器配色：与界面主题一致；关键字青色系、数字橙色系（与轨道相位配色呼应）
const themeName = () => (document.documentElement.dataset.theme === 'light' ? 'qf-light' : 'qf-dark');
function defineThemes() {
  const hex = (v) => v.replace('#', '');
  const dark = { bg: cssVar('--bg'), line: '#ffffff06', num: '#4e5b6c', kw: '5ccfc0', nb: 'f2a65e', str: 'a6d189', com: '647386', type: 'b39dfa', tag: '7fb4ff', bad: 'ee6a65', ok: '79c36a', warn: 'e2b64a' };
  const light = { bg: '#ffffff', line: '#0e8c7d0a', num: '#a3adb9', kw: '0b7f71', nb: 'b4561a', str: '3d7a2a', com: '8592a3', type: '6e55c9', tag: '2f6fd6', bad: 'c9403b', ok: '2f8f43', warn: '94730f' };
  for (const [name, c, base] of [['qf-dark', dark, 'vs-dark'], ['qf-light', light, 'vs']]) {
    monaco.editor.defineTheme(name, {
      base, inherit: true,
      rules: [{ token: 'keyword', foreground: c.kw }, { token: 'number', foreground: c.nb }, { token: 'string', foreground: c.str },
        { token: 'comment', foreground: c.com, fontStyle: 'italic' }, { token: 'type', foreground: c.type }, { token: 'tag', foreground: c.tag },
        { token: 'invalid', foreground: c.bad }, { token: 'ok', foreground: c.ok }, { token: 'warn', foreground: c.warn }],
      colors: { 'editor.background': name === 'qf-dark' ? c.bg : '#ffffff', 'editorGutter.background': name === 'qf-dark' ? c.bg : '#ffffff', 'editorLineNumber.foreground': c.num,
        'editorLineNumber.activeForeground': name === 'qf-dark' ? '#c9d3df' : '#18212c', 'editor.lineHighlightBackground': c.line, 'editor.lineHighlightBorder': '#00000000',
        'editorCursor.foreground': name === 'qf-dark' ? '#3fd0bc' : '#0e8c7d', 'editor.selectionBackground': name === 'qf-dark' ? '#2bb9a633' : '#0e8c7d26',
        'editorWidget.background': name === 'qf-dark' ? '#1b2430' : '#f3f6f9', 'editorHoverWidget.background': name === 'qf-dark' ? '#1b2430' : '#ffffff', 'editorHoverWidget.border': name === 'qf-dark' ? '#2d394a' : '#c6d0db' },
    });
    void hex;
  }
}
on('theme', () => { if (monaco) { defineThemes(); monaco.editor.setTheme(themeName()); } });
export { activate as activateTab };

function defineLanguages() {
  const L = monaco.languages;
  L.register({ id: 'gaussian' });
  L.setMonarchTokensProvider('gaussian', { tokenizer: { root: [
    [/^\s*!.*$/, 'comment'], [/^\s*%\w+/, 'type'], [/^\s*#.*$/, 'keyword'],
    [/^\s*[A-Z][a-z]?(?=\s+-?\d)/, 'tag'], [/-?\d+\.\d*([eE][-+]?\d+)?/, 'number'], [/-?\d+/, 'number'] ] } });
  L.register({ id: 'incar' });
  L.setMonarchTokensProvider('incar', { ignoreCase: true, tokenizer: { root: [
    [/[#!].*$/, 'comment'], [/^\s*[A-Za-z_0-9]+(?=\s*=)/, 'keyword'], [/\.(true|false)\./, 'string'], [/\b(Normal|Fast|Accurate|All|Auto|PE|PS|RP|VeryFast|Damped)\b/, 'string'],
    [/-?\d+(\.\d*)?([eE][-+]?\d+)?/, 'number'], [/\d+\*/, 'number'] ] } });
  L.register({ id: 'vasp' });
  L.setMonarchTokensProvider('vasp', { tokenizer: { root: [[/[#!].*$/, 'comment'], [/^\s*(Direct|Cartesian|Selective dynamics|Gamma|Monkhorst-Pack|Line-mode|Reciprocal)\b/i, 'keyword'], [/\b[TF]\b/, 'string'], [/-?\d+(\.\d*)?([eE][-+]?\d+)?/, 'number'], [/\b[A-Z][a-z]?\b/, 'tag']] } });
  L.register({ id: 'xyz' });
  L.setMonarchTokensProvider('xyz', { tokenizer: { root: [[/^\s*[A-Z][a-z]?\b/, 'tag'], [/-?\d+(\.\d*)?([eE][-+]?\d+)?/, 'number']] } });
  L.register({ id: 'qflog' });
  L.setMonarchTokensProvider('qflog', { tokenizer: { root: [
    [/.*(Error termination|ERROR|Error|error|fatal|FATAL|VERY BAD NEWS|failed|FAILED|SIGSEGV|Killed).*/, 'invalid'],
    [/.*(Normal termination|reached required accuracy|CONVERGED|converged|terminated normally|finished run).*/, 'ok'],
    [/.*(WARNING|Warning|warning).*/, 'warn'], [/SCF Done:.*|free\s+energy\s+TOTEN.*|TOTAL ENERGY.*/, 'keyword'], [/-?\d+\.\d+([eEdD][-+]?\d+)?/, 'number']] } });
  const hover = (docs, upper) => ({ provideHover(model, pos) {
    const w = model.getWordAtPosition(pos); if (!w) return null;
    const key = upper ? w.word.toUpperCase() : w.word.toLowerCase();
    const d = docs[key]; if (!d) return null;
    return { range: new monaco.Range(pos.lineNumber, w.startColumn, pos.lineNumber, w.endColumn), contents: [{ value: `**${upper ? key : w.word}**` }, { value: d }] };
  } });
  L.registerHoverProvider('incar', hover(INCAR_DOCS, true));
  L.registerHoverProvider('gaussian', hover(GAUSSIAN_DOCS, false));
  L.registerCompletionItemProvider('incar', { provideCompletionItems(model, pos) {
    const w = model.getWordUntilPosition(pos);
    const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
    return { suggestions: Object.entries(INCAR_DOCS).map(([k, v]) => ({ label: k, kind: L.CompletionItemKind.Property, insertText: `${k.padEnd(9)} = `, documentation: v, range })) };
  } });
}

export function languageFor(name) {
  const n = basename(name).toLowerCase();
  if (/\.(gjf|com)$/.test(n)) return 'gaussian';
  if (n === 'incar') return 'incar';
  if (/^(kpoints|poscar|contcar)/.test(n) || /\.vasp$/.test(n)) return 'vasp';
  if (/\.xyz$/.test(n)) return 'xyz';
  if (/\.(log|out|err)$/.test(n) || /^(outcar|oszicar)/.test(n)) return 'qflog';
  if (/\.(sh|slurm|pbs|lsf|bash)$/.test(n) || n === '.bashrc') return 'shell';
  if (/\.py$/.test(n)) return 'python';
  if (/\.md$/.test(n)) return 'markdown';
  if (/\.(yml|yaml)$/.test(n)) return 'yaml';
  return 'plaintext';
}
const RESULT_KINDS = new Set(['gaussian-log', 'outcar', 'oszicar', 'vasp-stdout', 'xtb-out', 'crest-out', 'multiwfn-out', 'doscar']);

// ---------- 标签页 ----------
const tabKey = (path, remote) => (remote ? `${remote}::${path}` : path);
export function findTab(path, remote = null, kind = null) { return state.tabs.find(t => t.key === tabKey(path, remote) && (!kind || t.kind === kind)); }
export const activeTab = () => state.tabs.find(t => t.id === state.active) || null;

export async function openFile(path, { remote = null, as = null, tail = false, line = null } = {}) {
  const name = basename(path);
  if (/^POTCAR/i.test(name)) { toast('POTCAR 受 VASP 许可保护，本软件不打开、不显示其内容', 'warn'); return null; }
  if (/\.(cub|cube)$/i.test(name) && !remote) { const { openCube } = await import('./cubeview.js'); openCube(path); return null; }
  if (/\.(fchk|fch)$/i.test(name) && !remote) return openFchk(path);
  if (/\.(fchk|chk|wfn|wfx|cub|cube|rwf|pdf|png|jpg|zip|gz|tar)$/i.test(name) || /^(WAVECAR|CHGCAR|CHG|vaspout\.h5)$/i.test(name)) {
    if (!remote) { const ok = await confirmDialog('二进制或大文件', `${name} 不适合用文本编辑器打开，要用系统默认程序打开吗？`); if (ok) api.app.openPath(path); }
    else toast(`${name} 是二进制或大文件，请下载后用专门的程序查看`, 'warn');
    return null;
  }
  let tab = findTab(path, remote, as === 'text' ? 'text' : null);
  if (tab && (!as || tab.kind === as)) { activate(tab.id); if (line) revealLine(line); return tab; }
  let res;
  try { res = remote ? await api.ssh.read(remote, path, { maxBytes: 6 * 1024 * 1024, tail: tail || true }) : await api.fs.read(path, { maxBytes: 12 * 1024 * 1024, tail: true }); }
  catch (e) { toast('打开失败：' + e.message, 'error'); return null; }
  if (res.binary) { toast(`${name} 看起来是二进制文件，不能用文本打开`, 'warn'); return null; }
  const kind = detectKind(name, res.text.slice(0, 30000));
  let viewKind = as || (RESULT_KINDS.has(kind) ? 'result' : STRUCTURE_KINDS.has(kind) && kind !== 'gaussian-log' ? 'structure' : 'text');
  const model = monaco.editor.createModel(res.text, languageFor(name));
  tab = { id: ++seq, key: tabKey(res.path || path, remote), path: res.path || path, remote, title: name, kind: viewKind, model, savedVersion: model.getAlternativeVersionId(),
    truncated: res.truncated, fileKind: kind, dirty: false };
  if (res.truncated) tab.readOnly = true;
  model.onDidChangeContent(() => { tab.dirty = model.getAlternativeVersionId() !== tab.savedVersion; renderTabs(); onContentChange(tab); });
  state.tabs.push(tab);
  activate(tab.id);
  if (res.truncated) toast(`${name} 较大（${(res.size / 1048576).toFixed(1)} MB），只载入了末尾部分，已设为只读`, 'warn');
  if (line) revealLine(line);
  return tab;
}
export function openUntitled(name, text, { kind = null, dir = null } = {}) {
  const model = monaco.editor.createModel(text, languageFor(name));
  const path = dir ? (dir.replace(/[\\/]+$/, '') + (dir.includes('\\') ? '\\' : '/') + name) : name;
  const tab = { id: ++seq, key: 'untitled:' + seq, path, remote: null, title: name, untitled: !dir, kind: kind || 'text', model, savedVersion: -1, dirty: true, fileKind: detectKind(name, text) };
  model.onDidChangeContent(() => { tab.dirty = true; renderTabs(); onContentChange(tab); });
  state.tabs.push(tab); activate(tab.id);
  return tab;
}
function revealLine(n) { setTimeout(() => { editor.revealLineInCenter(n); editor.setPosition({ lineNumber: n, column: 1 }); editor.focus(); }, 50); }

export function activate(id) {
  state.active = id;
  const tab = activeTab();
  renderTabs();
  showView(tab);
  emit('active-tab', tab);
}
function showView(tab) {
  for (const v of ['#welcome', '#struct-view', '#text-view', '#result-view']) $(v).classList.add('hidden');
  renderStrip(tab);
  if (!tab) { $('#welcome').classList.remove('hidden'); emit('view', null); return; }
  const host = $('#monaco-host'), dhost = $('#diff-host');
  if (tab.kind === 'result') { $('#result-view').classList.remove('hidden'); renderResult(tab); emit('view', tab); return; }
  const slot = tab.kind === 'structure' ? $('#struct-editor-slot') : $('#text-editor-slot');
  let bar = slot.querySelector('.pend-bar');
  if (!bar) { bar = h('div', { class: 'pend-bar hidden' }); slot.prepend(bar); }
  if (host.parentElement !== slot) slot.append(host);
  if (dhost.parentElement !== slot) slot.append(dhost);
  for (const other of [$('#struct-editor-slot'), $('#text-editor-slot')]) if (other !== slot) other.querySelector('.pend-bar')?.classList.add('hidden');
  $(tab.kind === 'structure' ? '#struct-view' : '#text-view').classList.remove('hidden');
  if (tab.kind === 'text') renderBanner(tab);
  editor.setModel(tab.model);
  editor.updateOptions({ readOnly: !!tab.readOnly });
  if (tab.pending) {
    host.style.display = 'none'; dhost.style.display = 'block'; dhost.style.flex = '1';
    const d = diffEditor();
    d.setModel({ original: tab.model, modified: tab.pending.model });
    renderPendBar(tab, bar);
    setTimeout(() => d.layout(), 0);
  } else {
    dhost.style.display = 'none'; host.style.display = 'block'; host.style.flex = '1';
    bar.classList.add('hidden');
    editor.layout();
  }
  if (tab.kind === 'structure') { updateStructure(tab, false); setTimeout(resizeViewer, 30); }
  runValidation(tab);
  emit('view', tab);
}

// ---------- 编辑区操作条 ----------
const PARAM_KINDS = (t) => /\.(gjf|com)$/i.test(t.title) || /^INCAR$/i.test(t.title) || /^KPOINTS$/i.test(t.title) || /\.(sh|lsf|slurm|pbs|bsub)$/i.test(t.title);
export const supportsParams = (t) => !!t && t.kind !== 'result' && PARAM_KINDS(t);
export const supportsStruct = (t) => !!t && t.kind === 'structure' && canRewrite(t.title, t.model.getValue().slice(0, 2000));
function renderStrip(tab) {
  const st = $('#edit-strip');
  if (!tab || tab.kind === 'result') { st.classList.add('hidden'); return; }
  st.classList.remove('hidden'); st.innerHTML = '';
  const insp = state.inspector || {};
  const B = (ic, label, title, fn, on = null) => h('button', { class: 'btn sm ghost' + (on === null ? '' : ' insp') + (on ? ' on' : ''), title, onclick: fn }, icon(ic), label);
  st.append(h('span', { class: 'path', title: tab.path + '\n拖到右侧 AI 对话框可引用这个文件', draggable: !tab.untitled, ondragstart: (e) => { e.dataTransfer.setData('text/qf-tab', JSON.stringify({ path: tab.path, remote: tab.remote, untitled: !!tab.untitled, title: tab.title })); e.dataTransfer.effectAllowed = 'copy'; } }, (tab.remote ? `远程 · ${tab.path}` : state.root && tab.path.startsWith(state.root) ? relPath(state.root, tab.path) : tab.path) + (tab.readOnly ? '（只读）' : '')));
  if (supportsParams(tab)) st.append(B('sliders', '参数', '用表单修改这个文件，改动以红绿对比显示，确认后才写入', () => emit('inspector', { tab: 'params', toggle: true }), !!(insp.open && insp.tab === 'params')));
  if (supportsStruct(tab)) st.append(B('atom', '结构编辑', '原子列表：删除、替换、加原子、改键长、平移…', () => emit('inspector', { tab: 'struct', toggle: true }), !!(insp.open && insp.tab === 'struct')));
  if (!tab.readOnly) st.append(B('sparkle', 'AI 修改', '告诉 AI 怎么改这个文件（Ctrl+K），结果以红绿对比显示', () => inlineEditPrompt()));
  st.append(B('validate', '校验', '检查输入文件（F7）', () => emit('validate-cmd')));
  if (/\.(gjf|com|sh|inp|xyz|vasp|slurm|pbs|lsf)$|^(INCAR|KPOINTS|POSCAR|CONTCAR)$|mwfn_cmds\.txt$/i.test(tab.title)) st.append(B('sparkle', 'AI 检查', '让 AI 像审稿人一样逐项检查这个输入：关键词重复/冲突、基组与赝势、电荷多重度、任务与关键词是否匹配、资源与计算量；需要修改时以红绿对比给出', () => aiReview(tab)));
  if (!tab.remote && !tab.untitled && state.root && tab.path.startsWith(state.root) && /\.(gjf|com|sh)$|^(INCAR|KPOINTS|POSCAR)$|mwfn_cmds\.txt$/i.test(tab.title))
    st.append(B('play', '提交', '把这个文件所在的计算目录提交到超算（会先显示提交确认）', () => emit('submit-dir', tab.path.replace(/[\\/][^\\/]*$/, ''))));
}
on('inspector-state', () => renderStrip(activeTab()));
// AI 检查：先跑本地校验，把结果一起交给 AI，请它逐项审查并在需要时用 edit_file 给出修改
async function aiReview(tab) {
  await runValidation(tab);
  const ref = tab.remote ? `@remote:${tab.path}` : tab.untitled ? tab.title : '@' + (/[\s"]/.test(relPath(state.root, tab.path)) ? `"${relPath(state.root, tab.path)}"` : relPath(state.root, tab.path));
  const loc = (state.problems || []).map(i => `- [${i.level}] ${i.msg}${i.fix ? '（建议：' + i.fix + '）' : ''}`).join('\n') || '- 本地校验没有发现问题';
  emit('ask-ai', { text: `请像严格的审稿人一样检查这个计算输入 ${ref}，逐项检查：
1. 路由行 / 关键词：有没有重复、冲突、拼写错误，任务类型与关键词是否匹配（TS 需要 CalcFC 与 Freq，扫描需要 ModRedundant 段等）
2. 方法与基组：是否覆盖所有元素（镧系、过渡金属是否需要赝势 / GenECP），色散与泛函是否重复
3. 电荷与多重度：与体系（金属价态、自由基、离子）是否一致
4. 溶剂模型、收敛与格点设置是否合理
5. 资源与计算量：核数、内存、时长与体系大小是否匹配，基组是否过大
本地校验结果：
${loc}
请先给出结论（能否直接提交），再用表格列出问题、严重程度和修改建议；需要修改时调用 edit_file 给出修改后的完整文件（我会在红绿对比中确认）。`, display: `AI 检查 ${tab.title}` });
}

// ---------- 待确认的修改：编辑区内红绿对比，接受后写入（可 Ctrl+Z 撤销）----------
let diffEd = null;
function diffEditor() {
  if (diffEd) return diffEd;
  diffEd = monaco.editor.createDiffEditor($('#diff-host'), { theme: themeName(), automaticLayout: true, readOnly: true, originalEditable: false, renderSideBySide: false, useInlineViewWhenSpaceIsLimited: false,
    minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: state.settings?.ui?.fontSize || 13.5, lineHeight: 21, fontFamily: '"IBM Plex Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
    ignoreTrimWhitespace: false, renderIndicators: true, renderMarginRevertIcon: false, hideUnchangedRegions: { enabled: false } });
  return diffEd;
}
export function lineDiff(a, b) {
  const A = String(a).split('\n'), B = String(b).split('\n');
  const cnt = new Map(); A.forEach(l => cnt.set(l, (cnt.get(l) || 0) + 1));
  let add = 0; for (const l of B) { const c = cnt.get(l) || 0; if (c) cnt.set(l, c - 1); else add++; }
  let del = 0; for (const c of cnt.values()) del += c;
  return { add, del };
}
function renderPendBar(tab, bar) {
  const p = tab.pending;
  bar.className = 'pend-bar' + (p.by === 'ai' ? ' ai' : '');
  bar.innerHTML = '';
  const d = lineDiff(tab.model.getValue(), p.text);
  const label = `${p.by === 'ai' ? 'AI 建议' : '待确认'}：${p.title || '修改'}`;
  bar.title = `${label}\n红色为删除、绿色为新增；点“${tab.untitled ? '接受' : '接受并保存'}”才写入文件，点“放弃”恢复原样`;
  bar.append(h('span', { class: 't' }, label), h('span', { class: 'cnt' }, h('span', { class: 'add' }, `+${d.add}`), ' ', h('span', { class: 'del' }, `−${d.del}`)),
    h('button', { class: 'btn sm', onclick: () => rejectPending(tab) }, icon('x'), '放弃'),
    h('button', { class: 'btn sm primary', onclick: () => acceptPending(tab) }, icon('check'), tab.untitled ? '接受' : '接受并保存'));
}
// text 与当前内容相同时清除待确认状态
// checked：内容已经通过写入前检查（或用户已确认），接受时不再重复检查
export function setPending(tab, text, { title = '', by = 'user', source = null, checked = false } = {}) {
  if (!tab) return;
  if (text == null || text === tab.model.getValue()) { clearPending(tab, false); return; }
  if (tab.pending) { tab.pending.model.setValue(text); Object.assign(tab.pending, { text, title: title || tab.pending.title, by, source, checked }); }
  else tab.pending = { text, title, by, source, checked, model: monaco.editor.createModel(text, tab.model.getLanguageId()) };
  if (tab.id === state.active) {
    const slot = tab.kind === 'structure' ? $('#struct-editor-slot') : $('#text-editor-slot');
    if ($('#diff-host').style.display === 'none') showView(tab);
    else { renderPendBar(tab, slot.querySelector('.pend-bar')); if (tab.kind === 'structure') updateStructure(tab, true); }
  }
  emit('pending', tab);
}
export const pendingText = (tab) => (tab?.pending ? tab.pending.text : tab?.model.getValue() ?? '');
function clearPending(tab, resolved) {
  const p = tab.pending; if (!p) return;
  tab.pending = null;
  if (diffEd && diffEd.getModel()?.modified === p.model) diffEd.setModel(null);
  p.model.dispose();
  p.resolve?.(resolved);
  if (tab.id === state.active) showView(tab);
  emit('pending', tab);
}
export async function acceptPending(tab) {
  const p = tab.pending; if (!p) return false;
  // 写入前检查：参数面板 / AI 的修改不能引入新的错误（原来就有的错误不拦，仍显示在“问题”面板）
  const { gateFiles, checkable } = await import('./gate.js');
  if (checkable(tab.title) && !p.checked) {
    const g = await gateFiles({ [tab.title]: p.text }, { action: tab.untitled ? '应用' : '保存', baseline: { [tab.title]: tab.model.getValue() } });
    if (!g.ok || tab.pending !== p) return false;
    if (g.changed.length) p.text = g.files[tab.title];
  }
  tab.model.pushEditOperations([], [{ range: tab.model.getFullModelRange(), text: p.text }], () => null);
  clearPending(tab, true);
  if (!tab.untitled) await saveTab(tab, { quiet: true });
  toast(`已${tab.untitled ? '应用' : '应用并保存'}修改（Ctrl+Z 可撤销）`, 'ok', 2200);
  if (state.root && !tab.remote && !tab.untitled) api.provenance.append(state.root, { action: p.by === 'ai' ? 'ai-edit' : 'form-edit', by: p.by, file: relPath(state.root, tab.path), change: p.title || '' }).catch(() => {});
  return true;
}
export function rejectPending(tab) { clearPending(tab, false); }
// AI 或其他来源提出修改：在编辑区显示红绿对比，等待用户接受或放弃
export function reviewChange(tab, text, { title = '', by = 'ai', checked = false } = {}) {
  return new Promise((resolve) => {
    if (tab.pending?.resolve) { const old = tab.pending.resolve; tab.pending.resolve = null; old(false); }
    if (text === tab.model.getValue()) { resolve(true); return; }
    setPending(tab, text, { title, by, checked });
    tab.pending.resolve = resolve;
    if (state.active !== tab.id) activate(tab.id);
  });
}

export function renderTabs() {
  const bar = $('#tabs'); bar.innerHTML = '';
  for (const t of state.tabs) {
    const el = h('div', { class: `tab ${t.id === state.active ? 'on' : ''} ${t.dirty ? 'dirty' : ''}`, title: (t.remote ? `[${t.remote}] ` : '') + t.path + '\n拖到右侧 AI 对话框可引用这个文件', draggable: true,
      ondragstart: (e) => { e.dataTransfer.setData('text/qf-tab', JSON.stringify({ path: t.path, remote: t.remote, untitled: !!t.untitled, title: t.title })); e.dataTransfer.effectAllowed = 'copy'; },
      onclick: () => activate(t.id), onauxclick: (e) => { if (e.button === 1) closeTab(t.id); },
      oncontextmenu: (e) => contextMenu(e, [{ label: '关闭', action: () => closeTab(t.id) }, { label: '关闭其他', action: () => state.tabs.filter(x => x.id !== t.id).forEach(x => closeTab(x.id)) },
        '-', { label: '以文本方式打开', action: () => openFile(t.path, { remote: t.remote, as: 'text' }) }, { label: '复制路径', action: () => navigator.clipboard.writeText(t.path) },
        !t.untitled ? { label: '在 AI 对话中引用', action: () => emit('chat-ref', { path: t.path, remote: !!t.remote }) } : null,
        '-',
        !t.untitled && !t.remote ? { label: '定位文件位置（在左侧资源管理器中打开所在文件夹）', action: async () => { const { reveal } = await import('./explorer.js'); reveal(t.path); } } : null,
        !t.untitled && !t.remote ? { label: '在系统文件夹中显示', action: () => api.app.reveal(t.path) } : null,
        t.remote ? { label: '在远程面板中定位', action: () => emit('remote-reveal', { path: t.path, sid: t.remote }) } : null]) },
    t.kind === 'result' ? icon('chart') : t.kind === 'structure' ? icon('atom') : icon('file'),
    t.remote ? h('span', { class: 'remote-mark' }, '远程') : null,
    h('span', { class: 't' }, t.title + (t.kind === 'result' ? ' · 结果' : '')),
    h('span', { class: 'x', onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }, t.dirty ? '' : '×'));
    bar.append(el);
  }
}
export async function closeTab(id) {
  const t = state.tabs.find(x => x.id === id); if (!t) return;
  if (t.dirty && t.kind !== 'result' && !t.untitledDiscard) {
    const ok = await confirmDialog('未保存的修改', `${t.title} 有未保存的修改，确定关闭并放弃修改吗？`, { ok: '放弃修改', danger: true });
    if (!ok) return;
  }
  setFollow(t, false);
  if (t.pending) clearPending(t, false);
  const others = state.tabs.filter(x => x.id !== id && x.model === t.model);
  if (!others.length) t.model.dispose();
  state.tabs = state.tabs.filter(x => x.id !== id);
  if (state.active === id) { const n = state.tabs[state.tabs.length - 1]; state.active = n?.id ?? null; showView(n); emit('active-tab', n || null); }
  renderTabs();
}
export async function saveActive() { const t = activeTab(); if (t) return saveTab(t); }
export async function saveTab(t, { quiet = false } = {}) {
  if (!t || t.kind === 'result') return;
  if (t.readOnly) { toast('文件只载入了部分内容（只读），不能保存', 'warn'); return; }
  try {
    if (t.untitled) {
      const p = await api.dialog.saveFile(state.root ? state.root + '/' + t.title : t.title);
      if (!p) return; t.path = p; t.key = p; t.title = basename(p); t.untitled = false;
    }
    if (t.remote) await api.ssh.write(t.remote, t.path, t.model.getValue()); else await api.fs.write(t.path, t.model.getValue());
    t.savedVersion = t.model.getAlternativeVersionId(); t.dirty = false; renderTabs();
    if (!quiet) toast(`已保存 ${t.title}${t.remote ? '（远程）' : ''}`, 'ok', 1800);
    emit('saved', t);
  } catch (e) { toast('保存失败：' + e.message, 'error'); }
}
export function markSaved(tab) { tab.savedVersion = tab.model.getAlternativeVersionId(); tab.dirty = false; renderTabs(); }
export function getText(tab = activeTab()) { return tab?.model?.getValue() ?? ''; }
export function setText(tab, text) { tab.model.pushEditOperations([], [{ range: tab.model.getFullModelRange(), text }], () => null); if (editor?.getModel() === tab.model) { editor.setPosition({ lineNumber: 1, column: 1 }); editor.setScrollLeft(0); } }

// ---------- 内容变化：结构刷新 + 校验 ----------
const onContentChange = debounce((tab) => { if (tab.id !== state.active) return; if (tab.kind === 'structure') updateStructure(tab, true); runValidation(tab); emit('content', tab); }, 500);
function updateStructure(tab, keep) {
  try {
    const text = pendingText(tab);
    if (tab.fileKind === 'xyz' || /\.(xyz|trj)$/i.test(tab.title)) {
      const fr = parseXYZ(text, { allFrames: true });
      if (fr.length > 1) {
        // CREST 构象文件第二行通常是能量（Eh），换算成相对能量 kcal/mol
        const e = fr.map(f => parseFloat((f.title || '').trim().split(/\s+/)[0]));
        const en = e.every(Number.isFinite) ? e.map(v => (v - Math.min(...e)) * 627.5095) : null;
        tab.structure = fr[0]; showFrames(fr, { keepView: keep, energies: en }); return;
      }
    }
    const s = parseStructure(tab.title, text); tab.structure = s; showStructure(s, { keepView: keep });
    setProblemMarks(tab.pending ? [] : (tab.issues || []).filter(i => i.atoms));
  }
  catch (e) { $('#viewer-info').textContent = '结构解析失败：' + e.message; }
}
export async function runValidation(tab = activeTab()) {
  if (!tab || tab.kind === 'result') { setProblems([], tab); return; }
  const text = tab.model.getValue();
  const k = tab.fileKind === 'text' ? detectKind(tab.title, text) : tab.fileKind;
  let issues = [];
  try {
    if (k === 'gjf') issues = validateGaussianInput(text, inputCheckOpts());
    else if (['incar', 'kpoints', 'poscar'].includes(k)) {
      let sib = {};
      if (!tab.remote && !tab.untitled) { try { sib = await api.fs.siblings(tab.path, ['INCAR', 'KPOINTS', 'POSCAR']); } catch { /* */ } }
      for (const other of state.tabs) if (other !== tab && !other.remote && dirOf(other.path) === dirOf(tab.path) && ['INCAR', 'KPOINTS', 'POSCAR'].includes(other.title)) sib[other.title] = other.model.getValue();
      sib[k.toUpperCase()] = text;
      issues = validateVaspInputs(sib, { cores: inputCheckOpts().coresPerNode ? inputCheckOpts().coresPerNode * (mergeProfile(profileOf()).nodes || 1) : null })
        .filter(i => !i.file || i.file === k.toUpperCase() || (k === 'incar' && i.file === 'POSCAR' && /MAGMOM|LDAU/.test(i.msg)));
    }
  } catch (e) { issues = [{ level: 'error', msg: '校验出错：' + e.message }]; }
  const markers = [], decos = [];
  for (const i of issues) {
    const lines = i.lines?.length ? i.lines : [i.line || findLine(text, i.msg) || 1];
    lines.forEach((ln, k) => {
      if (ln > tab.model.getLineCount()) return;
      markers.push({ severity: i.level === 'error' ? 8 : i.level === 'warning' ? 4 : 2, message: i.msg + (i.fix ? `\n建议：${i.fix}` : ''), startLineNumber: ln, endLineNumber: ln, startColumn: 1, endColumn: tab.model.getLineMaxColumn(ln) });
      if (i.level === 'info') return;
      let short = i.msg;
      if (i.kind === 'close-contact' && i.atoms) { const other = i.atoms[1 - k]; const d = i.msg.match(/([\d.]+) Å/)?.[1]; short = `与原子 ${other + 1} 只相距 ${d} Å${+d < 0.35 ? '（几乎重合）' : '（过近）'}`; }
      if (short.length > 60) short = short.slice(0, 58) + '…';
      const col = tab.model.getLineMaxColumn(ln);
      decos.push({ range: new monaco.Range(ln, col, ln, col), options: { showIfCollapsed: true, after: { content: `    ← ${short}`, inlineClassName: i.level === 'error' ? 'qf-lens' : 'qf-lens-warn' } } });
      if (i.level === 'error') decos.push({ range: new monaco.Range(ln, 1, ln, 1), options: { isWholeLine: true, className: 'qf-line-err' } });
    });
  }
  monaco.editor.setModelMarkers(tab.model, 'qf', markers);
  tab.lensIds = tab.model.deltaDecorations(tab.lensIds || [], state.settings?.ui?.lens === false ? [] : decos);
  tab.issues = issues;
  if (tab.kind === 'structure' && !tab.pending) setProblemMarks(issues.filter(i => i.atoms));
  setProblems(issues.map(i => ({ ...i, line: i.line || findLine(text, i.msg) })), tab);
}
const dirOf = (p) => p.replace(/[\\/][^\\/]*$/, '');
function findLine(text, msg) {
  const lines0 = text.split('\n');
  // Gaussian：按内容定位到 Link0 / 路由 / 电荷多重度 / 坐标行
  if (/^\s*(%|#)/m.test(text) && !/^\s*[A-Z_]+\s*=/m.test(text)) {
    const route = lines0.findIndex(l => /^\s*#/.test(l));
    const cm = lines0.findIndex((l, i) => i > route && /^\s*-?\d+\s+\d+(\s+-?\d+\s+\d+)*\s*$/.test(l));
    if (/%mem|内存/.test(msg)) { const i = lines0.findIndex(l => /^\s*%mem/i.test(l)); if (i >= 0) return i + 1; }
    if (/%nproc|核数|CPU/.test(msg)) { const i = lines0.findIndex(l => /^\s*%nproc/i.test(l)); if (i >= 0) return i + 1; }
    if (/%chk|chk/.test(msg)) { const i = lines0.findIndex(l => /^\s*%chk/i.test(l)); if (i >= 0) return i + 1; }
    if (/多重度|电荷|电子数|自旋/.test(msg) && cm >= 0) return cm + 1;
    if (/接触|距离|原子|坐标/.test(msg) && cm >= 0) { const m2 = msg.match(/(\d+)\D+(\d+)/); return cm + 1 + (m2 ? +m2[1] : 1); }
    if (/空行|结尾/.test(msg)) return lines0.length;
    if (route >= 0 && /基组|泛函|关键词|路由|色散|Dispersion|Opt|Freq|TS|ModRedundant|Geom|SCRF|TD/i.test(msg)) return route + 1;
  }
  const m = msg.match(/\b([A-Z]{3,}[A-Z_0-9]*)\b/);
  if (!m) return null;
  const lines = text.split('\n');
  const i = lines.findIndex(l => new RegExp('^\\s*' + m[1] + '\\b', 'i').test(l));
  return i >= 0 ? i + 1 : null;
}
function setProblems(list, tab) { state.problems = list; emit('problems', { list, tab }); }

// ---------- 结果视图 ----------
const SIB = ['OUTCAR', 'OSZICAR', 'INCAR', 'POSCAR', 'vasp.out', 'crest.energies', 'crest_conformers.xyz', 'crest_best.xyz', 'xtbopt.xyz', 'grow/cluster.xyz', 'ensemble/crest_best.xyz'];
async function siblingsFor(tab) {
  if (tab.remote) {
    const dir = tab.path.replace(/\/[^/]*$/, '');
    const out = {};
    await Promise.all(SIB.filter(n => n !== tab.title).map(async n => { try { const r = await api.ssh.read(tab.remote, dir + '/' + n, { maxBytes: 4 * 1048576, tail: true }); out[n] = r.text; } catch { /* */ } }));
    return out;
  }
  try { return await api.fs.siblings(tab.path, SIB.filter(n => n !== tab.title)); } catch { return {}; }
}
export async function renderResult(tab, refresh = false) {
  const v = $('#result-view');
  if (refresh) {
    try { const r = tab.remote ? await api.ssh.read(tab.remote, tab.path, { maxBytes: 6 * 1048576, tail: true }) : await api.fs.read(tab.path, { maxBytes: 12 * 1048576, tail: true }); tab.model.setValue(r.text); }
    catch (e) { toast('刷新失败：' + e.message, 'error'); }
  }
  const keep = refresh ? v.scrollTop : 0;
  v.innerHTML = '';
  v.append(h('div', { class: 'res-wrap' }, h('div', { class: 'res-hero loading' }, h('div', { class: 'rh-top' }, h('div', { class: 'rh-icon' }, icon('chart')), h('div', { class: 'rh-title' }, h('div', { class: 'rh-kicker' }, '结果分析'), h('h2', {}, tab.title)), h('span', { class: 'rh-status run' }, '分析中…')))));
  const sib = await siblingsFor(tab);
  const a = analyzeFile(tab.title, tab.model.getValue(), sib);
  tab.analysis = a;
  const ref = `@${tab.remote ? 'remote:' + tab.path : relPath(state.root, tab.path)}`;
  const where = tab.remote ? `远程 · ${tab.path}` : (relPath(state.root, tab.path) || tab.path);
  const B = (ic, label, fn, cls = '', title = '') => h('button', { class: 'btn sm ' + cls, onclick: fn, title }, icon(ic), label);
  const acts = [
    B('refresh', '刷新', () => renderResult(tab, true)),
    B('file', '查看原文', () => openFile(tab.path, { remote: tab.remote, as: 'text' })),
    a.structure && !(a.parsed?.qcg && sib['grow/cluster.xyz']) ? B('atom', '打开最终结构', () => openStructureFrom(a.structure, tab)) : null,
    a.kind === 'gaussian-log' ? B('play', '优化轨迹', () => openTrajectory(tab)) : null,
 a.kind === 'crest-out' && a.parsed?.qcg && sib['grow/cluster.xyz'] ? B('atom', '打开团簇结构', () => openUntitled('qcg_cluster.xyz', sib['grow/cluster.xyz'], { kind: 'structure', dir: tab.remote ? null : dirOf(tab.path) }), '', 'grow/cluster.xyz：溶质 + 逐个长出来的显式溶剂分子') : null,
    a.kind === 'crest-out' && a.parsed?.qcg && sib['ensemble/crest_best.xyz'] ? B('atom', '最低能量团簇', () => openUntitled('qcg_best.xyz', sib['ensemble/crest_best.xyz'], { kind: 'structure', dir: tab.remote ? null : dirOf(tab.path) })) : null,
    a.kind === 'crest-out' && !a.parsed?.qcg && sib['crest_best.xyz'] ? B('atom', '最低构象', () => openUntitled('crest_best.xyz', sib['crest_best.xyz'], { kind: 'structure', dir: tab.remote ? null : dirOf(tab.path) })) : null,
    a.kind === 'crest-out' && sib['crest_conformers.xyz'] ? B('play', '浏览构象', () => openUntitled('crest_conformers.xyz', sib['crest_conformers.xyz'], { kind: 'structure', dir: tab.remote ? null : dirOf(tab.path) })) : null,
    a.structure && !tab.remote ? B('flask', '用此结构新建计算', () => newCalcFrom(tab, a), '', '把最终结构带入“新建计算”向导') : null,
    a.kind === 'gaussian-log' ? B('sparkle', 'Multiwfn 波函数分析', () => emit('new-calc', { software: 'multiwfn', fromLog: { path: tab.path, remote: tab.remote || null, title: tab.title, text: tab.model.getValue() } }), 'mwfn', '新建 Multiwfn 计算：自动定位同名 .fchk / .chk，并显示这个结构') : null,
    h('span', { class: 'grow' }),
    B('sparkle', '让 AI 解读', () => emit('ask-ai', { text: `请解读这个计算结果，指出问题并给出下一步建议：${ref}`, analysis: a }), 'primary'),
  ].filter(Boolean);
  const metrics = (a.metrics || []).map(m => h('div', { class: 'rh-m ' + (m.tone || '') }, h('div', { class: 'l' }, m.label), h('div', { class: 'v' }, m.value), m.unit ? h('div', { class: 'u' }, m.unit) : null));
  const swCls = a.software ? ' sw-' + a.software : '';
  const hero = h('div', { class: 'res-hero tone-' + (a.status?.tone || 'ok') + swCls },
    h('div', { class: 'rh-top' },
      h('div', { class: 'rh-icon' }, icon(a.software === 'vasp' ? 'atom' : a.software === 'multiwfn' ? 'sparkle' : a.software === 'xtb' ? 'flask' : 'chart')),
      h('div', { class: 'rh-title' }, h('div', { class: 'rh-kicker' }, h('span', { class: 'rh-kind' }, a.label || '结果'), h('span', { class: 'rh-path', title: where }, where)), h('h2', { title: tab.title }, tab.title)),
      h('span', { class: 'rh-status ' + (a.status?.tone || 'ok') }, h('i'), a.status?.text || '')),
    a.route ? h('div', { class: 'rh-route mono', title: a.route }, a.route) : null,
    metrics.length ? h('div', { class: 'rh-metrics' }, ...metrics) : null,
    h('div', { class: 'rh-actions' }, ...acts));
  const wrap = h('div', { class: 'res-wrap' }, hero);
  const issues = a.issues || [];
  if (issues.length) {
    const ICON = { error: '✕', warning: '!', info: 'i', ok: '✓' };
    wrap.append(h('section', { class: 'res-sec' }, h('h3', {}, '诊断与建议', h('span', { class: 'cnt' }, String(issues.length))),
      ...issues.map(i => h('div', { class: 'issue ' + (i.level || 'info') }, h('span', { class: 'ic' }, ICON[i.level] || 'i'), h('div', {}, h('div', { class: 't' }, i.title), i.fix ? h('div', { class: 'fix' }, '建议：' + i.fix) : null)))));
  }
  if (a.charts?.length) { const box = h('div', { class: 'charts' }); for (const c of a.charts) box.append(chart(c)); wrap.append(h('section', { class: 'res-sec' }, h('h3', {}, '图表', h('span', { class: 'cnt' }, String(a.charts.length))), box)); }
  const det = h('details', { class: 'res-sec res-sum', open: !a.metrics?.length || !a.charts?.length }, h('summary', {}, '文字摘要'), h('pre', { class: 'summary' }, a.summary || '（没有识别到可解析的内容）'));
  wrap.append(det);
  if (a.kind === 'multiwfn-out' && !tab.remote) wrap.append(await outputFilesSection(tab));
  if (a.kind === 'crest-out' && !(a.parsed?.qcg && !a.parsed.groups?.length)) wrap.append(crestSection(tab, a, sib));
  if (tab.truncated) wrap.append(h('div', { class: 'muted', style: { marginTop: '10px' } }, '注：文件较大，只分析了末尾部分。'));
  v.innerHTML = ''; v.append(wrap);
  v.scrollTop = keep;
}
// CREST 结果：构象表（相对能量、Boltzmann 占比、简并度），每个构象可单独打开或直接建后续 DFT 计算
function crestSection(tab, a, sib) {
  const p = a.parsed || {};
  const frames = p.conformers || [];
  const rows = (p.groups?.length ? p.groups.map(g => ({ n: g.conf, rel: g.rel, pop: g.pop, degen: g.degen })) : (p.energies || []).map((e, i) => ({ n: e.idx || i + 1, rel: e.rel, abs: e.abs })));
  const sec = h('section', { class: 'res-sec crest-sec' }, h('h3', {}, '构象系综', h('span', { class: 'cnt' }, String(rows.length || frames.length || 0))));
  if (!rows.length && !frames.length) { sec.append(h('div', { class: 'muted' }, '没有读到构象列表。CREST 正常结束后，同目录下会有 crest_conformers.xyz 和 crest.energies；作业还在运行时请稍后刷新。')); return sec; }
  const n = Math.max(rows.length, frames.length);
  const dir = tab.remote ? null : dirOf(tab.path);
  const frameText = (i) => { const f = frames[i]; if (!f) return null; return `${f.atoms.length}\nCREST 构象 #${i + 1}${rows[i] ? `  ΔE=${rows[i].rel.toFixed(3)} kcal/mol` : ''}\n` + f.atoms.map(t => `${t.el} ${t.x.toFixed(6)} ${t.y.toFixed(6)} ${t.z.toFixed(6)}`).join('\n') + '\n'; };
  const tbl = h('table', { class: 'crest-tbl' }, h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'ΔE / kcal·mol⁻¹'), h('th', {}, 'Boltzmann 占比'), h('th', {}, '简并'), h('th', {}, ''))));
  const body = h('tbody');
  const maxPop = Math.max(...rows.map(r => r.pop || 0), 1e-9);
  for (let i = 0; i < Math.min(n, 60); i++) {
    const r = rows[i] || { n: i + 1 };
    const txt = frameText(i);
    body.append(h('tr', { class: i === 0 ? 'best' : '' },
      h('td', {}, '#' + r.n, i === 0 ? h('span', { class: 'tag ok', style: { marginLeft: '6px' } }, '最低') : null),
      h('td', { class: 'mono' }, r.rel != null ? r.rel.toFixed(3) : '—'),
      h('td', {}, r.pop != null ? h('div', { class: 'popbar' }, h('i', { style: { width: (100 * r.pop / maxPop).toFixed(1) + '%' } }), h('span', {}, (r.pop * 100).toFixed(1) + '%')) : '—'),
      h('td', {}, r.degen != null ? '×' + r.degen : '—'),
      h('td', { class: 'act' }, txt ? h('button', { class: 'btn sm', 'data-k': 'crest-open', onclick: () => openUntitled(`crest_conf${String(i + 1).padStart(2, '0')}.xyz`, txt, { kind: 'structure', dir }) }, icon('atom'), '打开') : null,
        txt && !tab.remote ? h('button', { class: 'btn sm', onclick: () => emit('new-calc', { structureText: txt, structureName: `crest_conf${String(i + 1).padStart(2, '0')}.xyz`, dir }) }, icon('flask'), 'DFT 优化…') : null)));
  }
  tbl.append(body);
  sec.append(tbl);
  if (!frames.length) sec.append(h('div', { class: 'muted', style: { marginTop: '6px' } }, tab.remote ? '构象坐标在超算的 crest_conformers.xyz 里；下载结果后可以逐个打开。' : '同目录下没有找到 crest_conformers.xyz，只能显示能量。'));
  if (p.freeEnergy != null) sec.append(h('div', { class: 'muted', style: { marginTop: '6px', fontSize: '12px' } }, `构象熵对自由能的贡献 G_conf = ${p.freeEnergy} kcal/mol（T = ${p.temperature || 298.15} K）。做 DFT 时，占比 > 5% 的构象一般都值得算。`));
  return sec;
}
// Multiwfn 结果：列出计算目录里生成的文件（cube、图片、文本），可以直接查看等值面或在文件夹中显示
async function outputFilesSection(tab) {
  const dir = dirOf(tab.path);
  const sec = h('section', { class: 'res-sec' }, h('h3', {}, '生成的文件', h('span', { class: 'dim', style: { fontWeight: 400, fontSize: '12px', marginLeft: '8px' } }, relPath(state.root, dir) || dir)));
  let entries = [];
  try { entries = (await api.fs.list(dir)).entries.filter(e => e.type !== 'dir' && !/^(mwfn_cmds\.txt|multiwfn\.out|qf_calc\.json|job\.sh|settings\.ini)$/i.test(e.name)); } catch { /* */ }
  if (!entries.length) { sec.append(h('div', { class: 'muted' }, '这个目录里没有其他输出文件。生成格点数据（cube）的分析会把 .cub / .cube 文件写在这里。')); return sec; }
  const list = h('div', { class: 'out-files' });
  for (const e of entries.sort((x, y) => (y.mtime || 0) - (x.mtime || 0))) {
    const p = e.path;
    const cube = /\.(cub|cube)$/i.test(e.name);
    list.append(h('div', { class: 'of' + (cube ? ' cube' : '') }, h('span', { class: 'n mono', title: p }, e.name), h('span', { class: 'dim' }, e.size != null ? fmtBytes(e.size) : ''),
      cube ? h('button', { class: 'btn sm primary', onclick: () => emit('view-cube', { path: p }) }, icon('eye'), '查看等值面') : h('button', { class: 'btn sm', onclick: () => openFile(p) }, '打开'),
      h('button', { class: 'btn sm', onclick: () => api.app.reveal(p) }, icon('folder'), '在文件夹中显示')));
  }
  sec.append(list);
  return sec;
}
const fmtBytes = (b) => (b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB');
async function newCalcFrom(tab, a) {
  const { writeXYZ, writePOSCAR } = await import('../../core/structure.js');
  const s = a.structure;
  const text = s.lattice ? writePOSCAR(s, { title: tab.title }).text : writeXYZ(s, `final geometry from ${tab.title}`);
  emit('new-calc', { software: s.lattice ? 'vasp' : 'gaussian', structureText: text, structureName: tab.title.replace(/\.[^.]+$/, '') + (s.lattice ? '.vasp' : '_final.xyz'), dir: dirOf(tab.path) });
}
// .fchk：查看其中的结构，或直接新建 Multiwfn 分析
function openFchk(path) {
  const name = basename(path);
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    const m = modal({ title: name, width: 480, onClose: () => fin(null), body: h('div', { style: { lineHeight: 1.7 } }, 'Gaussian 格式化检查点（波函数）文件。要做什么？'),
      footer: [h('button', { class: 'btn', onclick: () => { fin(null); api.app.openPath(path); } }, '用系统程序打开'),
        h('button', { class: 'btn', onclick: async () => {
          fin(null);
          try { const { parseFCHK, writeXYZ } = await import('../../core/structure.js'); const r = await api.fs.read(path, { maxBytes: 200 * 1048576 }); const s = parseFCHK(r.text); resolve(openUntitled(name.replace(/\.[^.]+$/, '') + '_geom.xyz', writeXYZ(s, `geometry from ${name}`), { kind: 'structure', dir: dirOf(path) })); }
          catch (e) { toast('读取结构失败：' + e.message, 'error'); }
        } }, icon('atom'), '查看结构'),
        h('button', { class: 'btn primary', onclick: () => { fin(null); emit('new-calc', { software: 'multiwfn', wfnPath: path }); } }, icon('sparkle'), 'Multiwfn 波函数分析')] });
  });
}
async function openTrajectory(tab) {
  const { writeXYZ } = await import('../../core/structure.js');
  const g = parseGaussianLogGeometries(tab.model.getValue());
  if (!g.length) return toast('日志中没有找到几何结构', 'warn');
  const name = tab.title.replace(/\.[^.]+$/, '') + '_traj.xyz';
  openUntitled(name, g.map((s, i) => writeXYZ(s, `step ${i + 1}`)).join(''), { kind: 'structure', dir: tab.remote ? null : dirOf(tab.path) });
}
async function openStructureFrom(s, tab) {
  const { writeXYZ } = await import('../../core/structure.js');
  const name = tab.title.replace(/\.[^.]+$/, '') + '_final.xyz';
  openUntitled(name, writeXYZ(s, `final geometry from ${tab.title}`), { kind: 'structure', dir: tab.remote ? null : dirOf(tab.path) });
}

// ---------- 改动对比确认（AI 写文件前） ----------
export function confirmDiff({ title, path, original, modified, language }) {
  return new Promise((resolve) => {
    const host = h('div', { style: { height: '60vh', border: '1px solid var(--border)', borderRadius: '6px' } });
    let done = false;
    const fin = (v) => { if (done) return; done = true; diff.dispose(); m.close(); resolve(v); };
    const m = modal({ title, width: '92vw', onClose: () => fin(false),
      body: h('div', {}, h('div', { class: 'muted', style: { marginBottom: '8px' } }, `${path}${original == null ? '（新文件）' : ''} · 左：当前内容　右：AI 建议`), host),
      footer: [h('button', { class: 'btn', onclick: () => fin(false) }, '拒绝'), h('button', { class: 'btn primary', onclick: () => fin(true) }, '接受并写入')] });
    const diff = monaco.editor.createDiffEditor(host, { theme: themeName(), automaticLayout: true, readOnly: true, renderSideBySide: true, minimap: { enabled: false } });
    diff.setModel({ original: monaco.editor.createModel(original ?? '', language), modified: monaco.editor.createModel(modified, language) });
  });
}
export async function inlineEditPrompt() {
  const t = activeTab();
  if (!t || t.kind === 'result') return toast('先打开要修改的文本文件', 'warn');
  if (t.untitled || (!t.remote && (!state.root || !t.path.startsWith(state.root)))) return toast('请先把文件保存到项目文件夹中，再让 AI 修改', 'warn');
  if (t.readOnly) return toast('该文件只载入了部分内容，不能整体修改', 'warn');
  if (/^POTCAR/i.test(t.title)) return;
  const sel = editor.getSelection();
  const { promptDialog } = await import('./ui.js');
  const ins = await promptDialog('AI 修改 ' + t.title + (sel && !sel.isEmpty() ? `（第 ${sel.startLineNumber}-${sel.endLineNumber} 行）` : ''), '告诉 AI 怎么改，例如：“改成 M06-2X/def2-TZVP 并加 SMD 水溶剂”、“ENCUT 提到 520，加 D3 修正”', '', { placeholder: '修改要求…' });
  if (ins && ins.trim()) emit('inline-edit', { tab: t, selection: sel && !sel.isEmpty() ? sel : null, instruction: ins.trim() });
}
// 远程文件横幅：自动刷新（类似 tail -f）、刷新、下载
const followers = new Map();
function renderBanner(tab) {
  const tv = $('#text-view'); tv.style.flexDirection = 'column';
  let b = $('#file-banner');
  if (!b) { b = h('div', { id: 'file-banner', class: 'fbanner' }); tv.prepend(b); }
  if (!tab || (!tab.remote && !tab.truncated)) { b.classList.add('hidden'); return; }
  b.classList.remove('hidden'); b.innerHTML = '';
  const follow = followers.has(tab.id);
  b.append(h('span', { class: 'grow mono' }, tab.remote ? `远程 · ${tab.path}` : tab.path),
    tab.truncated ? h('span', { class: 'warn' }, '只载入末尾（只读）') : null,
    tab.remote ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: follow, onchange: (e) => setFollow(tab, e.target.checked) }), '自动刷新（10 秒）') : null,
    h('button', { class: 'btn sm', onclick: () => reloadTab(tab, true) }, icon('refresh'), '刷新'),
    h('button', { class: 'btn sm', onclick: () => openFile(tab.path, { remote: tab.remote, as: 'result' }) }, icon('chart'), '分析'));
}
async function reloadTab(tab, manual = false) {
  if (tab.dirty) { if (manual) toast('有未保存的修改，先保存或撤销', 'warn'); return; }
  try {
    const r = tab.remote ? await api.ssh.read(tab.remote, tab.path, { maxBytes: 6 * 1048576, tail: true }) : await api.fs.read(tab.path, { maxBytes: 12 * 1048576, tail: true });
    if (r.text === tab.model.getValue()) return;
    const atEnd = editor.getModel() === tab.model && editor.getVisibleRanges().some(rg => rg.endLineNumber >= tab.model.getLineCount() - 2);
    tab.model.setValue(r.text); tab.savedVersion = tab.model.getAlternativeVersionId(); tab.dirty = false; tab.truncated = r.truncated; renderTabs();
    if (atEnd || manual) editor.revealLine(tab.model.getLineCount());
  } catch (e) { if (manual) toast('刷新失败：' + e.message, 'error'); }
}
function setFollow(tab, on) {
  clearInterval(followers.get(tab.id)); followers.delete(tab.id);
  if (on) { followers.set(tab.id, setInterval(() => { if (!state.tabs.includes(tab)) return setFollow(tab, false); reloadTab(tab); }, 10000)); reloadTab(tab); }
}
// 3D 视窗点击原子 → 编辑器跳到对应坐标行
export function revealAtom(idx) {
  const t = activeTab(); if (!t || t.kind !== 'structure' || t.pending) return;
  const lines = t.model.getLinesContent();
  let base = null;
  if (t.fileKind === 'xyz') base = 2;
  else if (t.fileKind === 'gjf') { const r = lines.findIndex(l => /^\s*#/.test(l)); const cm = lines.findIndex((l, i) => i > r && /^\s*-?\d+\s+\d+(\s+-?\d+\s+\d+)*\s*$/.test(l)); if (cm >= 0) base = cm + 1; }
  else if (t.fileKind === 'poscar') { const d = lines.findIndex((l, i) => i >= 6 && /^\s*[DdCcKk]/.test(l) && !/^\s*S/i.test(l)); if (d >= 0) base = d + 1; }
  if (base == null) return;
  const ln = base + idx + 1;
  if (ln > lines.length) return;
  editor.revealLineInCenter(ln);
  editor.setSelection({ startLineNumber: ln, startColumn: 1, endLineNumber: ln, endColumn: lines[ln - 1].length + 1 });
}
// 磁盘上的文件被外部（向导、AI、下载、其他程序）修改后，自动刷新未修改的标签页
const syncOpenTabs = debounce(async () => {
  for (const t of state.tabs) {
    if (t.remote || t.untitled || t.dirty || t.kind === 'result' || t.truncated) continue;
    try { const r = await api.fs.read(t.path, { maxBytes: 12 * 1048576 }); if (!r.truncated && r.text !== t.model.getValue()) { t.model.setValue(r.text); markSaved(t); if (t.id === state.active) { if (t.kind === 'structure') updateStructure(t, true); runValidation(t); } } } catch { /* 文件可能已删除 */ }
  }
}, 300);
on('fs-changed', syncOpenTabs);
export function layoutEditor() { editor?.layout(); }
export function getEditor() { return editor; }
export function welcome(html) { $('#welcome').innerHTML = ''; $('#welcome').append(html); }
void esc; void log; void on; void initViewer;
