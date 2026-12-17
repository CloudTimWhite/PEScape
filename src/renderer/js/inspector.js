// 右侧检查器（编辑区右边一栏）：
//   参数：gjf / INCAR / KPOINTS / 作业脚本的表单。每次改动都在编辑区以红绿对比显示，点“接受并保存”才写入文件
//   结构：原子列表（与 3D 视窗联动选择）+ 删除、替换、加原子、键长、平移、固定、真空/盒子、扩胞、电荷多重度
import { h, $, icon, basename, dirname, joinPath, relPath, debounce } from './dom.js';
import { state, api, emit, on, profileOf, potcarMap } from './state.js';
import { toast, select, promptDialog, dragGutter, combo } from './ui.js';
import { activeTab, setPending, pendingText, supportsParams, supportsStruct, acceptPending, rejectPending, layoutEditor, lineDiff } from './editor.js';
import { setPicked, onViewerAction, resize as resizeViewer } from './viewer.js';
import { gjfParams, patchGjf, incarGet, incarSet, kpointsRead, kpointsMesh, rewriteStructureFile, gjfConstraints, addGjfConstraint, removeGjfConstraint } from '../../core/inputedit.js';
import { readJobScript, patchJobScript, retargetScript, submitCommand } from '../../core/scheduler.js';
import { JOB_TYPES } from '../../core/gaussian.js';
import { GAUSSIAN_METHODS, GAUSSIAN_BASIS, GAUSSIAN_SOLVENTS, GAUSSIAN_DISPERSION, GAUSSIAN_SOLVENT_MODELS, methodInfo, VASP_FUNCTIONALS, VASP_FUNCTIONAL_TAGS, vaspFunctionalOf, vaspFunctionalOptions, VASP_IVDW } from '../../core/catalog.js';
import { autoKmesh, ldauTags, aimdPlan, compactList } from '../../core/vasp.js';
import { systemOf, defaultKspacing } from '../../core/system.js';
import { initialMagnetism } from '../../core/spin.js';
import { parseStructure, formula, latticeParams, electronCount, closeContacts, parsePOSCAR } from '../../core/structure.js';
import { applyEdits } from '../../core/molecule.js';
import { setBond, setAngle, setDihedral, measureBond, measureAngle, measureDihedral, fragmentOf, mirror, addAtCentroid, modRedundantLine } from '../../core/geomedit.js';
import { mergeProfile } from './calc.js';
import { intentBox } from './intentai.js';
import { PARAM_LABEL } from '../../core/intent.js';

const I = { open: false, tab: 'params', w: 320 };
// 需求描述框在重绘之间保留（输入的文字和“已填写”的说明）
const intentCache = new Map();
const cachedIntent = (t, kind, make) => { const k = `${t.id}:${kind}`; if (!intentCache.has(k)) intentCache.set(k, make()); return intentCache.get(k); };
let sel = new Set();
let anchor = null;

export function initInspector() {
  Object.assign(I, state.settings?.ui?.inspector || {});
  state.inspector = I;
  on('inspector', ({ tab, toggle }) => {
    if (toggle && I.open && I.tab === tab) I.open = false; else { I.open = true; I.tab = tab; }
    save(); render();
  });
  // 切换到别的文件时清空选择；同一文件进入/退出红绿对比时保留选择（拖动键角滑块时卡片不能消失）
  let lastViewTab = null;
  on('view', (tab) => {
    if (tab !== lastViewTab) { sel = new Set(); lastViewTab = tab; render(); return; }
    if (tab?.pending) renderFoot(); else render();
  });
  on('pending', (t) => { if (t === activeTab()) { if (!t.pending) render(); else renderFoot(); } });
  on('content', (t) => { if (t === activeTab() && !t.pending) render(); });
  onViewerAction((k, list) => { if (k === 'selection') { sel = new Set(list); if (I.open && I.tab === 'struct') render(); else syncRows(); } });
  let w0;
  dragGutter($('#gut-insp'), { onMove: (d) => { w0 ??= I.w; I.w = Math.max(260, Math.min(620, w0 - d)); layout(); }, onEnd: () => { w0 = null; save(); } });
  render();
}
const save = debounce(() => api.settings.set({ ui: { inspector: { open: I.open, tab: I.tab, w: I.w } } }), 600);
function layout() { document.documentElement.style.setProperty('--insp-w', I.w + 'px'); layoutEditor(); resizeViewer(); }

// ---------- 框架 ----------
let foot = null;
function render() {
  const t = activeTab();
  const box = $('#inspector'), gut = $('#gut-insp');
  const avail = { params: supportsParams(t), struct: supportsStruct(t) };
  const show = I.open && (avail.params || avail.struct);
  box.classList.toggle('hidden', !show); gut.classList.toggle('hidden', !show);
  emit('inspector-state');
  if (!show) { layout(); return; }
  if (!avail[I.tab]) I.tab = avail.params ? 'params' : 'struct';
  // 重新渲染时保留输入焦点（边输入边看对比）
  const fk = document.activeElement?.closest?.('#inspector') ? document.activeElement.dataset.k : null;
  const caret = fk ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
  const scroll = box.querySelector('.insp-body')?.scrollTop || 0;
  box.innerHTML = '';
  const T = (k, label) => h('div', { class: 'it' + (I.tab === k ? ' on' : ''), onclick: () => { I.tab = k; save(); render(); } }, label);
  const head = h('div', { class: 'insp-tabs' }, avail.params ? T('params', '参数') : null, avail.struct ? T('struct', '结构') : null, h('span', { class: 'grow' }),
    h('button', { class: 'icon-btn', title: '收起（可在编辑区上方的“参数 / 结构编辑”按钮重新打开）', onclick: () => { I.open = false; save(); render(); } }, icon('x')));
  const body = h('div', { class: 'insp-body' });
  // 几何参数卡片固定在列表上方（不随原子表滚动，也不遮挡下面的内容）
  const pin = h('div', { class: 'insp-pin' });
  foot = h('div', { class: 'insp-foot' });
  box.append(head, pin, body, foot);
  try { if (I.tab === 'params') renderParams(t, body); else renderStruct(t, body, pin); }
  catch (e) { body.append(h('div', { class: 'issue error' }, h('div', {}, '无法读取这个文件：' + e.message))); }
  renderFoot();
  body.scrollTop = scroll;
  if (fk) { const el = box.querySelector(`[data-k="${CSS.escape(fk)}"]`); if (el) { el.focus(); try { if (caret && el.setSelectionRange) el.setSelectionRange(...caret); } catch { /* */ } } }
  layout();
}
function renderFoot() {
  const t = activeTab(); if (!foot || !t) return;
  foot.innerHTML = '';
  if (t.pending) {
    const d = lineDiff(t.model.getValue(), t.pending.text);
    foot.append(h('span', { class: 'grow' }, `待确认：+${d.add} −${d.del} 行`),
      h('button', { class: 'btn sm', onclick: () => rejectPending(t) }, '放弃'),
      h('button', { class: 'btn sm primary', onclick: () => acceptPending(t) }, icon('check'), t.untitled ? '接受' : '接受并保存'));
  } else foot.append(h('span', { class: 'grow' }, I.tab === 'params' ? '改动会先在左侧以红绿对比显示，确认后才写入文件' : '在 3D 视窗或下表中选择原子，再点上面的操作'));
}
// 把修改应用到“待确认”文本上（已有待确认修改时在其基础上继续改）
function apply(t, fn, title = null) {
  const base = pendingText(t);
  let next;
  try { next = fn(base); } catch (e) { toast(e.message, 'error'); return null; }
  const desc = title ?? describeChange(t, t.model.getValue(), next);
  setPending(t, next, { title: desc, by: 'user' });
  return next;
}
const kindOf = (t) => (/\.(gjf|com)$/i.test(t.title) ? 'gjf' : /^INCAR$/i.test(t.title) ? 'incar' : /^KPOINTS$/i.test(t.title) ? 'kpoints' : /\.(sh|lsf|slurm|pbs|bsub)$/i.test(t.title) ? 'script' : 'other');
function describeChange(t, a, b) {
  try {
    const k = kindOf(t);
    const diff = (A, B, label = (x) => x) => {
      const out = [];
      for (const key of new Set([...Object.keys(A), ...Object.keys(B)])) {
        if (['natoms', 'jobTokens', 'prefix', 'threaded'].includes(key)) continue;
        if (String(A[key] ?? '') === String(B[key] ?? '')) continue;
        out.push(B[key] == null || B[key] === '' ? `删除 ${label(key)}` : A[key] == null || A[key] === '' ? `${label(key)} = ${B[key]}` : `${label(key)} ${A[key]} → ${B[key]}`);
      }
      return out.slice(0, 5).join('，') + (out.length > 5 ? ` 等 ${out.length} 项` : '');
    };
    if (k === 'gjf') return diff(gjfParams(a), gjfParams(b), (x) => PARAM_LABEL[x] || ({ chk: '%chk', title: '标题' }[x] || x));
    if (k === 'incar') return diff(incarGet(a), incarGet(b));
    if (k === 'script') return diff(readJobScript(a), readJobScript(b), (x) => ({ name: '作业名', queue: '队列', nodes: '节点数', cores: '每节点核数', walltime: '时长', memGB: '内存', scheduler: '调度系统' }[x] || x));
    if (k === 'kpoints') return `k 点网格 ${kpointsRead(a).mesh?.join('×') || ''} → ${kpointsRead(b).mesh?.join('×') || ''}`;
  } catch { /* */ }
  return '参数修改';
}
// 表单控件：data-k 用于重绘后恢复焦点
const row = (label, el, hint) => [h('label', {}, label), el, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);
function inp(k, value, onv, attrs = {}) {
  const el = h('input', { type: attrs.type || 'text', value: value ?? '', 'data-k': k, spellcheck: false, ...attrs });
  el.addEventListener('input', debounce(() => onv(el.value), attrs.type === 'number' ? 250 : 350));
  return el;
}
function sel_(k, opts, value, onv) {
  const list = opts.map(o => (Array.isArray(o) ? o : [o, o]));
  if (value != null && value !== '' && !list.some(o => String(o[0]) === String(value))) list.push([value, `${value}（当前）`]);
  const el = select(list, value ?? '', { 'data-k': k });
  el.onchange = () => onv(el.value);
  return el;
}
// 可选可输的下拉框（打字时防抖写入，选中 / 回车 / 移开时立即写入）
function cmb(k, value, onv, options, attrs = {}) {
  const deb = debounce((v) => onv(v), 350);
  return combo({ value: value ?? '', options, onInput: deb, onChange: (v) => onv(v), attrs: { 'data-k': k, ...attrs } });
}

// ---------- 参数 ----------
function renderParams(t, body) {
  const k = kindOf(t);
  if (k === 'gjf') return gjfForm(t, body);
  if (k === 'incar') return incarForm(t, body);
  if (k === 'kpoints') return kpointsForm(t, body);
  if (k === 'script') return scriptForm(t, body);
}
function gjfForm(t, body) {
  const v = gjfParams(pendingText(t));
  let s = null; try { s = parseStructure(t.title, pendingText(t)); } catch { /* */ }
  const set = (key) => (val) => apply(t, (base) => patchGjf(base, { [key]: val }));
  body.append(cachedIntent(t, 'gjf', () => intentBox({
    software: () => 'gaussian', current: () => gjfParams(pendingText(t)), context: () => (s ? `${formula(s)}，${s.atoms.length} 个原子，${electronCount(s, 0)} 个电子（中性）` : ''),
    onApply: (p, { notes }) => {
      const ch = {};
      for (const key of ['job', 'method', 'basis', 'dispersion', 'solvent', 'solventModel', 'charge', 'multiplicity', 'nproc', 'mem']) if (p[key] !== undefined) ch[key] = p[key];
      if (p.extraRoute) { const cur = gjfParams(pendingText(t)).extraRoute; const add = p.extraRoute.split(/\s+/).filter(x => !new RegExp(`(^|\\s)${x.replace(/[()=+]/g, '\\$&')}(\\s|$)`, 'i').test(cur)); ch.extraRoute = [cur, ...add].filter(Boolean).join(' '); }
      if (p.walltime) notes.push(`时长 ${p.walltime} 属于作业脚本：打开 job.sh 在参数面板里修改`);
      if (Object.keys(ch).length) apply(t, (base) => patchGjf(base, ch));
      render();
    },
  })));
  const ne = s ? electronCount(s, +v.charge || 0) : null;
  const parityBad = ne != null && (ne % 2 === 0) !== (+v.multiplicity % 2 === 1);
  const f = h('div', { class: 'form' },
    h('h4', {}, '计算'),
    ...row('任务', sel_('job', Object.entries(JOB_TYPES).map(([kk, x]) => [kk, x.label]), v.job, set('job')), v.jobTokens && v.job !== 'sp' ? `当前写法：${v.jobTokens}` : null),
    ...row('方法 / 泛函', cmb('method', v.method, set('method'), GAUSSIAN_METHODS)),
    ...(methodInfo(v.method).noBasis ? row('基组', h('div', { class: 'muted' }, `${v.method} 自带基组`)) : row('基组', cmb('basis', v.basis, set('basis'), GAUSSIAN_BASIS))),
    ...row('色散', sel_('dispersion', GAUSSIAN_DISPERSION, v.dispersion, set('dispersion'))),
    ...row('溶剂', cmb('solvent', v.solvent, set('solvent'), [{ group: '', items: [{ v: '', l: '气相', d: '不加溶剂' }] }, ...GAUSSIAN_SOLVENTS], { placeholder: '气相' })),
    v.solvent ? row('溶剂模型', sel_('solventModel', GAUSSIAN_SOLVENT_MODELS, v.solventModel, set('solventModel'))) : [],
    ...row('电荷', inp('charge', v.charge, (x) => set('charge')(+x || 0), { type: 'number', step: 1 })),
    ...row('多重度', inp('multiplicity', v.multiplicity, (x) => set('multiplicity')(Math.max(1, +x || 1)), { type: 'number', min: 1, step: 1 }),
      ne != null ? h('span', { class: parityBad ? 'err' : '' }, `电子数 ${ne}（${ne % 2 ? '奇数 → 多重度应为 2、4…' : '偶数 → 多重度应为 1、3…'}）${parityBad ? '：当前多重度不匹配' : ''}`) : null),
    ...row('附加关键词', inp('extraRoute', v.extraRoute, set('extraRoute'), { placeholder: 'Int=UltraFine Pop=NBO' })),
    ...row('标题', inp('title', v.title, set('title'), { placeholder: '只用英文' })),
    h('h4', {}, '资源（Link0）'),
    ...row('核数', inp('nproc', v.nproc, set('nproc'), { type: 'number', min: 1 }), '需不超过作业脚本申请的核数'),
    ...row('内存', inp('mem', v.mem, set('mem'), { placeholder: '如 32GB' })),
    ...row('chk 文件', inp('chk', v.chk, set('chk'), { class: 'mono' })));
  body.append(f);
}
const PRESETS = {
  relax: { label: '结构弛豫（含晶胞）', tags: { IBRION: 2, ISIF: 3, NSW: 300, EDIFFG: -0.02, ICHARG: null, LORBIT: null, NEDOS: null, POTIM: null, MDALGO: null, TEBEG: null, TEEND: null, SMASS: null } },
  'relax-fixcell': { label: '结构弛豫（固定晶胞）', tags: { IBRION: 2, ISIF: 2, NSW: 300, EDIFFG: -0.02, ICHARG: null, LORBIT: null, NEDOS: null, POTIM: null, MDALGO: null, TEBEG: null, TEEND: null, SMASS: null } },
  static: { label: '静态自洽（单点）', tags: { IBRION: -1, NSW: 0, ISIF: null, EDIFFG: null, LCHARG: '.TRUE.', LWAVE: '.TRUE.', ICHARG: null, POTIM: null, MDALGO: null, TEBEG: null, TEEND: null, SMASS: null } },
  dos: { label: '态密度 DOS', tags: { IBRION: -1, NSW: 0, ISIF: null, EDIFFG: null, ICHARG: 11, LORBIT: 11, NEDOS: 3001, ISMEAR: -5, SIGMA: null, LCHARG: '.FALSE.' } },
  band: { label: '能带', tags: { IBRION: -1, NSW: 0, ISIF: null, EDIFFG: null, ICHARG: 11, LORBIT: 11, ISMEAR: 0, SIGMA: 0.05, LCHARG: '.FALSE.' } },
  aimd: { label: 'AIMD（NVT）', tags: { IBRION: 0, NSW: 5000, POTIM: 1.0, MDALGO: 2, SMASS: 0, TEBEG: 300, TEEND: 300, ISYM: 0, ISIF: null, EDIFFG: null, NBLOCK: 1, KBLOCK: 50 } },
  freq: { label: '振动频率', tags: { IBRION: 5, NFREE: 2, POTIM: 0.015, NSW: 1, ISYM: 0, EDIFF: '1E-08', LREAL: '.FALSE.', ISIF: null } },
};
async function siblingPOSCAR(t) {
  if (t.remote || t.untitled) return null;
  for (const n of ['POSCAR', 'CONTCAR']) { try { return parsePOSCAR((await api.fs.read(joinPath(dirname(t.path), n))).text); } catch { /* */ } }
  return null;
}
// 初始磁矩：按 POSCAR 的原子顺序
const magmomOf = (pos) => compactList(initialMagnetism(pos, systemOf(pos), potcarMap()).magmom);
// 换任务：杂化与 meta-GGA 的 DOS / 能带要自洽计算，不写 ICHARG = 11
const presetTags = (key, tags) => { const o = { ...PRESETS[key].tags }; if (o.ICHARG === 11 && VASP_FUNCTIONALS[vaspFunctionalOf(tags)]?.scf) Object.assign(o, { ICHARG: null, ISMEAR: 0, SIGMA: 0.05 }); return o; };
// 换泛函：先清掉其他泛函写过的标签（如从 HSE06 换回 PBE 时去掉 LHFCALC / HFSCREEN），再写这一组
function functionalTags(key, tags) {
  const f = VASP_FUNCTIONALS[key];
  const o = { ...Object.fromEntries(VASP_FUNCTIONAL_TAGS.map(k => [k, null])), ...f.tags };
  if (!f.hybrid && /damped/i.test(tags.ALGO || '')) Object.assign(o, { ALGO: 'Normal', TIME: null });
  if (f.vdw) o.IVDW = null;
  if (f.scf && +tags.ICHARG === 11) o.ICHARG = null;             // 这类泛函不能非自洽地读 CHGCAR
  return o;
}
function incarForm(t, body) {
  const tags = incarGet(pendingText(t));
  const set = (key) => (val) => apply(t, (base) => incarSet(base, { [key]: val === '' ? null : val }));
  const setMany = (o) => apply(t, (base) => incarSet(base, o));
  const spin = async (val) => {
    const o = { ISPIN: val || null };
    if (+val === 2 && !tags.MAGMOM) { const pos = await siblingPOSCAR(t); if (pos) o.MAGMOM = magmomOf(pos); }
    if (+val === 1) o.MAGMOM = null;
    setMany(o);
  };
  body.append(cachedIntent(t, 'incar', () => intentBox({
    software: () => 'vasp', current: () => incarGet(pendingText(t)),
    placeholder: '例如：改成静态自洽，ENCUT 520，加 D3(BJ)，开自旋，Fe U=5.3',
    onApply: async (p, { notes }) => {
      const o = {};
      if (p.task && PRESETS[p.task]) Object.assign(o, presetTags(p.task, tags));
      if (p.encut) o.ENCUT = p.encut;
      if (p.gga) Object.assign(o, functionalTags(p.gga, { ...tags, ...o }));
      if (p.ivdw != null) o.IVDW = +p.ivdw ? +p.ivdw : null;
      if (p.ediffg != null) o.EDIFFG = p.ediffg;
      if (p.ncore) o.NCORE = p.ncore;
      if (p.dipole === 'on') Object.assign(o, { LDIPOL: '.TRUE.', IDIPOL: 3 }); if (p.dipole === 'off') Object.assign(o, { LDIPOL: null, IDIPOL: null });
      if (p.aimdT) Object.assign(o, { TEBEG: p.aimdT, TEEND: p.aimdT });
      const pos = (p.ispin === 2 || p.ldauText || p.task === 'aimd') ? await siblingPOSCAR(t) : null;
      if (p.task === 'aimd') { const a = aimdPlan(pos, { steps: p.aimdSteps, ps: p.aimdPs, potim: p.aimdPotim }); Object.assign(o, { NSW: a.steps, POTIM: a.potim }); notes.push(`${a.steps} 步 × ${a.potim} fs = ${a.ps} ps`); }
      if (p.ispin) { o.ISPIN = p.ispin; if (p.ispin === 1) o.MAGMOM = null; else if (!tags.MAGMOM && pos) o.MAGMOM = magmomOf(pos); }
      if (p.ldauText) {
        if (!pos) notes.push('没找到同目录的 POSCAR，无法按元素顺序写 LDAU 参数');
        else { const U = {}; for (const m of p.ldauText.matchAll(/([A-Z][a-z]?)\s*[:=]\s*([\d.]+)/g)) U[m[1]] = +m[2]; Object.assign(o, ldauTags(pos.species, U)); }
      }
      if (p.kspacing) notes.push(`k 点间距 ${p.kspacing}：打开 KPOINTS 在参数面板里按间距重算网格`);
      if (p.nodes || p.walltime) notes.push('节点数与时长属于作业脚本：打开 job.sh 修改');
      if (Object.keys(o).length) setMany(o);
      render();
    },
  })));
  const preset = select([['', '— 套用任务预设 —'], ...Object.entries(PRESETS).map(([kk, x]) => [kk, x.label])], '', { 'data-k': 'preset' });
  preset.onchange = () => { if (preset.value) setMany(presetTags(preset.value, tags)); preset.value = ''; render(); };
  const ldip = h('input', { type: 'checkbox', checked: /true/i.test(tags.LDIPOL || ''), 'data-k': 'LDIPOL' });
  ldip.onchange = () => setMany(ldip.checked ? { LDIPOL: '.TRUE.', IDIPOL: 3 } : { LDIPOL: null, IDIPOL: null, DIPOL: null });
  const N = (key, attrs = {}) => inp(key, tags[key], set(key), { type: 'number', ...attrs });
  const T = (key, attrs = {}) => inp(key, tags[key], set(key), attrs);
  const S = (key, opts) => sel_(key, [['', '（不设置）'], ...opts], tags[key] ?? '', set(key));
  body.append(h('div', { class: 'form' },
    ...row('任务预设', preset, '会同时修改 IBRION / ISIF / NSW 等一组标签'),
    h('h4', {}, '基本'),
    ...row('ENCUT', N('ENCUT', { step: 10 }), '提交时会与超算上 POTCAR 的 ENMAX 比较'),
    ...row('PREC', S('PREC', ['Normal', 'Accurate', 'High', 'Medium', 'Low', 'Single'])),
    ...row('泛函', (() => {
      const cur = vaspFunctionalOf(tags);
      const opts = [...vaspFunctionalOptions(), ...(cur && !VASP_FUNCTIONALS[cur] ? [[cur, `GGA = ${cur}（当前）`]] : [])];
      const el = select(cur ? opts : [['', '（自定义组合，见左侧）'], ...opts], cur || '', { 'data-k': 'functional' });
      el.onchange = () => {
        if (!VASP_FUNCTIONALS[el.value]) return;
        setMany(functionalTags(el.value, tags)); render();
      };
      return el;
    })(), '会同时写好 GGA / METAGGA / 杂化 / 非局域 vdW 需要的一组标签'),
    ...row('ALGO', S('ALGO', ['Normal', 'Fast', 'VeryFast', 'All', 'Damped', 'Exact', 'Conjugate'])),
    ...row('EDIFF', T('EDIFF', { placeholder: '1E-05' })), ...row('NELM', N('NELM')),
    h('h4', {}, '电子与自旋'),
    ...row('ISPIN', sel_('ISPIN', [['', '（不设置）'], ['1', '1 不开自旋'], ['2', '2 自旋极化']], tags.ISPIN ?? '', spin), +tags.ISPIN === 2 && !tags.MAGMOM ? '未设置 MAGMOM，VASP 默认每个原子 1 μB' : null),
    ...(+tags.ISPIN === 2 ? row('MAGMOM', T('MAGMOM', { class: 'mono', placeholder: '如 4*0.6 16*0' })) : []),
    ...row('ISMEAR', S('ISMEAR', [['-5', '-5 四面体（Blöchl）'], ['-4', '-4 四面体'], ['-1', '-1 Fermi'], ['0', '0 Gaussian'], ['1', '1 Methfessel-Paxton'], ['2', '2 MP 二阶']])), ...row('SIGMA', N('SIGMA', { step: 0.01 })),
    h('h4', {}, '离子'),
    ...row('IBRION', S('IBRION', [['-1', '-1 不动'], ['0', '0 MD'], ['1', '1 准牛顿（RMM-DIIS）'], ['2', '2 共轭梯度'], ['3', '3 阻尼 MD'], ['5', '5 有限差分频率'], ['6', '6 有限差分（含弹性常数）'], ['7', '7 DFPT 频率'], ['8', '8 DFPT（利用对称性）'], ['44', '44 改进二聚体法（过渡态）']])),
    ...row('ISIF', S('ISIF', [['0', '0 只算力'], ['1', '1 力 + 应力迹'], ['2', '2 固定晶胞'], ['3', '3 晶胞一起弛豫'], ['4', '4 定体积变形'], ['5', '5 只变形状'], ['6', '6 只变晶胞'], ['7', '7 只变体积']])),
    ...row('NSW', N('NSW')), ...row('EDIFFG', T('EDIFFG', { placeholder: '-0.02' })), ...row('POTIM', N('POTIM', { step: 0.1 })),
    h('h4', {}, '修正'),
    ...row('IVDW', S('IVDW', VASP_IVDW.filter(([k]) => k).map(([k, l]) => [String(k), `${k} ${l}`])), /true/i.test(tags.LUSE_VDW || '') ? '已用非局域 vdW 泛函（LUSE_VDW），一般不再加 IVDW' : null),
    ...row('偶极修正', h('label', { class: 'check' }, ldip, 'LDIPOL + IDIPOL=3（表面 c 方向）')),
    h('h4', {}, '输出与并行'),
    ...row('LWAVE', S('LWAVE', ['.TRUE.', '.FALSE.'])), ...row('LCHARG', S('LCHARG', ['.TRUE.', '.FALSE.'])), ...row('LREAL', S('LREAL', ['.FALSE.', 'Auto', '.TRUE.', 'On'])),
    ...row('NCORE', N('NCORE')), ...row('KPAR', N('KPAR'))));
}
function kpointsForm(t, body) {
  const k = kpointsRead(pendingText(t));
  if (k.kind !== 'mesh') { body.append(h('div', { class: 'insp-note' }, k.kind === 'line' ? '这是能带路径（Line-mode）KPOINTS，请直接在左侧编辑高对称点。' : '这是显式或全自动 KPOINTS，请直接在左侧编辑。')); return; }
  const mesh = [...k.mesh];
  const setMesh = (i) => (v) => { mesh[i] = Math.max(1, Math.round(+v || 1)); apply(t, (base) => kpointsMesh(base, mesh, k.gamma)); };
  const gm = h('input', { type: 'checkbox', checked: k.gamma, 'data-k': 'gamma' }); gm.onchange = () => apply(t, (base) => kpointsMesh(base, kpointsRead(base).mesh, gm.checked));
  const ks = h('input', { type: 'number', step: 0.01, placeholder: '自动', 'data-k': 'kspacing' });
  const calc = h('button', { class: 'btn sm', onclick: async () => {
    const pos = await siblingPOSCAR(t); if (!pos) return toast('没找到同目录的 POSCAR', 'warn');
    const sys = systemOf(pos), m = autoKmesh(pos.lattice, +ks.value || defaultKspacing(sys), { vacuum: sys.vacuum });
    apply(t, (base) => kpointsMesh(base, m, kpointsRead(base).gamma)); render();
  } }, '按间距重算');
  body.append(h('div', { class: 'form' },
    h('h4', {}, 'k 点网格'),
    ...row('网格', h('div', { class: 'inline' }, ...[0, 1, 2].map(i => inp('k' + i, mesh[i], setMesh(i), { type: 'number', min: 1, step: 1 })))),
    ...row('', h('label', { class: 'check' }, gm, 'Γ 中心（Gamma）；不勾为 Monkhorst-Pack')),
    ...row('按间距', h('div', { class: 'inline' }, ks, calc), '间距单位 1/Å（含 2π），不填时金属 0.2、化合物 0.25；读取同目录 POSCAR，有真空的方向自动为 1')));
}
function scriptForm(t, body) {
  const r = readJobScript(pendingText(t));
  const prof = mergeProfile(profileOf());
  const set = (key) => (val) => apply(t, (base) => patchJobScript(base, { [key]: val }));
  const NAME = { slurm: 'Slurm', pbs: 'PBS', lsf: 'LSF', none: '无调度指令' };
  if (r.scheduler !== prof.scheduler && prof.scheduler !== 'none') {
    body.append(h('div', { class: 'issue error' }, h('div', {}, h('div', {}, `脚本使用 ${NAME[r.scheduler]}，当前集群是 ${NAME[prof.scheduler]}`),
      h('div', { class: 'fix' }, '提交前需要改成当前集群的指令，正文（module、运行命令）保持不变。'),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm', onclick: () => { apply(t, (base) => retargetScript(base, prof), `改写为 ${NAME[prof.scheduler]} 指令`); render(); } }, `改写为 ${NAME[prof.scheduler]}`)))));
  }
  if (r.scheduler === 'none') { body.append(h('div', { class: 'insp-note' }, '脚本里没有调度指令（#SBATCH / #BSUB / #PBS）。')); return; }
  body.append(h('div', { class: 'form' },
    h('h4', {}, `${NAME[r.scheduler]} 资源`),
    ...row('作业名', inp('name', r.name, set('name'), { placeholder: '只用英文、数字、下划线' })),
    ...row(r.scheduler === 'slurm' ? '分区' : '队列', inp('queue', r.queue, set('queue'), { placeholder: prof.partition || '' })),
    ...row('节点数', inp('nodes', r.nodes, (v) => set('nodes')(Math.max(1, +v || 1)), { type: 'number', min: 1 })),
    ...row('每节点核数', inp('cores', r.cores, (v) => set('cores')(Math.max(1, +v || 1)), { type: 'number', min: 1 }), prof.coresPerNode ? `集群每节点 ${prof.coresPerNode} 核` : null),
    ...row('时长', inp('walltime', r.walltime, set('walltime'), { class: 'mono', placeholder: r.scheduler === 'lsf' ? '时:分，如 48:00' : '时:分:秒，如 48:00:00' })),
    ...(r.scheduler !== 'lsf' ? row('内存 GB', inp('memGB', r.memGB, set('memGB'), { type: 'number', min: 0, placeholder: '不限制' })) : []),
    h('h4', {}, '提交命令'),
    h('code', { class: 'mono sub-cmd full' }, submitCommand(r.scheduler, t.title))));
}

// ---------- 结构 ----------
// 几何参数卡片的端点设置在本次运行中保留（第一个选中的原子默认固定，最后一个连同基团移动）
const GM = { bond: ['fixed', 'group'], angle: ['fixed', 'group'], dihedral: ['fixed', 'group'] };
function renderStruct(t, body, pin = body) {
  const text = pendingText(t);
  const s = parseStructure(t.title, text);
  const isG = /\.(gjf|com)$/i.test(t.title);
  const cc = closeContacts(s);
  const bad = new Set(cc.flatMap(c => [c.i, c.j]));
  const lp = s.lattice ? latticeParams(s.lattice) : null;
  const nFix = s.atoms.filter(a => a.fix?.some(Boolean)).length;
  body.append(h('div', { class: 'insp-sum' }, h('b', {}, formula(s)), `　${s.atoms.length} 个原子`,
    isG ? `　电荷 ${s.charge ?? 0}　多重度 ${s.multiplicity ?? 1}（电子数 ${electronCount(s, s.charge || 0)}）` : '',
    nFix ? h('span', { class: 'fzc' }, `　冻结 ${nFix} 个`) : null,
    lp ? h('div', { class: 'dim' }, `a ${lp.a.toFixed(3)}  b ${lp.b.toFixed(3)}  c ${lp.c.toFixed(3)} Å　γ ${lp.gamma.toFixed(1)}°`) : null));
  if (cc.length) body.append(h('div', { class: 'issue error' }, h('div', {}, h('div', {}, `有 ${cc.length} 对原子距离过近：` + cc.slice(0, 3).map(c => `${s.atoms[c.i].el}${c.i + 1}–${s.atoms[c.j].el}${c.j + 1} ${c.d.toFixed(2)} Å`).join('，')),
    h('div', { class: 'acts' }, h('button', { class: 'btn sm', onclick: () => selectAtoms(cc.slice(0, 3).flatMap(c => [c.i, c.j])) }, '选中这些原子'),
      h('button', { class: 'btn sm', title: '删除每对中序号较大的那个原子', onclick: () => op(t, [{ op: 'delete', atoms: [...new Set(cc.map(c => c.j + 1))] }], `删除过近原子 ${[...new Set(cc.map(c => c.j + 1))].join(', ')}`) }, '删除重复原子')))));
  const order = [...sel].filter(i => i < s.atoms.length);            // 选择顺序（几何参数用）
  const n = order.length;
  const ids = () => [...order].sort((a, b) => a - b).map(i => i + 1);
  body.append(h('div', { class: 'insp-note sel-note' }, n ? `已选 ${n} 个原子（按点选顺序）：${order.slice(0, 10).map(i => `${s.atoms[i].el}${i + 1}`).join(' → ')}${n > 10 ? '…' : ''}` : '在 3D 视窗或下表中点选原子：选 2 个改键长、3 个改键角、4 个改二面角（Ctrl 多选，Shift 连选）'));
  // 几何参数（GaussView 式）
  const g = geomCard(t, s, order, isG);
  if (g) pin.append(g);
  const B = (label, fn, need = 0, title = '') => h('button', { class: 'btn sm', disabled: n < need, title, onclick: fn }, label);
  body.append(h('div', { class: 'grp-t' }, '选择'), h('div', { class: 'ops' },
    B('选中所连基团', () => { const f = fragmentOf(s, order); selectAtoms(f); render(); }, 1, '把与所选原子相连的整个分子/基团都选上（用于整体冻结、平移、删除）'),
    B('按元素选择…', async () => { const e = await promptDialog('按元素选择', '元素符号（可多个，用空格分开）', 'H', {}); if (!e) return; const set = new Set(e.trim().split(/[\s,，]+/).map(x => x.toLowerCase())); selectAtoms(s.atoms.map((a, i) => (set.has(a.el.toLowerCase()) ? i : -1)).filter(i => i >= 0)); render(); }),
    B('反选', () => { selectAtoms(s.atoms.map((_, i) => i).filter(i => !sel.has(i))); render(); }),
    B('全选', () => { selectAtoms(s.atoms.map((_, i) => i)); render(); }),
    B('清除选择', () => { selectAtoms([]); render(); }, 1)));
  body.append(h('div', { class: 'grp-t' }, '修改'), h('div', { class: 'ops' },
    B('删除', () => op(t, [{ op: 'delete', atoms: ids() }]), 1),
    B('替换元素…', async () => { const e = await promptDialog('替换元素', `把选中的 ${n} 个原子换成`, '', { placeholder: '如 F、N、Cl' }); if (e) op(t, [{ op: 'replace', atoms: ids(), element: e.trim() }]); }, 1),
    B('加原子…', async () => {
      const one = order[order.length - 1] + 1;
      const v = await promptDialog('添加原子', `在原子 ${one} 旁边添加（元素 距离Å），方向自动朝外`, 'H 1.0', {}); if (!v) return;
      const [el, d] = v.trim().split(/[\s,]+/);
      op(t, [{ op: 'add', element: el, near: one, distance: +d || 1.0, direction: outward(s, one - 1) }]);
    }, 1, '在最后选中的原子旁边加一个原子'),
    B('平移…', async () => { const v = await promptDialog('平移', `选中的 ${n || '全部'} 个原子平移（dx dy dz，Å）`, '0 0 1', {}); if (v) { const vec = v.trim().split(/[\s,]+/).map(Number); if (vec.length === 3 && vec.every(Number.isFinite)) op(t, [{ op: 'translate', atoms: n ? ids() : 'all', vector: vec }]); } }),
    B('旋转…', async () => { const v = await promptDialog('旋转', `选中的 ${n || '全部'} 个原子绕轴旋转（轴 x y z 角度°），绕所选原子的中心`, '0 0 1 90', {}); if (!v) return; const q = v.trim().split(/[\s,]+/).map(Number); if (q.length === 4 && q.every(Number.isFinite)) op(t, [{ op: 'rotate', atoms: n ? ids() : 'all', axis: q.slice(0, 3), angle: q[3] }]); }),
    !(isG || s.lattice) ? null : B(s.lattice ? '固定（F F F）' : '冻结', () => op(t, [{ op: 'fix', atoms: ids() }], `${s.lattice ? '固定' : '冻结'}原子 ${ids().join(', ')}（优化时不动）`), 1, s.lattice ? 'Selective dynamics：F F F' : 'Gaussian 坐标行写入 -1，优化时这些原子不动'),
    !(isG || s.lattice) ? null : B(s.lattice ? '解除固定' : '解冻', () => op(t, [{ op: 'unfix', atoms: n ? ids() : undefined }], n ? `解冻原子 ${ids().join(', ')}` : '解冻全部原子'), 0, '不选原子时解冻全部'),
    s.lattice ? B('真空层…', async () => { const v = await promptDialog('真空层', 'c 方向真空层厚度（Å）', '15', {}); if (v) op(t, [{ op: 'vacuum', value: +v }]); }) : B('居中', () => op(t, [{ op: 'center' }])),
    s.lattice ? B('扩胞…', async () => { const v = await promptDialog('扩胞', 'a b c 方向倍数', '2 2 1', {}); if (v) op(t, [{ op: 'supercell', size: v.trim().split(/[\s×x,]+/).map(Number) }]); }) : B('镜像', () => opRaw(t, mirror(s)), 0, '以质心为中心镜像翻转，得到对映体'),
    B('质心加原子…', async () => { const e = await promptDialog('在质心添加原子', `在选中的 ${n} 个原子的质心添加（元素符号）`, 'X', {}); if (e) opRaw(t, addAtCentroid(s, order, e.trim())); }, 2, '例如在苯环中心放一个虚原子或金属'),
    isG ? B('电荷/多重度…', async () => { const v = await promptDialog('电荷与多重度', '两个整数，如 “-1 2”', `${s.charge ?? 0} ${s.multiplicity ?? 1}`, {}); if (v) { const [q, m] = v.trim().split(/[\s,]+/).map(Number); if (Number.isFinite(q) && m >= 1) op(t, [{ op: 'set_charge', value: q }, { op: 'set_multiplicity', value: m }]); } }) : null));
  // Gaussian 优化约束（ModRedundant）
  if (isG) {
    const cons = gjfConstraints(text);
    if (cons.length) body.append(h('div', { class: 'grp-t' }, '优化约束（ModRedundant）'), h('div', { class: 'cons' }, ...cons.map(c => h('div', { class: 'con' }, h('code', { class: 'mono' }, c), h('span', { class: 'dim' }, conLabel(c)),
      h('button', { class: 'btn sm ghost', title: '删除这条约束', onclick: () => apply(t, (b) => removeGjfConstraint(b, c), `删除约束 ${c}`) }, icon('x'))))));
  }
  // 原子表
  const MAX = 600;
  const tb = h('tbody');
  s.atoms.slice(0, MAX).forEach((a, i) => {
    const fx = a.fix?.some(Boolean) ? (s.lattice ? a.fix.map(b => (b ? 'F' : 'T')).join('') : '冻结') : '';
    const cell = (v, key) => h('td', { ondblclick: (e) => editCell(t, e.currentTarget, i, key, v) }, typeof v === 'number' ? v.toFixed(4) : v);
    const k = order.indexOf(i);
    const tr = h('tr', { class: (sel.has(i) ? 'sel ' : '') + (bad.has(i) ? 'bad' : ''), 'data-i': i, title: bad.has(i) ? '与其他原子距离过近' : '双击单元格可直接修改' },
      h('td', { class: 'n' }, k >= 0 ? `${i + 1}·${k + 1}` : String(i + 1)), cell(a.el, 'el'), cell(a.x, 'x'), cell(a.y, 'y'), cell(a.z, 'z'), h('td', { class: 'n fz' }, fx));
    tr.onclick = (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (e.shiftKey && anchor != null) { const [lo, hi] = [Math.min(anchor, i), Math.max(anchor, i)]; for (let q = lo; q <= hi; q++) sel.add(q); }
      else if (e.ctrlKey || e.metaKey) { sel.has(i) ? sel.delete(i) : sel.add(i); anchor = i; }
      else { sel = new Set([i]); anchor = i; }
      setPicked([...sel]); render();
    };
    tb.append(tr);
  });
  const table = h('table', { class: 'atoms' }, h('thead', {}, h('tr', {}, ...['#', '元素', 'x', 'y', 'z', s.lattice ? '固定' : '冻结'].map(x => h('th', {}, x)))), tb);
  body.append(h('div', { class: 'atoms-wrap' }, table));
  if (s.atoms.length > MAX) body.append(h('div', { class: 'insp-note' }, `只列出前 ${MAX} 个原子；更多原子可在 3D 视窗中选择`));
  // 用一句话让 AI 改结构
  const ai = h('input', { type: 'text', placeholder: '让 AI 修改：如“把 3 号 H 换成甲基”', 'data-k': 'ai-struct' });
  const go = () => {
    const v = ai.value.trim(); if (!v) return;
    if (t.untitled) return toast('请先保存文件，再让 AI 修改结构', 'warn');
    const where = t.remote ? null : relPath(state.root, t.path);
    if (!where || t.remote) return toast('AI 结构编辑目前只支持项目中的本地文件', 'warn');
    emit('ask-ai', { text: `请修改结构文件 @${where}：${v}${n ? `（当前选中的原子序号：${ids().join(', ')}）` : ''}\n用 edit_structure 完成（path 为 ${where}，不要另存），改动会在编辑器里以红绿对比请我确认。` });
    ai.value = '';
  };
  ai.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  body.append(h('div', { class: 'form' }, h('h4', {}, '用一句话修改'), h('div', { class: 'inline full' }, ai, h('button', { class: 'btn sm', onclick: go }, icon('sparkle'), '发送'))));
}
const conLabel = (c) => { const p = c.trim().split(/\s+/); const type = /^[BADX]$/i.test(p[0]) ? p[0].toUpperCase() : ({ 2: 'B', 3: 'A', 4: 'D' }[p.filter(x => /^\d+$/.test(x)).length] || 'X'); const what = { B: '键长', A: '键角', D: '二面角', X: '原子坐标' }[type]; return / S /i.test(' ' + c + ' ') ? `扫描${what}` : / F( |$)/i.test(' ' + c + ' ') ? `冻结${what}` : what; };
// 几何参数卡片：2 个原子 → 键长，3 个 → 键角（第 2 个为顶点），4 个 → 二面角；拖动滑块实时以红绿对比预览
function geomCard(t, s, order, isG) {
  const n = order.length; if (n < 2 || n > 4) return null;
  const kind = n === 2 ? 'bond' : n === 3 ? 'angle' : 'dihedral';
  const base = pendingText(t);               // 以打开卡片时的内容为起点，反复拖动不会累积误差
  const s0 = parseStructure(t.title, base);
  const [i, j, k, l] = order;
  const cur = kind === 'bond' ? measureBond(s0, i, j) : kind === 'angle' ? measureAngle(s0, i, j, k) : measureDihedral(s0, i, j, k, l);
  const unit = kind === 'bond' ? 'Å' : '°';
  const title = { bond: '键长', angle: '键角', dihedral: '二面角' }[kind];
  const lab = order.map(q => `${s0.atoms[q].el}${q + 1}`).join('–');
  const MODES = kind === 'bond' ? [['fixed', '固定'], ['atom', '只移动原子'], ['group', '移动基团']] : [['fixed', '固定'], ['atom', '只转动原子'], ['group', '转动基团']];
  const ends = kind === 'bond' ? [i, j] : kind === 'angle' ? [i, k] : [i, l];
  const val = h('input', { type: 'number', step: kind === 'bond' ? 0.01 : 0.5, value: cur.toFixed(kind === 'bond' ? 3 : 2), 'data-k': 'geom-val', class: 'mono' });
  const [lo, hi] = kind === 'bond' ? [0.5, Math.max(4, Math.ceil(cur * 2))] : kind === 'angle' ? [1, 179] : [-180, 180];
  const slider = h('input', { type: 'range', min: lo, max: hi, step: kind === 'bond' ? 0.005 : 0.5, value: cur, 'data-k': 'geom-slider' });
  const note = h('div', { class: 'insp-note geom-note' });
  const run = (v) => {
    note.textContent = '';
    const m = GM[kind];
    try {
      const r = kind === 'bond' ? setBond(s0, i, j, v, { mode1: m[0], mode2: m[1] }) : kind === 'angle' ? setAngle(s0, i, j, k, v, { mode1: m[0], mode3: m[1] }) : setDihedral(s0, i, j, k, l, v, { mode1: m[0], mode4: m[1] });
      const next = Math.abs(v - cur) < 1e-9 ? base : rewriteStructureFile(t.title, base, r.structure);
      setPending(t, next, { title: r.log[0], by: 'user' });
      note.textContent = r.warnings.join('；');
    } catch (e) { note.textContent = '⚠ ' + e.message; }
  };
  const runSoon = debounce(run, 90);
  val.addEventListener('input', () => { const v = +val.value; if (Number.isFinite(v)) { slider.value = v; runSoon(v); } });
  slider.addEventListener('input', () => { val.value = (+slider.value).toFixed(kind === 'bond' ? 3 : 2); runSoon(+slider.value); });
  const modeSel = (idx) => { const e = select(MODES, GM[kind][idx], { 'data-k': `geom-m${idx}` }); e.onchange = () => { GM[kind][idx] = e.value; run(+val.value); }; return e; };
  const card = h('div', { class: 'geom' },
    h('div', { class: 'geom-h' }, h('b', {}, `${title} ${lab}`), h('span', { class: 'dim mono' }, `当前 ${cur.toFixed(kind === 'bond' ? 3 : 2)} ${unit}`)),
    h('div', { class: 'geom-v' }, val, h('span', { class: 'dim' }, unit), slider),
    h('div', { class: 'geom-m' }, h('label', {}, `原子 ${ends[0] + 1}`), modeSel(0), h('label', {}, `原子 ${ends[1] + 1}`), modeSel(1)),
    (() => { const t = kind === 'dihedral' ? '转动基团 = 中心键这一侧的整个基团绕中心键旋转；只转动原子 = 只动端点原子；两端都转时各转一半' : kind === 'angle' ? `顶点原子 ${j + 1} 不动；转动基团 = 该端原子连同它所连的基团一起转；两端都转时各转一半` : '移动基团 = 该原子连同它所连的基团一起平移；两端都可动时各移一半；环上的原子只能单独移动'; return h('div', { class: 'hint', title: t }, t); })(),
    note,
    h('div', { class: 'acts' },
      h('button', { class: 'btn sm', onclick: () => { val.value = cur.toFixed(kind === 'bond' ? 3 : 2); slider.value = cur; setPending(t, base, { by: 'user' }); note.textContent = ''; } }, icon('undo'), '恢复原值'),
      isG ? h('button', { class: 'btn sm', title: `在 ModRedundant 段加一行 ${modRedundantLine(order, 'F')}，优化时保持这个${title}不变`, onclick: () => { apply(t, (b) => addGjfConstraint(b, modRedundantLine(order, 'F')), `优化时冻结${title} ${lab}`); render(); } }, `优化时冻结此${title}`) : null,
      isG ? h('button', { class: 'btn sm', title: '柔性扫描：从当前值开始，每步改变一个步长，每一步都优化其余坐标', onclick: async () => {
        const def = kind === 'bond' ? '10 0.1' : kind === 'angle' ? '10 5' : '36 10';
        const v = await promptDialog(`扫描${title} ${lab}`, `步数 步长（${unit}），例如 ${def}`, def, {}); if (!v) return;
        const [steps, step] = v.trim().split(/[\s,]+/).map(Number); if (!(steps > 0) || !Number.isFinite(step)) return toast('请输入两个数字：步数 步长', 'warn');
        apply(t, (b) => addGjfConstraint(b, modRedundantLine(order, 'S', { steps, step })), `扫描${title} ${lab}：${steps} 步 × ${step}${unit}`); render();
      } }, `扫描此${title}…`) : null));
  return card;
}
// 直接使用几何函数的结果（镜像、质心加原子）
function opRaw(t, r) {
  const base = pendingText(t);
  let next; try { next = rewriteStructureFile(t.title, base, r.structure); } catch (e) { toast(e.message, 'error'); return; }
  const prev = t.pending?.by === 'user' && t.pending.title ? t.pending.title + '；' : '';
  setPending(t, next, { title: (prev + r.log.join('；')).slice(-160), by: 'user' });
  sel = new Set(); setPicked([]); render();
}
function renderOpsState() { render(); }
function syncRows() {
  for (const tr of document.querySelectorAll('#inspector .atoms tbody tr')) tr.classList.toggle('sel', sel.has(+tr.dataset.i));
  const first = document.querySelector('#inspector .atoms tr.sel'); if (first && sel.size === 1) first.scrollIntoView({ block: 'nearest' });
}
function op(t, ops, label = null) {
  const base = pendingText(t);
  let r;
  try { r = applyEdits(parseStructure(t.title, base), ops); }
  catch (e) { toast(e.message, 'error'); return; }
  let next;
  // 用户明确设置的电荷 / 多重度照写（即使与电子数不匹配，校验会提示）
  const q = ops.find(o => o.op === 'set_charge')?.value, m = ops.find(o => o.op === 'set_multiplicity')?.value;
  try { next = rewriteStructureFile(t.title, base, r.structure, { charge: q ?? null, multiplicity: m ?? null }); } catch (e) { toast(e.message, 'error'); return; }
  const msg = label || r.log.filter(x => !x.startsWith('⚠')).join('；');
  const prev = t.pending?.by === 'user' && t.pending.title ? t.pending.title + '；' : '';
  setPending(t, next, { title: (prev + msg).slice(-160), by: 'user' });
  const warn = r.log.find(x => x.startsWith('⚠')); if (warn) toast(warn.slice(1).trim(), 'warn', 5000);
  if (ops.some(o => ['delete', 'add', 'supercell', 'replace'].includes(o.op)) || /\.vasp$|POSCAR|CONTCAR/i.test(t.title)) { sel = new Set(); setPicked([]); }
  render();
}
function editCell(t, td, i, key, v) {
  if (td.querySelector('input')) return;
  const el = h('input', { type: 'text', value: typeof v === 'number' ? v.toFixed(6) : v });
  td.innerHTML = ''; td.append(el); el.focus(); el.select();
  const done = (ok) => {
    if (!ok) { render(); return; }
    const val = el.value.trim();
    if (key === 'el') { if (val && val !== v) op(t, [{ op: 'replace', atoms: [i + 1], element: val }]); else render(); return; }
    const num = +val; if (!Number.isFinite(num)) { toast('请输入数字', 'warn'); render(); return; }
    const s = parseStructure(t.title, pendingText(t)); const a = s.atoms[i];
    const p = [a.x, a.y, a.z]; p[{ x: 0, y: 1, z: 2 }[key]] = num;
    op(t, [{ op: 'set_position', atoms: [i + 1], position: p }]);
  };
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
  el.addEventListener('blur', () => done(true), { once: true });
}
const distOf = (s, i, j) => Math.hypot(s.atoms[i].x - s.atoms[j].x, s.atoms[i].y - s.atoms[j].y, s.atoms[i].z - s.atoms[j].z);
// 新原子方向：远离近邻原子的方向（没有近邻时沿 z）
function outward(s, i) {
  const a = s.atoms[i]; let v = [0, 0, 0];
  for (let k = 0; k < s.atoms.length; k++) { if (k === i) continue; const d = distOf(s, i, k); if (d < 2.2 && d > 0.1) { v[0] += (a.x - s.atoms[k].x) / d; v[1] += (a.y - s.atoms[k].y) / d; v[2] += (a.z - s.atoms[k].z) / d; } }
  const n = Math.hypot(...v); return n > 0.1 ? v.map(x => +(x / n).toFixed(4)) : [0, 0, 1];
}
export const inspectorState = () => I;
// 问题面板里的“一键修复”（如删除重复原子）走同一套待确认流程
export function runStructOp(ops, label = null) { const t = activeTab(); if (!t || !supportsStruct(t)) return toast('当前文件不支持结构编辑', 'warn'); I.open = true; I.tab = 'struct'; save(); op(t, ops, label); }
export function selectAtoms(list) { sel = new Set(list); setPicked(list); if (I.open && I.tab === 'struct') render(); else syncRows(); }
void basename;
