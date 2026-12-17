// 新建计算向导：Gaussian 16 / VASP / xTB·CREST / Multiwfn
// 左：软件；中：结构与参数；右：生成文件实时预览（可直接改）+ 校验结果 + 3D 预览
import { h, $, icon, basename, dirname, joinPath, relPath, debounce, esc } from './dom.js';
import { state, api, emit, profileOf, server, log, potcarMap } from './state.js';
import { modal, toast, confirmDialog, select, combo } from './ui.js';
import { SOFTWARE, prepareCalc, transformStructure, mergeProfile } from './calc.js';
import { JOB_TYPES } from '../../core/gaussian.js';
import { GAUSSIAN_METHODS, GAUSSIAN_BASIS, GAUSSIAN_SOLVENTS, GAUSSIAN_DISPERSION, GAUSSIAN_SOLVENT_MODELS, methodInfo, dispersionNote, vaspFunctionalOptions, VASP_FUNCTIONALS, VASP_IVDW, XTB_SOLVENTS } from '../../core/catalog.js';
import { TASKS, BAND_PATHS, validateVaspInputs, aimdPlan } from '../../core/vasp.js';
import { systemOf, systemLabel, defaultKspacing } from '../../core/system.js';
import { primitiveCell } from '../../core/symmetry.js';
import { guessSpin } from '../../core/spin.js';
import { XTB_MODES, OPT_LEVELS, QCG_SOLVENTS, WATER_XYZ } from '../../core/xtb.js';
import { RECIPES } from '../../core/multiwfn.js';
import { validateGaussianInput } from '../../core/gaussian.js';
import { parseStructure, formula, latticeParams, electronCount } from '../../core/structure.js';
import { listProjectFiles, refresh as refreshExplorer, expand } from './explorer.js';
import { openFile } from './editor.js';
import { miniViewer } from './viewer.js';
import { submitDir } from './jobs.js';
import { multiwfnLocal } from './localrun.js';
import { intentBox } from './intentai.js';
import { isAscii, SAFE_NAME, safeFileName } from '../../core/ascii.js';
import { pickFile } from './picker.js';
import { gateFiles, checkable } from './gate.js';

const STRUCT_RE = /\.(xyz|gjf|com|cif|vasp|log|out|fchk|fch)$|^(POSCAR|CONTCAR)/i;
const DEFAULTS = {
  gaussian: { job: 'optfreq', method: 'B3LYP', basis: 'def2SVP', dispersion: 'GD3BJ', solvent: '', solventModel: 'SMD', charge: 0, multiplicity: '', nproc: '', mem: '', extraRoute: '', extraSections: '', title: '' },
  vasp: { task: 'relax-fixcell', gga: 'PE', encut: '', kspacing: '', ispin: 'auto', ivdw: 12, dipole: 'auto', ldauText: '', smearing: 'auto', ncore: '', nodes: '', bandPath: 'auto',
    aimdT: 300, aimdSteps: 5000, aimdPs: '', aimdPotim: '', thermostat: 'nose', chgcarFrom: '', ediffg: -0.02, extraText: '' },
  xtb: { mode: 'opt', gfn: 2, charge: 0, uhf: '', solvent: '', solventModel: 'alpb', optLevel: 'normal', ewin: 6, mdTemp: 298.15, mdTime: 50, nproc: '', extra: '', qcgSolvent: '水', nsolv: 10, qcgEnsemble: false, qcgNofix: false },
  multiwfn: { recipe: 'adch', source: 'calc', calcDir: '', wfnFile: '', remotePath: '', nproc: '', customSeq: '' },
};
let lastSub = null;   // 上次是否勾选“新建子文件夹”
// CREST QCG 的溶剂分子结构（水内置，其他按名称用分子构建生成，缓存）
const solventXyz = new Map([['水', WATER_XYZ]]);
async function qcgSolventXyz(name) {
  if (solventXyz.has(name)) return solventXyz.get(name);
  const { buildMolecule } = await import('./build.js');
  const { writeXYZ } = await import('../../core/structure.js');
  const r = await buildMolecule({ name });   // 常用溶剂都在离线分子库里（DMSO、THF、DMF 等英文缩写也可以）
  const t = writeXYZ(r.structure, name); solventXyz.set(name, t); return t;
}
const OPS0 = { box: 15, supercell: [1, 1, 1], vacuum: '', fixLayers: 0, adsorbatePath: '', height: 2.0 };

// fromLog：从 Gaussian 输出的结果页进入 Multiwfn 分析（{ path, remote, title, text }）；wfnPath：直接指定波函数文件（.fchk / .chk …）
export async function openWizard({ software = 'gaussian', structurePath = null, structureText = null, structureName = null, dir = null, fromLog = null, wfnPath = null, remoteWfn = null, preset = null } = {}) {
  if (!state.root) { toast('请先打开项目文件夹（计算文件会保存在项目里）', 'warn'); emit('need-project'); return; }
  // 默认保存在结构文件所在的文件夹下（保存时还可以改）
  if (!dir && structurePath && String(structurePath).startsWith(String(state.root))) dir = dirname(structurePath);
  const W = { sw: software, P: JSON.parse(JSON.stringify(DEFAULTS)), ops: { ...OPS0 }, raw: null, structure: null, final: null, srcLabel: '', files: {}, edited: {}, issues: [], curFile: '__struct', name: '', nameTouched: false, folder: '', folderTouched: false, adsorbate: null, mini: null, mwfnStruct: null, mwfnStructSrc: '', fromLog };
  if (preset && W.P[software]) Object.assign(W.P[software], preset);   // 例如从“新建结构”进入 CREST QCG
  const structFiles = await listProjectFiles({ filter: (n) => STRUCT_RE.test(n), max: 300 });
  const gaussDirs = (await listProjectFiles({ filter: (n) => n === 'qf_calc.json', max: 200 })).map(f => dirname(f.path));
  const wfnFiles = await listProjectFiles({ filter: (n) => /\.(fchk|fch|wfn|wfx|molden|chk)$/i.test(n), max: 200 });
  const nav = h('div', { class: 'wiz-nav' });
  const formBox = h('div', { class: 'wiz-form' });
  const ftabs = h('div', { class: 'ftabs' });
  const prevArea = h('div', { style: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 } });
  const issuesBox = h('div', { class: 'issues' });
  const miniHost = h('div', { class: 'build-view', style: { margin: '0 10px', borderRadius: '0 7px 7px 7px' } });
  const ta = h('textarea', { spellcheck: false });
  const miniInfo = h('div', { class: 'muted', style: { padding: '4px 12px', fontSize: '12px' } });
  const body = h('div', { class: 'wiz' }, nav, formBox, h('div', { class: 'wiz-prev' }, ftabs, prevArea, issuesBox));
  const btnSave = h('button', { class: 'btn', onclick: () => save(false) }, icon('check'), '保存到项目');
  const btnSubmit = h('button', { class: 'btn primary', onclick: () => save(true) }, icon('play'), '保存并提交');
  const submitLabel = () => { btnSubmit.lastChild.textContent = W.sw === 'multiwfn' && multiwfnLocal() ? '保存并在本机运行' : '保存并提交'; btnSubmit.title = W.sw === 'multiwfn' && multiwfnLocal() ? 'Multiwfn 在本机运行（设置 → 本机程序）' : ''; };
  const m = modal({ title: '新建计算', body, width: 'auto', className: 'wiz-modal', onClose: () => W.mini?.dispose(), footer: [
    h('span', { class: 'muted', style: { marginRight: 'auto' } }, '文件会保存到项目中的计算文件夹；提交前还可以再检查一次作业脚本'),
    h('button', { class: 'btn', onclick: () => m.close() }, '取消'), btnSave, btnSubmit] });
  m.el.querySelector('.modal-body').style.padding = '0';

  // ---------- 结构 ----------
  async function loadStructure(path, text = null, name = null) {
    try {
      const t = text ?? (await api.fs.read(path)).text;
      const s = parseStructure(name || basename(path), t);
      W.raw = s; W.srcLabel = path ? relPath(state.root, path) : (name || '粘贴的结构'); W.srcPath = path || null; W.preUndo = null; W.preNote = '';
      if (!W.nameTouched) W.name = '';
      if (s.charge != null && W.P.gaussian) { W.P.gaussian.charge = s.charge; W.P.xtb.charge = s.charge; }
      if (s.multiplicity) { W.P.gaussian.multiplicity = s.multiplicity; W.P.xtb.uhf = s.multiplicity - 1; }   // 多组分 / 自由基体系的自旋态一并带入
      if (s.lattice && W.sw === 'gaussian') { /* 晶体默认用 VASP */ }
      renderForm(); update();
    } catch (e) { toast('结构读取失败：' + e.message, 'error'); }
  }
  async function loadAdsorbate(path) {
    if (!path) { W.adsorbate = null; update(); return; }
    try { W.adsorbate = parseStructure(basename(path), (await api.fs.read(path)).text); update(); } catch (e) { toast('吸附物读取失败：' + e.message, 'error'); }
  }

  // ---------- 表单 ----------
  const P = () => W.P[W.sw];
  const bind = (key, el, conv = (v) => v) => { el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => { P()[key] = el.type === 'checkbox' ? el.checked : conv(el.value); update(); }); return el; };
  const I = (key, attrs = {}) => bind(key, h('input', { type: 'text', value: P()[key] ?? '', ...attrs }), attrs.type === 'number' ? (v) => (v === '' ? '' : +v) : (v) => v);
  const S = (key, opts) => bind(key, select(opts, P()[key]), (v) => (/^-?\d+(\.\d+)?$/.test(v) ? +v : v));
  // 可选可输的下拉框：点开显示全部选项（分组 + 说明），打字才过滤；也可以输入列表外的写法
  // 换方法时，“是否需要基组 / 是否自动加色散”变了才重画表单（不打断在其他输入框里的操作）
  const methodShape = (m) => { const i = methodInfo(m); return `${i.noBasis}|${i.bj}|${i.zero}|${i.composite}`; };
  const C = (key, options, attrs = {}) => {
    const shape0 = methodShape(P().method);      // 画表单时的状态
    const up = (v) => { P()[key] = v; update(); };
    return combo({ value: P()[key] ?? '', options, onInput: up, onChange: (v) => { up(v); if (key === 'method' && methodShape(v) !== shape0) renderForm(); }, attrs: { 'data-k': 'w-' + key, ...attrs } });
  };
  // 溶剂：第一项是“气相”（值为空）
  const withGas = (groups) => [{ group: '', items: [{ v: '', l: '气相', d: '不加溶剂' }] }, ...groups];
  const row = (label, input, hint) => [h('label', {}, label), Array.isArray(input) ? h('div', {}, ...input) : input, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);
  const opIn = (key, attrs = {}) => { const el = h('input', { type: 'number', value: W.ops[key], ...attrs }); el.oninput = () => { W.ops[key] = el.value === '' ? '' : +el.value; update(); }; return el; };

  function renderNav() {
    nav.innerHTML = '';
    for (const [k, v] of Object.entries(SOFTWARE)) nav.append(h('div', { class: W.sw === k ? 'on' : '', onclick: () => { W.sw = k; W.edited = {}; if (!W.nameTouched) W.name = ''; renderNav(); renderForm(); update(); } }, h('b', { style: { display: 'block' } }, v.label), h('span', { style: { fontSize: '11.5px' } }, v.desc)));
    nav.append(h('div', { style: { marginTop: 'auto', cursor: 'default', fontSize: '11.5px', lineHeight: 1.6 } }, h('span', {}, '集群：' + (server()?.name || '未选择服务器')), h('br'), h('span', {}, `${mergeProfile(profileOf()).scheduler} · ${mergeProfile(profileOf()).coresPerNode} 核/节点`)));
  }
  function structureSection() {
    const pickBtn = h('button', { class: 'btn sm primary', 'data-k': 'wiz-pick', onclick: async () => { const r = await pickFile({ kind: 'structure', current: W.srcPath || null }); if (r) loadStructure(r.path); } }, icon('folder'), W.raw ? '换一个…' : '选择结构文件…');
    const quick = state.tabs.filter(t => !t.remote && t.kind === 'structure').slice(-4);
    const imp = h('button', { class: 'btn sm', onclick: async () => { const fs = await api.dialog.openFile([{ name: '结构', extensions: ['xyz', 'gjf', 'com', 'cif', 'vasp', 'log', 'out', 'fchk', '*'] }]); if (fs?.[0]) loadStructure(fs[0]); } }, '导入…');
    const paste = h('button', { class: 'btn sm', onclick: async () => {
      const { promptDialog } = await import('./ui.js');
      const t = await promptDialog('粘贴结构', '粘贴 XYZ / POSCAR / CIF / Gaussian 坐标', '', { multiline: true });
      if (t) loadStructure(null, t, /^\s*\d+\s*\n/.test(t) ? 'pasted.xyz' : /data_|_cell_length/.test(t) ? 'pasted.cif' : /Direct|Cartesian/i.test(t) ? 'POSCAR' : 'pasted.xyz');
    } }, '粘贴…');
    const cur = W.raw ? h('div', { class: 'wz-cur', title: W.srcLabel }, icon('atom'), h('span', { class: 'ell' }, W.srcLabel)) : h('div', { class: 'wz-cur empty' }, '还没有选择结构：点“选择结构文件…”，可以搜索、按文件夹浏览并预览');
    const out = [h('h4', {}, '结构'), h('div', { class: 'full wz-src' }, cur, h('div', { class: 'inline', style: { justifyContent: 'flex-start' } }, pickBtn, imp, paste))];
    if (quick.length && !W.raw) out.push(h('div', { class: 'full chips' }, h('span', { class: 'dim', style: { fontSize: '12px' } }, '已打开：'), ...quick.map(t => h('button', { class: 'chip', title: t.path, onclick: () => loadStructure(t.untitled ? null : t.path, t.model.getValue(), t.title) }, t.title))));
    if (W.raw) {
      const s = W.raw;
      const lp = s.lattice ? latticeParams(s.lattice) : null;
      out.push(...row('信息', h('div', { class: 'muted' }, `${formula(s)} · ${s.atoms.length} 原子 · ${electronCount(s, 0)} 电子${lp ? ` · a=${lp.a.toFixed(2)} b=${lp.b.toFixed(2)} c=${lp.c.toFixed(2)}` : ' · 分子'}${s.lattice ? ` · ${systemLabel(systemOf(s))}` : ''}${s.charge ? ` · 文件中电荷 ${s.charge}` : ''}${s.multiplicity > 1 ? ` · 多重度 ${s.multiplicity}` : ''}`)));
      // 分子体系：DFT 之前先用 GFN2-xTB 预优化（本机或超算登录节点）
      if (!s.lattice && s.atoms.length > 1 && W.sw !== 'vasp') {
        const st = h('span', { class: 'dim', style: { fontSize: '12px' } }, W.preNote || '');
        const btn = h('button', { class: 'btn sm', 'data-k': 'wiz-xtb', title: '用 GFN2-xTB 快速优化当前结构，再生成 DFT 输入（减少不收敛）', onclick: async () => {
          const { xtbPreopt, preoptWhere } = await import('./xtbpre.js');
          if (!preoptWhere()) { toast('还不能运行 xTB：请在“设置 → 本机程序”里选择本机 xtb，或先添加超算', 'warn', 7000); return; }
          const p = P(); const q = +(p.charge || 0); const mult = W.sw === 'gaussian' ? (+p.multiplicity || null) : (p.uhf === '' ? null : +p.uhf + 1);
          btn.disabled = true; st.textContent = '预优化中…';
          try {
            const solv = W.sw === 'gaussian' && p.solvent ? (/water/i.test(p.solvent) ? 'water' : '') : W.sw === 'xtb' ? p.solvent : '';
            const r = await xtbPreopt(Object.assign({ ...W.raw, atoms: W.raw.atoms.map(a => ({ ...a })) }, { charge: q, multiplicity: mult || W.raw.multiplicity || null }), { charge: q, solvent: solv || (Math.abs(q) >= 2 ? 'water' : ''), onStep: (t) => { st.textContent = t; } });
            W.preUndo = W.preUndo || { raw: W.raw, src: W.srcLabel };
            W.raw = r.structure; W.srcLabel = W.preUndo.src + '（xTB 预优化）';
            W.preNote = `✓ xTB 预优化完成（${r.where === 'local' ? '本机' : '超算登录节点'}）：E = ${r.energy != null ? r.energy.toFixed(6) : '—'} Eh，原子平均移动 ${r.rmsd.toFixed(2)} Å${r.converged ? '' : '，未完全收敛'}`;
            log(W.preNote, 'ok'); renderForm(); update();
          } catch (e) { st.textContent = '✕ ' + e.message; btn.disabled = false; }
        } }, icon('flask'), 'xTB 预优化');
        const undo = W.preUndo ? h('button', { class: 'btn sm ghost', 'data-k': 'wiz-xtb-undo', onclick: () => { W.raw = W.preUndo.raw; W.srcLabel = W.preUndo.src; W.preUndo = null; W.preNote = ''; renderForm(); update(); } }, icon('undo'), '恢复原结构') : null;
        out.push(...row('预优化', h('div', { class: 'inline', style: { justifyContent: 'flex-start', flexWrap: 'wrap' } }, btn, undo, st), '先用半经验方法把初始结构理顺，DFT 优化更快、更少不收敛；过渡态初猜请在“新建结构”的多组分页预优化（可保持反应距离）'));
      }
    }
    return out;
  }
  // ---------- Multiwfn：根据波函数来源找到对应的结构，显示在右侧 3D 预览 ----------
  async function loadMwfnStructure() {
    const p = W.P.multiwfn;
    let s = null, src = '';
    const tryFile = async (path) => { try { const r = await api.fs.read(path, { maxBytes: /\.(fchk|fch)$/i.test(path) ? 120 * 1048576 : 16 * 1048576, tail: /\.(log|out)$/i.test(path) }); return parseStructure(basename(path), r.text); } catch { return null; } };
    const fromDir = async (d, stem = null) => {
      let entries = []; try { entries = (await api.fs.list(d)).entries; } catch { return null; }
      const order = [stem && `${stem}.fchk`, stem && `${stem}.log`, stem && `${stem}.out`, 'job.fchk', 'job.log', 'job.out', stem && `${stem}.gjf`, 'job.gjf'].filter(Boolean);
      const names = entries.map(e => e.name);
      const cands = [...order.filter(n => names.includes(n)), ...names.filter(n => /\.(fchk|log|gjf|com)$/i.test(n) && !order.includes(n))];
      for (const n of cands) { const r = await tryFile(joinPath(d, n)); if (r) { src = relPath(state.root, joinPath(d, n)); return r; } }
      return null;
    };
    try {
      if (p.source === 'file' && p.wfnFile) {
        if (/\.(fchk|fch|molden)$/i.test(p.wfnFile)) { s = await tryFile(p.wfnFile); if (s) src = relPath(state.root, p.wfnFile); }
        if (!s) s = await fromDir(dirname(p.wfnFile), basename(p.wfnFile).replace(/\.[^.]+$/, ''));
      } else if (p.source === 'calc' && p.calcDir) s = await fromDir(p.calcDir);
      if (!s && W.fromLog?.text) { try { s = parseStructure(W.fromLog.title || 'job.log', W.fromLog.text); src = W.fromLog.remote ? '远程 ' + W.fromLog.path : relPath(state.root, W.fromLog.path); } catch { /* */ } }
    } catch { s = null; }
    W.mwfnStruct = s; W.mwfnStructSrc = s ? src : '';
    renderForm(); update();
  }
  // 描述需求 → 自动填写（规则即时识别；“AI 分析”调用大模型）
  const WIZ_KEYS = {
    gaussian: ['job', 'method', 'basis', 'dispersion', 'solvent', 'solventModel', 'charge', 'multiplicity', 'nproc', 'mem', 'extraRoute', 'walltime'],
    vasp: ['task', 'encut', 'kspacing', 'ispin', 'ivdw', 'gga', 'ldauText', 'dipole', 'ediffg', 'aimdT', 'aimdSteps', 'aimdPs', 'aimdPotim', 'nodes', 'ncore', 'walltime'],
    xtb: ['mode', 'gfn', 'solvent', 'solventModel', 'charge', 'uhf', 'optLevel', 'ewin', 'mdTemp', 'mdTime', 'nproc', 'walltime'],
    multiwfn: ['recipe', 'nproc'],
  };
  const intent = intentBox({
    software: () => W.sw, current: () => ({ ...P() }),
    context: () => (W.raw ? `${formula(W.raw)}，${W.raw.atoms.length} 个原子${W.raw.lattice ? `，${systemLabel(systemOf(W.raw))}` : '，分子'}` : '还没有选择结构'),
    placeholder: '用一句话描述需求，例如：M06-2X/def2-TZVP 优化加频率，SMD 水溶剂，带一个负电荷；或：Pt(111) 吸附 CO 固定晶胞弛豫，D3(BJ)，ENCUT 450',
    onSwitch: (sw) => { W.sw = sw; W.edited = {}; renderNav(); },
    onApply: (params) => {
      const p = P();
      for (const k of WIZ_KEYS[W.sw] || []) if (params[k] !== undefined) p[k] = k === 'ispin' ? params[k] : k === 'dipole' ? params[k] : params[k];
      if (W.sw === 'vasp' && params.aimdSteps !== undefined) p.aimdPs = '';              // 明确给了步数：不再按总时长换算
      renderForm(); update();
    },
  });
  function renderForm() {
    submitLabel();
    const f = h('div', { class: 'form' });
    f.append(h('div', { class: 'full' }, intent));
    if (W.sw !== 'multiwfn') f.append(...structureSection());
    const p = P();
    if (W.sw === 'gaussian') {
      const ne = W.raw ? electronCount(W.raw, +p.charge || 0) : null, spin = W.raw ? guessSpin(W.raw, +p.charge || 0) : null;
      f.append(h('h4', {}, 'Gaussian 计算'),
        ...row('任务', S('job', Object.entries(JOB_TYPES).map(([k, v]) => [k, v.label]))),
        ...row('方法 / 泛函', C('method', GAUSSIAN_METHODS), `共 ${GAUSSIAN_METHODS.reduce((n, g) => n + g.items.length, 0)} 种，点 ▾ 看全部；开壳层可写 U 前缀（如 UB3LYP）`),
        ...(methodInfo(p.method).noBasis ? row('基组', h('div', { class: 'muted' }, `${p.method} 自带基组，路由行只写方法名${methodInfo(p.method).composite ? '；复合方法本身包含优化与频率，不再加任务关键词' : ''}`))
          : row('基组', C('basis', GAUSSIAN_BASIS), '含重元素可用 def2 系列；Gen / GenECP 需在下方“附加段”写基组')),
        ...row('色散', (() => { const e = S('dispersion', GAUSSIAN_DISPERSION); e.addEventListener('change', () => renderForm()); return e; })(), dispersionNote(p.method, p.dispersion) ? `不会写入：${p.method} ${dispersionNote(p.method, p.dispersion)}` : null),
        ...row('溶剂', h('div', { class: 'inline' }, C('solvent', withGas(GAUSSIAN_SOLVENTS), { placeholder: '气相' }), S('solventModel', GAUSSIAN_SOLVENT_MODELS))),
        ...row('电荷 / 多重度', h('div', { class: 'inline' }, I('charge', { type: 'number' }), I('multiplicity', { type: 'number', placeholder: spin ? `自动：${spin.multiplicity}` : '自动' })), ne != null ? `电子数 ${ne}（${ne % 2 ? '奇数→多重度应为偶数' : '偶数→多重度应为奇数'}）${spin.note ? `；${spin.note}` : ''}` : null),
        ...row('核数 / 内存', h('div', { class: 'inline' }, I('nproc', { type: 'number', placeholder: String(Math.min(mergeProfile(profileOf()).coresPerNode, 32)) }), I('mem', { placeholder: '自动，如 32GB' }))),
        ...row('附加关键词', I('extraRoute', { placeholder: '如 Int=UltraFine  Pop=NBO  Stable=Opt' })),
        ...row('附加段', bind('extraSections', h('textarea', { rows: 3, placeholder: 'ModRedundant 扫描坐标 / Gen 基组 / 其他附加输入段' }, p.extraSections))),
        ...row('标题', I('title', { placeholder: '自动（只用英文）' })));
    } else if (W.sw === 'vasp') {
      const sys = W.raw?.lattice ? systemOf(W.raw) : null, isSlab = !!sys?.slab;
      const fn = VASP_FUNCTIONALS[p.gga] || {};
      f.append(h('h4', {}, '结构处理'));
      if (W.raw && !W.raw.lattice) f.append(...row('盒子', opIn('box', { step: 1, min: 8 }), '分子没有晶胞，将放入立方盒子（Å）'));
      if (W.raw?.lattice) {
        const sc = W.ops.supercell;
        const scIn = (i) => { const e = h('input', { type: 'number', min: 1, max: 8, value: sc[i] }); e.oninput = () => { W.ops.supercell[i] = Math.max(1, +e.value || 1); update(); }; return e; };
        f.append(...row('扩胞', h('div', { class: 'inline' }, scIn(0), scIn(1), scIn(2))),
          ...row('真空层', opIn('vacuum', { placeholder: isSlab ? '保持' : '体相（不加）', step: 1 }), isSlab ? '已识别为表面模型；填写数值可重设 c 方向真空层（Å）' : '填写数值会把体相变成表面（沿 c 方向加真空）'),
          ...row('固定底层', opIn('fixLayers', { min: 0, max: 10, step: 1 }), '按高度分层，固定最底部 N 层；化合物会自动补全到完整的结构单元'));
        const ads = select([['', '— 不加吸附物 —'], ...structFiles.filter(x => /\.(xyz|gjf|com|log)$/i.test(x.name)).map(x => [x.path, x.rel])], W.ops.adsorbatePath);
        ads.onchange = () => { W.ops.adsorbatePath = ads.value; loadAdsorbate(ads.value); };
        f.append(...row('吸附物', ads), ...(W.ops.adsorbatePath ? row('吸附高度', opIn('height', { step: 0.1 }), '放在表面最高原子（靠近中心的 top 位）正上方，单位 Å；第一个原子为锚点') : []));
      }
      f.append(h('h4', {}, 'VASP 计算'),
        ...row('任务', S('task', Object.entries(TASKS).map(([k, v]) => [k, v.label]))),
        ...row('泛函', (() => { const e = S('gga', vaspFunctionalOptions()); e.addEventListener('change', () => renderForm()); return e; })(), fn.hybrid ? '杂化泛函计算量约为 PBE 的数十倍；建议先用 PBE 弛豫并做静态自洽，再从它的波函数开始' : null),
        ...row('色散修正', fn.vdw ? h('div', { class: 'muted' }, `${fn.label} 已含非局域色散，不再加 IVDW`) : S('ivdw', VASP_IVDW), !fn.vdw && !fn.d3 && [11, 12].includes(+p.ivdw) ? `不会写入：VASP 没有 ${fn.label} 的 D3 参数` : null),
        ...row('ENCUT', I('encut', { type: 'number', placeholder: '自动：520（提交前按 POTCAR 复核）' })),
        ...row('k 点间距', I('kspacing', { type: 'number', step: 0.01, placeholder: sys ? `自动：${defaultKspacing(sys, p.task)}` : '自动' }), '1/Å，越小越密；有真空的方向自动只取 1 个 k 点。正式计算前请做 k 点收敛测试'),
        ...row('自旋', S('ispin', [['auto', '自动（磁性元素、自由基和 O₂ 打开）'], [1, '关闭 ISPIN=1'], [2, '开启 ISPIN=2']])),
        ...row('展宽', S('smearing', [['auto', sys ? `自动（${sys.metal ? '金属：1' : '化合物 / 分子：0'}）` : '自动'], [0, 'Gaussian (0)'], [1, 'Methfessel-Paxton (1)'], [2, 'Methfessel-Paxton 二阶 (2)'], [-1, 'Fermi (-1)'], [-5, '四面体 Blöchl (-5)']])),
        ...row('偶极修正', S('dipole', [['auto', '自动（表面开）'], ['on', '开启'], ['off', '关闭']])),
        ...row('DFT+U', I('ldauText', { placeholder: '如 Fe:5.3, Co:3.3（留空不加）' })),
        ...row('收敛 EDIFFG', I('ediffg', { type: 'number', step: 0.01 })));
      if (p.task === 'aimd') f.append(h('h4', {}, 'AIMD'), ...row('温度 (K)', I('aimdT', { type: 'number' })), ...row('步数', (() => { const e = I('aimdSteps', { type: 'number', placeholder: p.aimdPs ? `自动：${aimdPlan(W.raw, { ps: p.aimdPs, potim: p.aimdPotim }).steps}（总时长 ${p.aimdPs} ps）` : '5000' }); if (p.aimdPs) e.value = ''; e.addEventListener('input', () => { p.aimdPs = ''; }); return e; })()),
        ...row('步长 POTIM', I('aimdPotim', { type: 'number', step: 0.1, placeholder: '自动（含 H 0.5 fs，否则 1 fs）' })), ...row('热浴', S('thermostat', [['nose', 'Nosé-Hoover'], ['andersen', 'Andersen'], ['langevin', 'Langevin']])));
      if (p.task === 'band') f.append(...row('高对称路径', S('bandPath', [['auto', '自动（按晶胞识别）'], ...Object.keys(BAND_PATHS)])));
      // DOS / 能带从前一步取 CHGCAR；杂化泛函从 PBE 的 WAVECAR 开始（可选，收敛更快）
      if (fn.hybrid || (['dos', 'band'].includes(p.task) && !fn.scf)) f.append(...row('前一步目录', I('chgcarFrom', { placeholder: '超算上静态自洽的目录，如 ~/proj/static' }), fn.hybrid ? '可选：作业开始前把那里 PBE 的 WAVECAR 复制过来，收敛更快' : '作业开始前会把那里的 CHGCAR 复制过来'));
      f.append(h('h4', {}, '资源'), ...row('节点数', I('nodes', { type: 'number', placeholder: String(mergeProfile(profileOf()).nodes) })), ...row('NCORE', I('ncore', { type: 'number', placeholder: '不设置' })),
        ...row('其他标签', bind('extraText', h('textarea', { rows: 2, placeholder: '每行一个，如 NELM = 200' }, p.extraText))));
    } else if (W.sw === 'xtb') {
      const crest = String(p.mode).startsWith('crest');
      f.append(h('h4', {}, 'xTB / CREST 计算'),
        ...row('任务', S('mode', Object.entries(XTB_MODES).map(([k, v]) => [k, v.label]))),
        ...row('方法', S('gfn', [[2, 'GFN2-xTB（推荐）'], [1, 'GFN1-xTB'], [0, 'GFN0-xTB'], ['ff', 'GFN-FF（力场）']])),
        ...row('电荷 / 未成对电子', h('div', { class: 'inline' }, I('charge', { type: 'number' }), I('uhf', { type: 'number', placeholder: W.raw ? `自动：${guessSpin(W.raw, +p.charge || 0).multiplicity - 1}` : '自动' }))),
        ...row('溶剂', h('div', { class: 'inline' }, S('solvent', [['', '气相'], ...XTB_SOLVENTS.map(([k, cn]) => [k, `${k}（${cn}）`])]), S('solventModel', [['alpb', 'ALPB'], ['gbsa', 'GBSA']]))));
      if (!crest) f.append(...row('优化精度', S('optLevel', OPT_LEVELS)));
      if (p.mode === 'crest') f.append(...row('能量窗口', I('ewin', { type: 'number' }), 'kcal/mol，保留该窗口内的构象'));
      if (p.mode === 'crest_qcg') {
        // 第一次切到 QCG 时，外层隐式溶剂默认与显式溶剂一致（之后可改）
        if (!W.qcgInit) { W.qcgInit = true; if (!p.solvent && QCG_SOLVENTS[p.qcgSolvent]) { p.solvent = QCG_SOLVENTS[p.qcgSolvent]; queueMicrotask(() => { renderForm(); update(); }); } }
        const sv = select(Object.keys(QCG_SOLVENTS), p.qcgSolvent); sv.setAttribute('data-k', 'qcg-solvent');
        sv.onchange = () => { p.qcgSolvent = sv.value; if (QCG_SOLVENTS[sv.value] !== undefined) p.solvent = QCG_SOLVENTS[sv.value]; renderForm(); update(); };
        const ens = h('input', { type: 'checkbox', checked: !!p.qcgEnsemble, 'data-k': 'qcg-ensemble' }); ens.onchange = () => { p.qcgEnsemble = ens.checked; update(); };
        const nofix = h('input', { type: 'checkbox', checked: !!p.qcgNofix }); nofix.onchange = () => { p.qcgNofix = nofix.checked; update(); };
        f.append(h('h4', {}, '显式溶剂（QCG）'),
          ...row('溶剂分子', sv, '溶质（当前结构）周围逐个“长”出溶剂分子，位置由 xTB 能量决定，比按规则摆放更符合物理；外层同时用 ALPB 隐式溶剂'),
          ...row('溶剂分子数', I('nsolv', { type: 'number', min: 1, max: 300, 'data-k': 'qcg-nsolv' }), '第一溶剂层：水合小离子 6–12 个；完整溶剂壳层通常要几十个（几十个以上建议方法选 GFN-FF）'),
          ...row('', h('label', { class: 'check' }, ens, '生长后再做团簇系综采样（--ensemble，耗时更长，得到多个低能团簇）')),
          ...row('', h('label', { class: 'check' }, nofix, '溶质也可以动（--nofix；默认在水中固定溶质）')));
      }
      if (p.mode === 'md') f.append(...row('温度 / 时长', h('div', { class: 'inline' }, I('mdTemp', { type: 'number' }), I('mdTime', { type: 'number' })), 'K / ps'));
      f.append(...row('线程数', I('nproc', { type: 'number', placeholder: String(Math.min(mergeProfile(profileOf()).coresPerNode, 16)) })), ...row('附加参数', I('extra', { placeholder: '如 --cycles 500' })));
    } else if (W.sw === 'multiwfn') {
      const calcOpts = [['', '— 选择 —'], ...gaussDirs.map(d => [d, relPath(state.root, d) || '（项目根目录）'])];
      const src = S('source', [['file', '波函数文件（fchk / wfn / molden / chk）'], ['calc', '项目中的 Gaussian 计算目录'], ['remote', '超算上的文件路径']]);
      src.addEventListener('change', () => { renderForm(); loadMwfnStructure(); });
      f.append(h('h4', {}, '波函数来源'), ...row('来源', src));
      if (p.source === 'calc') { const sel = S('calcDir', calcOpts); sel.addEventListener('change', () => loadMwfnStructure()); f.append(...row('Gaussian 目录', sel, '会在其中新建子目录，读取上级目录的 .fchk（Gaussian 脚本已自动 formchk）')); }
      if (p.source === 'file') {
        const cur = p.wfnFile ? h('div', { class: 'wz-cur', title: p.wfnFile }, icon('file'), h('span', { class: 'ell' }, relPath(state.root, p.wfnFile) || p.wfnFile)) : h('div', { class: 'wz-cur empty' }, '还没有选择波函数文件');
        const pick = h('button', { class: 'btn sm primary', 'data-k': 'wiz-pick-wfn', onclick: async () => { const r = await pickFile({ kind: 'wavefunction', current: p.wfnFile || null }); if (r) { p.wfnFile = r.path; W.folderTouched = false; W.folder = ''; renderForm(); update(); loadMwfnStructure(); } } }, icon('folder'), p.wfnFile ? '换一个…' : '选择波函数文件…');
        f.append(h('div', { class: 'full wz-src' }, cur, h('div', { class: 'inline', style: { justifyContent: 'flex-start' } }, pick)), h('div', { class: 'full hint' }, 'fchk / wfn / wfx / molden；.chk 会先 formchk。本机还没有、只在超算上的波函数，选“超算上的文件路径”，运行时会自动下载'));
      }
      if (p.source === 'remote') {
        const cur = p.remotePath ? h('div', { class: 'wz-cur remote', title: p.remotePath }, icon('server'), h('span', { class: 'ell' }, p.remotePath)) : h('div', { class: 'wz-cur empty' }, '还没有选择超算上的波函数文件');
        const pick = h('button', { class: 'btn sm primary', 'data-k': 'wiz-pick-remote', onclick: async () => {
          const { pickRemoteFile } = await import('./picker.js');
          const r = await pickRemoteFile({ start: p.remotePath ? p.remotePath.replace(/\/[^/]+$/, '') : null });
          if (r) { p.remotePath = r.path; renderForm(); update(); }
        } }, icon('server'), p.remotePath ? '换一个…' : '浏览超算…');
        const ri = I('remotePath', { placeholder: '或直接输入完整路径：/share/home/you/calc/opt/xxx.fchk', class: 'mono' });
        f.append(h('div', { class: 'full wz-src' }, cur, h('div', { class: 'inline', style: { justifyContent: 'flex-start' } }, pick)), ...row('远程路径', ri),
          h('div', { class: 'full hint' }, multiwfnLocal() ? '本机运行时：先问你下载到哪个文件夹、叫什么名字，再下载；只有 .chk 时会先确认是否在超算上 formchk。' : '在超算运行时直接读取这个文件。'));
      }
      // 结构：来自 fchk / 同目录的 log / gjf，或结果页传入的 log
      f.append(...row('结构', h('div', { class: 'muted' }, W.mwfnStruct ? `${formula(W.mwfnStruct)} · ${W.mwfnStruct.atoms.length} 原子（来自 ${W.mwfnStructSrc}），见右侧“3D 预览”` : '选好波函数后自动显示对应的结构')));
      f.append(h('h4', {}, '分析'), ...row('分析内容', S('recipe', Object.entries(RECIPES).map(([k, v]) => [k, v.label + (v.verified ? '' : '（需核对）')]))));
      if (p.recipe === 'custom') f.append(...row('命令序列', bind('customSeq', h('textarea', { rows: 5, placeholder: '每行一个菜单输入，例如：\n7\n11\n1\nn\n0\nq' }, p.customSeq))));
      f.append(...row('线程数', I('nproc', { type: 'number', placeholder: String(Math.min(mergeProfile(profileOf()).coresPerNode, 16)) })));
      f.append(...row('运行位置', h('div', { class: 'muted' }, multiwfnLocal() ? '本机（波函数不在本机时会提示从超算下载；可在“设置 → 本机程序”中修改）' : '超算（作业脚本 job.sh；可在“设置 → 本机程序”中改为本机）')));
      const outRel = W.folder || W.autoFolder || '';
      W.outCode = h('code', { class: 'mono' }, (outRel || '…') + '/');
      f.append(...row('结果保存到', h('div', { class: 'wz-out' }, W.outCode, h('span', { class: 'dim' }, multiwfnLocal() ? 'multiwfn.out 以及生成的 .cub / .txt 等文件都写在这个文件夹；完成后结果页会列出这些文件，cube 可直接查看等值面' : '作业结束后点“下载”，multiwfn.out、.cub/.cube、.txt 等会下载到这个文件夹'))));
    }
    // 名称与保存位置
    const nameIn = h('input', { type: 'text', value: W.name, placeholder: '自动（英文、数字、下划线）' }); nameIn.oninput = () => { W.name = nameIn.value; W.nameTouched = !!nameIn.value; update(); };
    W.nameInput = nameIn;
    const hasInput = W.sw === 'gaussian' || W.sw === 'xtb';
    const baseIn = h('input', { type: 'text', class: 'mono', value: W.base || '', placeholder: '同计算名称', 'data-k': 'wz-base' }); baseIn.oninput = () => { W.base = baseIn.value.trim(); update(); };
    const scriptIn = h('input', { type: 'text', class: 'mono', value: W.script || '', placeholder: '计算名称.sh', 'data-k': 'wz-script' }); scriptIn.oninput = () => { W.script = scriptIn.value.trim(); update(); };
    W.baseInput = baseIn; W.scriptInput = scriptIn;
    f.append(h('h4', {}, '保存'), ...row('计算名称', nameIn, '也是超算上的作业名，只用英文、数字、. _ -'),
      ...(hasInput ? row(W.sw === 'gaussian' ? '输入文件名' : '结构文件名', h('div', { class: 'inline' }, baseIn, h('span', { class: 'mono dim', style: { flex: 'none' } }, W.sw === 'gaussian' ? '.gjf' : '.xyz')), W.sw === 'gaussian' ? '输出相应为 名称.log / .chk / .fchk，方便以后认出是哪个计算' : null) : []),
      ...row('作业脚本名', scriptIn),
      ...row('保存位置', h('div', { class: 'muted' }, '点“保存”时在项目文件夹树里选择（可新建文件夹、可选是否建子文件夹），并再次确认文件名')),
      ...row('时长上限', bind('walltime', h('input', { type: 'text', value: P().walltime || '', placeholder: mergeProfile(profileOf()).walltime }))));
    formBox.innerHTML = ''; formBox.append(f);
  }

  // ---------- 生成与预览 ----------
  function optsFor() {
    const p = { ...P() };
    if (W.sw === 'gaussian') { if (p.multiplicity === '') delete p.multiplicity; if (p.nproc === '') delete p.nproc; if (!p.mem) delete p.mem; p.charge = +p.charge || 0; }
    if (W.sw === 'vasp') {
      const o = { task: p.task, gga: p.gga, ivdw: +p.ivdw || 0, kspacing: +p.kspacing || null, ispin: p.ispin, smearing: p.smearing, ediffg: +p.ediffg || -0.02, bandPath: p.bandPath, walltime: p.walltime,
        dipole: p.dipole === 'on' ? true : p.dipole === 'off' ? false : 'auto', potcarMap: potcarMap() };
      if (p.encut) o.encut = +p.encut; if (p.ncore) o.ncore = +p.ncore; if (p.nodes) o.nodes = +p.nodes;
      if (p.ldauText.trim()) { const U = {}; for (const m of p.ldauText.matchAll(/([A-Z][a-z]?)\s*[:=]\s*([\d.]+)/g)) U[m[1]] = +m[2]; o.ldau = { enabled: true, U }; }
      if (p.task === 'aimd') o.aimd = { temperature: +p.aimdT || 300, steps: +p.aimdSteps || 5000, ps: +p.aimdPs || null, potim: p.aimdPotim === '' ? null : +p.aimdPotim, thermostat: p.thermostat };
      const extra = {}; for (const l of (p.extraText || '').split('\n')) { const m = l.match(/^\s*([A-Za-z_0-9]+)\s*=\s*(.+?)\s*$/); if (m) extra[m[1].toUpperCase()] = m[2]; }
      o.extra = extra; o.chgcarFrom = p.chgcarFrom;
      return o;
    }
    if (W.sw === 'xtb') { p.charge = +p.charge || 0; p.uhf = p.uhf === '' ? null : +p.uhf; if (p.nproc === '') delete p.nproc; p.gfn = p.gfn === 'ff' ? 'ff' : +p.gfn; }
    if (W.sw === 'multiwfn') {
      const o = { recipe: p.recipe, walltime: p.walltime }; if (p.nproc) o.nproc = +p.nproc;
      if (p.recipe === 'custom') o.customSeq = p.customSeq.split('\n').map(s => s.trim()).filter(Boolean);
      if (p.source === 'calc' && p.calcDir) o.wavefunction = '../job.fchk';
      if (p.source === 'file' && p.wfnFile) {
        const n = basename(p.wfnFile);
        // 计算文件夹建在波函数所在目录下时，直接用 ../文件名（不复制大文件）
        const up = wfnIsParent() ? '../' : '';
        if (/\.chk$/i.test(n)) { o.fromChk = up + n; o.wavefunction = up + n.replace(/\.chk$/i, '.fchk'); } else o.wavefunction = up + n;
      }
      if (p.source === 'remote' && p.remotePath) o.wavefunction = p.remotePath;
      return o;
    }
    return p;
  }
  const update = debounce(() => build(), 200);
  async function build() {
    W.issues = [];
    try {
      if (W.sw !== 'multiwfn' && !W.raw) { W.files = {}; W.final = null; renderPreview('请先选择结构文件（左侧“来源”）'); return; }
      let s = W.raw, notes = [];
      if (W.sw === 'vasp' && s) {
        const r = transformStructure(s, { box: !s.lattice ? (+W.ops.box || 15) : null, supercell: s.lattice ? W.ops.supercell : null, vacuum: s.lattice ? W.ops.vacuum : '', adsorbate: W.adsorbate, height: W.ops.height, fixLayers: s.lattice ? W.ops.fixLayers : 0 });
        s = r.structure; notes = r.notes;
      }
      W.final = W.sw === 'multiwfn' ? W.mwfnStruct : s;
      const opts = optsFor();
      if (W.sw === 'multiwfn' && P().source === 'calc' && P().calcDir) {
        try { const meta = JSON.parse((await api.fs.read(joinPath(P().calcDir, 'qf_calc.json'))).text); if (meta.input) opts.wavefunction = '../' + meta.input.replace(/\.(gjf|com)$/i, '.fchk'); } catch { /* */ }
      }
      if (W.name) opts.name = W.name;
      opts.base = W.base || '@name'; opts.scriptName = W.script || '@name';
      if (!W.name && W.sw === 'multiwfn') opts.name = 'mwfn_' + (P().recipe || 'job');
      if (W.sw === 'xtb' && opts.mode === 'crest_qcg') opts.qcgSolventXyz = await qcgSolventXyz(P().qcgSolvent || '水');
      const r = prepareCalc(W.sw, s, opts, profileOf());
      W.files = r.files; W.meta = r.meta;
      for (const [k, v] of Object.entries(W.edited)) if (k in W.files) W.files[k] = v;
      W.issues = [...notes.map(n => ({ level: 'info', msg: '结构：' + n })), ...r.issues];
      // 计算名称与文件夹会出现在超算的目录名和作业名里：只用英文、数字、. _ -
      if (W.name && !SAFE_NAME.test(W.name)) W.issues.unshift({ level: 'error', msg: `计算名称“${W.name}”含中文、空格或特殊字符，超算上的作业名和目录名只能用英文、数字、. _ -`, fix: `改为 ${safeFileName(W.name, r.name)}` });
      if (W.folder && W.folder.split('/').some(seg => seg && !SAFE_NAME.test(seg))) W.issues.unshift({ level: 'error', msg: `文件夹“${W.folder}”含中文、空格或特殊字符`, fix: `改为 ${W.folder.split('/').map(x => safeFileName(x, 'calc')).join('/')}` });
      if (P().title && !isAscii(P().title)) W.issues.unshift({ level: 'warning', msg: '标题含中文，生成文件时已自动转成英文', fix: '标题只用英文' });
      revalidateEdited();
      if (!W.nameTouched && W.nameInput) W.nameInput.placeholder = r.name;
      W.autoName = r.name;
      if (W.baseInput) W.baseInput.placeholder = r.meta.input ? r.meta.input.replace(/\.[^.]+$/, '') : (W.sw === 'xtb' ? r.name : '');
      if (W.scriptInput) W.scriptInput.placeholder = r.meta.script;
      W.autoFolder = defaultFolder(r.name);
      if (W.folderInput) W.folderInput.placeholder = W.autoFolder;
      if (W.outCode) W.outCode.textContent = (W.folder || W.autoFolder || '…') + '/';
      renderPreview();
    } catch (e) { W.files = {}; renderPreview('生成失败：' + e.message); }
  }
  async function locateWavefunction() {
    const p = W.P.multiwfn;
    if (wfnPath) { p.source = 'file'; p.wfnFile = wfnPath; return; }
    const L = fromLog; const stem = basename(L.path).replace(/\.(log|out)$/i, '');
    if (!L.remote) {
      const d = dirname(L.path);
      let names = []; try { names = (await api.fs.list(d)).entries.map(e => e.name); } catch { /* */ }
      const hit = [`${stem}.fchk`, `${stem}.fch`, 'job.fchk', `${stem}.chk`, 'job.chk', ...names.filter(n => /\.(fchk|fch)$/i.test(n)), ...names.filter(n => /\.chk$/i.test(n))].find(n => names.includes(n));
      if (hit) { p.source = 'file'; p.wfnFile = joinPath(d, hit); return; }
      if (names.includes('qf_calc.json')) { p.source = 'calc'; p.calcDir = d; return; }
      // 本地没有波函数：按作业记录找到超算上的目录
      const j = state.jobs.find(x => x.localDir === d && x.remoteDir);
      if (j) { p.source = 'remote'; p.remotePath = `${j.remoteDir}/${stem}.fchk`; toast('本机没有这个计算的 .fchk，已填写超算上的路径（运行时自动下载，只有 .chk 时先 formchk）', 'info', 6000); return; }
      p.source = 'file'; toast(`在 ${relPath(state.root, d) || '该目录'} 里没有找到 .fchk / .chk，请选择波函数文件`, 'warn', 6000);
    } else { p.source = 'remote'; p.remotePath = L.path.replace(/\/[^/]+$/, '') + `/${stem}.fchk`; }
  }
  function wfnIsParent() {
    const p = W.P.multiwfn; if (p.source !== 'file' || !p.wfnFile || !state.root) return false;
    const rel = (W.folder || defaultFolder('')).replace(/^\/+|\/+$/g, '');
    const tgt = W.target || joinPath(state.root, ...rel.split('/').filter(Boolean));
    return dirname(tgt) === dirname(p.wfnFile);
  }
  function defaultFolder(name) {
    if (W.sw === 'multiwfn' && P().source === 'calc' && P().calcDir) return (relPath(state.root, P().calcDir) ? relPath(state.root, P().calcDir) + '/' : '') + 'mwfn_' + (P().recipe || 'job');
    if (W.sw === 'multiwfn' && P().source === 'file' && P().wfnFile && String(P().wfnFile).startsWith(String(state.root))) { const d = relPath(state.root, dirname(P().wfnFile)); return (d && d !== dirname(P().wfnFile) ? d + '/' : '') + 'mwfn_' + (P().recipe || 'job'); }
    if (W.sw === 'multiwfn' && W.fromLog && !W.fromLog.remote) { const d = relPath(state.root, dirname(W.fromLog.path)); return (d ? d + '/' : '') + 'mwfn_' + (P().recipe || 'job'); }
    const base = dir && dir !== state.root ? relPath(state.root, dir) + '/' : '';
    return base + name;
  }
  function revalidateEdited() {
    if (!Object.keys(W.edited).length) return;
    const extra = [];
    for (const k of Object.keys(W.edited)) {
      if (/\.gjf$/i.test(k)) { W.issues = W.issues.filter(i => i.file !== k); extra.push(...validateGaussianInput(W.files[k], { nodeMemGB: mergeProfile(profileOf()).memPerNodeGB }).map(i => ({ ...i, file: k }))); }
    }
    if (['INCAR', 'KPOINTS', 'POSCAR'].some(k => W.edited[k] != null)) {
      W.issues = W.issues.filter(i => i.prep || !['INCAR', 'KPOINTS', 'POSCAR'].includes(i.file));
      extra.push(...validateVaspInputs({ INCAR: W.files.INCAR, KPOINTS: W.files.KPOINTS, POSCAR: W.files.POSCAR }));
    }
    W.issues.push(...extra);
  }
  function renderPreview(msg = null) {
    ftabs.innerHTML = '';
    const names = Object.keys(W.files);
    const tabs = [...(W.final ? ['__struct'] : []), ...names];
    if (!tabs.includes(W.curFile)) W.curFile = names.find(n => !/qf_calc|job\.sh/.test(n)) || tabs[0];
    for (const n of tabs) ftabs.append(h('div', { class: W.curFile === n ? 'on' : '', onclick: () => { W.curFile = n; renderPreview(); } }, n === '__struct' ? '3D 预览' : n + (W.edited[n] != null ? ' ●' : '')));
    prevArea.innerHTML = '';
    if (msg) prevArea.append(h('div', { class: 'empty', style: { margin: 'auto' } }, msg));
    else if (W.curFile === '__struct') { prevArea.append(miniHost, miniInfo); drawMini(); }
    else {
      ta.value = W.files[W.curFile] ?? '';
      ta.readOnly = W.curFile === 'qf_calc.json';
      ta.oninput = () => { W.edited[W.curFile] = ta.value; W.files[W.curFile] = ta.value; renderIssuesSoon(); };
      prevArea.append(ta);
      if (W.edited[W.curFile] != null) prevArea.append(h('div', { style: { padding: '4px 12px' } }, h('span', { class: 'muted' }, '已手动修改，参数变化不会覆盖该文件 · '), h('a', { href: '#', onclick: (e) => { e.preventDefault(); delete W.edited[W.curFile]; build(); } }, '恢复自动生成')));
    }
    renderIssues();
    const errs = W.issues.filter(i => i.level === 'error').length;
    btnSave.disabled = btnSubmit.disabled = !names.length;
    btnSubmit.title = errs ? `有 ${errs} 个错误，建议先修正` : '';
  }
  const renderIssuesSoon = debounce(() => { revalidateEdited(); renderIssues(); ftabs.querySelectorAll('div').forEach(d => { if (d.textContent === W.curFile) d.textContent = W.curFile + ' ●'; }); }, 400);
  function renderIssues() {
    issuesBox.innerHTML = '';
    const order = { error: 0, warning: 1, info: 2 };
    const list = [...W.issues].sort((a, b) => order[a.level] - order[b.level]);
    if (!list.length && Object.keys(W.files).length) issuesBox.append(h('div', { class: 'issue info' }, h('div', {}, '校验通过，没有发现问题')));
    for (const i of list) {
      const acts = [];
      // 自旋态：直接点选一个候选；能带：换成原胞
      if (i.kind === 'spin') acts.push(...i.options.map(o => h('button', { class: 'btn sm', 'data-k': 'spin-opt', onclick: () => { if (W.sw === 'gaussian') W.P.gaussian.multiplicity = o.multiplicity; else W.P.xtb.uhf = o.multiplicity - 1; renderForm(); update(); } }, `多重度 ${o.multiplicity}${o.label ? `（${o.label}）` : ''}`)));
      if (i.kind === 'primitive') acts.push(h('button', { class: 'btn sm', 'data-k': 'to-primitive', onclick: () => { const r = primitiveCell(W.raw); if (!r) return toast('扩胞倍数请先改回 1×1×1', 'warn'); W.raw = r.structure; W.srcLabel += '（原胞）'; W.ops.supercell = [1, 1, 1]; renderForm(); update(); } }, '换成原胞'));
      // 一键修复：重元素 / 镧系改用 GenECP（轻元素保留原基组，重元素用内置 SDD 赝势）
      if (i.genecp && W.sw === 'gaussian') acts.push(h('button', { class: 'btn sm', 'data-k': 'fix-genecp', onclick: async () => {
        const { genEcpDialog } = await import('./basisdlg.js');
        const g = await genEcpDialog(i.genecp); if (!g) return;
        const p = W.P.gaussian; p.basis = g.keyword; p.extraSections = [p.extraSections && !/\*{4}/.test(p.extraSections) ? p.extraSections.trim() : '', g.text].filter(Boolean).join('\n\n');
        delete W.edited[Object.keys(W.files).find(n => /\.gjf$/i.test(n))]; renderForm(); update(); toast(`已改为 ${g.keyword}：附加段里写好了基组与赝势，可以按需要修改`, 'ok', 5000);
      } }, '改为 GenECP…'));
      // 规则给出的其他一键修复（直接改生成的输入文件）
      if (i.edit && i.file && W.files[i.file] != null && !/很大的基组/.test(i.msg)) acts.push(h('button', { class: 'btn sm', 'data-k': 'wiz-fix', onclick: async () => {
        const { applyEdit } = await import('../../core/rules/engine.js');
        W.files[i.file] = W.edited[i.file] = applyEdit(W.files[i.file], i.edit); revalidateEdited(); renderPreview();
      } }, i.edit.label || '一键修复'));
      if (/很大的基组/.test(i.msg) && W.sw === 'gaussian') acts.push(h('button', { class: 'btn sm', onclick: () => { W.P.gaussian.basis = 'def2TZVP'; renderForm(); update(); } }, '改用 def2-TZVP'), h('button', { class: 'btn sm', onclick: () => { W.P.gaussian.basis = 'def2SVP'; renderForm(); update(); } }, '改用 def2-SVP'));
      issuesBox.append(h('div', { class: 'issue ' + i.level }, h('div', {}, h('div', {}, (i.file ? `[${i.file}] ` : '') + i.msg), i.fix ? h('div', { class: 'fix' }, '建议：' + i.fix) : null, acts.length ? h('div', { class: 'acts', style: { display: 'flex', gap: '6px', marginTop: '6px' } }, ...acts) : null)));
    }
  }
  function drawMini() {
    const s = W.final; if (!s) return;
    requestAnimationFrame(() => {
      if (!W.mini) W.mini = miniViewer(miniHost);
      W.mini.update(s);
      const lp = s.lattice ? latticeParams(s.lattice) : null;
      const nf = s.atoms.filter(a => a.fix?.some(Boolean)).length;
      miniInfo.textContent = `${formula(s)}，${s.atoms.length} 个原子${lp ? `，a=${lp.a.toFixed(3)} b=${lp.b.toFixed(3)} c=${lp.c.toFixed(3)} Å` : ''}${nf ? `，固定 ${nf} 个（灰色）` : ''}`;
    });
  }

  // ---------- 保存 ----------
  async function save(submit) {
    if (!Object.keys(W.files).length) return;
    // 名称、文件夹含中文或空格时不保存（会成为超算上的目录名和作业名）
    const nameErr = W.issues.find(i => /计算名称|文件夹“/.test(i.msg));
    if (nameErr) { toast(nameErr.msg + (nameErr.fix ? '。' + nameErr.fix : ''), 'warn', 7000); W.nameInput?.focus(); return; }
    // 非输入文件类的错误（如结构问题）先确认；输入文件本身的错误在写入前由规则库统一拦截（可一键修复）
    const errs = W.issues.filter(i => i.level === 'error' && (i.prep || !(i.file && checkable(i.file))));
    if (errs.length && !(await confirmDialog('存在错误', `校验发现 ${errs.length} 个错误：\n\n${errs.map(e => '• ' + e.msg).join('\n')}\n\n仍要保存${submit ? '并提交' : ''}吗？`, { ok: '仍然保存', danger: true }))) return;
    // 选择保存位置与文件名（文件夹树、可新建文件夹、可选子文件夹），确认后按新名称重新生成文件
    const { saveCalcDialog } = await import('./savedlg.js');
    const auto = (W.folder || W.autoFolder || W.meta?.name || 'calc').replace(/^[\\/]+|[\\/]+$/g, '');
    const autoParent = auto.includes('/') ? auto.replace(/\/[^/]+$/, '') : '';
    const inputExt = W.sw === 'gaussian' ? '.gjf' : W.sw === 'xtb' ? '.xyz' : null;
    const curInput = Object.keys(W.files).find(n => (inputExt && n.endsWith(inputExt)));
    const pick = await saveCalcDialog({ software: W.sw, calcName: W.meta?.name || W.autoName || 'calc', inputBase: curInput ? curInput.replace(/\.[^.]+$/, '') : null, inputExt,
      scriptName: W.meta?.script || 'job.sh', defaultDir: autoParent, subfolder: lastSub ?? true, subName: auto.split('/').pop(), fixedFiles: Object.keys(W.files).filter(n => n !== curInput && n !== W.meta?.script && n !== 'qf_calc.json'), submit });
    if (!pick) return;
    lastSub = pick.sub;
    const oldNames = { input: curInput, script: W.meta?.script };
    W.name = pick.name; W.nameTouched = true; W.base = pick.base || ''; W.script = pick.script; W.target = pick.dir;
    // 手动改过的文件随新文件名一起保留
    const ed = {}; for (const [k, v] of Object.entries(W.edited)) ed[k === oldNames.input && inputExt ? W.base + inputExt : k === oldNames.script ? W.script : k] = v; W.edited = ed;
    await build();
    // 写入前强制检查（规则库）：有错误时可一键修复，修好才保存；确认误报才能“仍然保存”
    const g = await gateFiles(W.files, { action: submit ? '保存并提交' : '保存' });
    if (!g.ok) return;
    for (const n of g.changed) { W.files[n] = g.files[n]; W.edited[n] = g.files[n]; }
    const rel = pick.rel;
    const target = pick.dir;
    for (const [n, t] of Object.entries(W.files)) await api.fs.write(joinPath(target, n), t);
    if (W.sw === 'multiwfn' && P().source === 'file' && P().wfnFile && !(dirname(target) === dirname(P().wfnFile))) await api.fs.copy(P().wfnFile, target);
    await api.provenance.append(state.root, { action: 'create', by: 'wizard', software: W.sw, folder: rel, files: Object.keys(W.files), source: W.srcLabel || null });
    log(`已生成计算 ${rel || '（项目根目录）'}：${Object.keys(W.files).join('、')}`, 'ok');
    m.close();
    expand(target); let p = target; while (p.length > state.root.length) { expand(p); p = dirname(p); }
    await refreshExplorer();
    const main = Object.keys(W.files).find(n => /\.gjf$|^INCAR$|\.xyz$|mwfn_cmds/.test(n));
    if (main) await openFile(joinPath(target, main));
    toast(`已保存到 ${rel || '项目根目录'}：${Object.keys(W.files).filter(n => n !== 'qf_calc.json').join('、')}`, 'ok', 6000);
    if (submit) { try { await submitDir(target); } catch { /* 已提示 */ } }
  }

  // 从 Gaussian 结果页 / .fchk 进入 Multiwfn：自动定位波函数
  // 远程面板右键 .fchk / .chk / .log：波函数来源设为“超算上的文件路径”；能对应到本地计算目录时，结果默认放在那里
  if (software === 'multiwfn' && remoteWfn) {
    const p = W.P.multiwfn; p.source = 'remote'; p.remotePath = remoteWfn.path;
    const rdir = remoteWfn.path.replace(/\/[^/]+$/, '');
    const j = state.jobs.find(x => x.remoteDir === rdir && x.localDir);
    if (j && !dir) dir = j.localDir;
    const logPath = remoteWfn.fromLog || remoteWfn.path.replace(/\.(fchk|fch|chk)$/i, '.log');
    try { const r = await api.ssh.read(remoteWfn.sid || state.serverId, logPath, { maxBytes: 3 * 1048576, tail: true }); W.fromLog = { path: logPath, remote: remoteWfn.sid || state.serverId, title: basename(logPath), text: r.text }; } catch { /* 没有对应的 log：不显示结构 */ }
  }
  if (software === 'multiwfn' && (fromLog || wfnPath)) await locateWavefunction();
  renderNav(); renderForm();
  if (software === 'multiwfn') loadMwfnStructure();
  if (structurePath) await loadStructure(structurePath);
  else if (structureText) await loadStructure(null, structureText, structureName || 'structure.xyz');
  else {
    const t = state.tabs.find(x => x.id === state.active && x.kind === 'structure');
    if (t) await loadStructure(t.untitled ? null : t.path, t.model.getValue(), t.title);
  }
  if (W.raw?.lattice && software === 'gaussian' && !structurePath) { /* 保持用户选择 */ }
  build();
  return W;
}
void esc; void select;
