// 新建结构：分子（SMILES / 名称 / 常用分子）、晶体（材料库 / 原型）、表面（Miller 指数）、吸附
// 同一套函数供“新建结构”对话框与 AI 工具使用
import { h, $, icon, joinPath, basename, debounce } from './dom.js';
import { state, api, emit, log } from './state.js';
import { modal, toast, confirmDialog, select } from './ui.js';
import { miniViewer } from './viewer.js';
import { openFile } from './editor.js';
import { refresh as refreshExplorer, expand, listProjectFiles } from './explorer.js';
import { moleculeFromSmiles, lookupName, loadOCL, applyEdits, COMMON, EDIT_OPS_DOC } from '../../core/molecule.js';
import { isMetal } from '../../core/elements.js';
import { buildBulk, buildSurface, placeAtSite, dopeSurface, adsorbateAtoms, MATERIALS, PROTOTYPES, findMaterial, SURFACE_PRESETS, millerHints, surfaceTerminations, TWO_D } from '../../core/crystal.js';
import { parseStructure, parseMOL, writeXYZ, writePOSCAR, formula, latticeParams, supercell, closeContacts, electronCount, cloneStructure } from '../../core/structure.js';
import { parseStructureIntent } from '../../core/intent.js';
import { assembleComplex, parseIon, donorSets } from '../../core/complex.js';
import { makeStructure, latticeFromParams, fracToCart, elementCounts } from '../../core/structure.js';
import { safeFileName } from '../../core/ascii.js';

export const getOCL = () => loadOCL(() => import('../vendor/openchemlib/openchemlib.js'), new URL('../vendor/openchemlib/resources.json', import.meta.url).href);

// 分子：xyz 文本 > SMILES > 名称（本地库 → PubChem）
export async function buildMolecule({ smiles = null, name = null, xyz = null } = {}) {
  if (xyz) { const s = parseStructure('mol.xyz', xyz); return { structure: s, source: 'XYZ 坐标', warnings: ['坐标由 AI 直接给出，几何可能不准确，建议先用 xTB 预优化'], charge: s.charge ?? 0, multiplicity: null }; }
  const OCL = await getOCL();
  if (smiles) { const r = moleculeFromSmiles(OCL, smiles, { title: name || smiles }); return { ...r, source: `SMILES ${smiles}` }; }
  if (name) {
    const local = lookupName(name);
    if (local) { const r = moleculeFromSmiles(OCL, local, { title: name }); return { ...r, source: `常用分子库：${name}（${local}）` }; }
    // 看起来像 SMILES（含键/环/括号符号）时先按 SMILES 试
    if (/[=#()[\]@]|\d/.test(name) && /^[A-Za-z0-9@+\-[\]()=#$/\\%.]+$/.test(name)) { try { const r = moleculeFromSmiles(OCL, name); return { ...r, source: `SMILES ${name}` }; } catch { /* 当名称处理 */ } }
    let pc;
    try { pc = await api.chem.pubchem(name); }
    catch (e) { try { const r = moleculeFromSmiles(OCL, name); return { ...r, source: `SMILES ${name}` }; } catch { throw e; } }
    if (pc.sdf) {
      const s = parseMOL(pc.sdf); s.title = name;
      const ne = electronCount(s, s.charge || 0);
      return { structure: s, charge: s.charge || 0, multiplicity: ne % 2 ? 2 : 1, warnings: [], source: `PubChem 3D 构象：${name}` };
    }
    if (pc.smiles) { const r = moleculeFromSmiles(OCL, pc.smiles, { title: name }); return { ...r, source: `PubChem：${name}（${pc.smiles}）` }; }
  }
  throw new Error('请提供 SMILES、分子名称或 XYZ 坐标');
}
export function buildCrystal({ material = null, prototype = null, elements = null, a = null, c = null, u = null, x = null, h: hh = null, primitive = false, supercell: sc = null, lattice = null, basis = null, title = null } = {}) {
  let s;
  if (lattice && Array.isArray(basis) && basis.length) {
    // 显式晶格 + 分数坐标（AI 或用户直接给出；例如材料库里没有的复杂氧化物）
    const L = Array.isArray(lattice) ? lattice : latticeFromParams(+lattice.a, +(lattice.b ?? lattice.a), +(lattice.c ?? lattice.a), +(lattice.alpha ?? 90), +(lattice.beta ?? 90), +(lattice.gamma ?? 90));
    const atoms = basis.map((b) => { const [el, fx, fy, fz] = Array.isArray(b) ? b : [b.el || b.element, b.x, b.y, b.z]; const q = fracToCart([+fx, +fy, +fz], L); return { el: String(el), x: q[0], y: q[1], z: q[2] }; });
    if (atoms.some(t => !Number.isFinite(t.x))) throw new Error('basis 坐标格式应为 [["Co",0.125,0.125,0.125], …]（分数坐标）');
    s = makeStructure(atoms, L, title || material || formula(makeStructure(atoms)));
  } else s = buildBulk({ material, prototype, elements, a, c, u, x, h: hh, primitive });
  if (sc && sc.some(v => v > 1)) s = supercell(s, ...sc.map(v => Math.max(1, Math.round(v))));
  const cc = closeContacts(s);
  const warnings = ['晶格常数为实验值，用于初始结构；DFT 计算前建议先做晶格弛豫（ISIF=3）'];
  if (lattice && basis) warnings.unshift('晶格与原子坐标由 AI / 用户直接给出（可能只给了不对称单元），请对照 CIF 或文献核对原子数与化学计量比');
  if (cc.length) warnings.unshift(`有 ${cc.length} 对原子距离过近，坐标可能重复或有误`);
  return { structure: s, warnings, source: lattice && basis ? '显式晶格与坐标' : material ? `材料库：${material}${MATERIALS[findMaterial(material)?.key]?.note ? '（' + MATERIALS[findMaterial(material).key].note + '）' : ''}` : `${PROTOTYPES[prototype]?.label}` };
}
// 联网：在 COD（Crystallography Open Database，开放晶体数据库）中按化学式查找 CIF
export async function codSearch(formulaText) { return api.chem.cod({ formula: formulaText }); }
export async function codStructure(id) { const r = await api.chem.cod({ id }); const s = parseStructure(`cod_${id}.cif`, r.cif); s.title = r.title || s.title; return { structure: s, cif: r.cif, warnings: s.warnings || [], source: `COD ${id}` }; }

// dopant：表面掺杂 { element, host?, count? }（顶层宿主原子换成 element）；site 为 'dopant' 时吸附在（第一个）掺杂原子正上方，
// 也可以是元素符号（如 'Cu'：吸附在顶层离中心最近的 Cu 上）
export async function buildSlab({ material = null, bulkStructure = null, miller = [1, 1, 1], layers = 4, size = [3, 3], vacuum = 15, fixLayers = 2, adsorbate = null, site = 'top', height = 2.0, orient = null, anchor = 'auto', targetSize = null, targetC = null, align = 'bottom', dopant = null, ...rest } = {}) {
  let s = buildSurface({ material, bulk: bulkStructure, miller, layers, size, vacuum, fixLayers, targetSize, targetC, align, ...rest });
  const warnings = [];
  const infos = [];
  // 化学计量比：按原子层切出的板层可能不是化学计量比（极性表面常见）
  try {
    const bulk = bulkStructure || buildBulk({ material });
    const cb = elementCounts(bulk).cnt, cs = elementCounts(s).cnt;
    const els = Object.keys(cb);
    if (els.length > 1) {
      const r0 = els.map(e => (cs[e] || 0) / cb[e]);
      if (Math.max(...r0) - Math.min(...r0) > 1e-6) warnings.push(`板层不满足体相化学计量比（${els.map(e => e + (cs[e] || 0)).join(' ')}），极性表面常见；可增减 1 层或改用对称板层`);
    }
  } catch { /* */ }
  // 掺杂在化学计量比检查之后做（掺杂本来就会改变组成）
  let dope = null;
  if (dopant?.element) {
    dope = dopeSurface(s, dopant);
    s = dope.structure;
    infos.push(`掺杂：顶层 ${dope.candidates} 个 ${dope.host} 中${dope.atoms.length === 1 ? '离中心最近的 1 个' : `彼此分散的 ${dope.atoms.length} 个`}换成 ${dope.element}（原子 ${dope.atoms.map(i => i + 1).join('、')}）`);
    if (dope.warning) warnings.push(dope.warning);
    if (isMetal(dope.element) && isMetal(dope.host)) warnings.push(`${dope.element} 替换 ${dope.host} 可能是异价掺杂：VASP 计算请开自旋（ISPIN=2）并给初始磁矩，必要时考虑电荷补偿（如氧空位）`);
    else if (!isMetal(dope.element) && !isMetal(dope.host)) warnings.push(`${dope.element} 替换 ${dope.host} 后电子数改变，体系可能变为开壳层：请开自旋（ISPIN=2）`);
  }
  if (adsorbate) {
    const mol = typeof adsorbate === 'object' && adsorbate.atoms ? { structure: adsorbate } : await buildMolecule(adsorbate);
    if (site === 'dopant' && !dope) warnings.push('没有设置掺杂元素，吸附分子放在顶位');
    const atom = site === 'dopant' && dope ? dope.atoms[0] : null;
    const r = placeAtSite(s, mol.structure, { site: site === 'dopant' ? 'top' : site, height, anchor, orient: orient || (anchor === 'auto' ? 'down' : null), atom });
    s = r.structure;
    const onEl = r.onAtom != null ? s.atoms[r.onAtom].el + (r.onAtom + 1) : null;
    infos.push(onEl ? `吸附在 ${onEl} 正上方；锚点 ${r.anchorEl}${r.anchor + 1}${r.anchorWhy ? '（' + r.anchorWhy + '）' : ''}朝向表面，距 ${onEl} ${(+height).toFixed(2)} Å`
      : `吸附位点 ${r.site}${r.kind ? '（' + r.kind + '）' : ''}；锚点 ${r.anchorEl}${r.anchor + 1}${r.anchorWhy ? '（' + r.anchorWhy + '）' : ''}朝向表面，距最高层 ${(+height).toFixed(2)} Å；可用位点：${r.available.join('、')}`);
    if (!onEl && /^[A-Z][a-z]?$/.test(site) && site !== 'top') warnings.push(`表面上没有 ${site} 原子，已放在顶位`);
    else if (!onEl && site !== 'dopant' && !/^[A-Z]/.test(site) && r.site !== ({ fcc: 'hollow_fcc', hcp: 'hollow_hcp' }[site] || site)) warnings.push(`该表面没有 ${site} 位点，已改放在 ${r.site}`);
    if (r.imageWarning) warnings.push(r.imageWarning);
    if (mol.multiplicity > 1) warnings.push(`吸附分子是开壳层（多重度 ${mol.multiplicity}），VASP 计算请开自旋（ISPIN=2）`);
    if (mol.charge) warnings.push(`吸附分子带电荷 ${mol.charge}，周期性计算需设置 NELECT 或改为中性体系`);
  }
  if (closeContacts(s).length) warnings.push('存在过近的原子对，请检查吸附高度');
  const m = s.meta || {};
  const info = infos.join('；') || null;
  return { structure: s, warnings, info, source: m.twoD ? `${material} 单层，${m.size ? m.size.join('×') + ' 扩胞，' : ''}片层在晶胞${m.align === 'center' ? '中间' : '底部'}` : `${material || formula(bulkStructure)}(${[].concat(miller).join('')}) 表面，${m.size ? m.size.join('×') + ' 扩胞，' : ''}顶层 ${m.top} / 底层 ${m.bottom}，板层在晶胞${m.align === 'center' ? '中间' : '底部'}、真空在上方` };
}
// 多组分体系（反应物对 / 金属离子 + 配体 / 水合离子）：components [{ name | smiles | ion: {el, charge} | ion: 'Ce4+', count }]
export async function buildComplex({ components = [], mode = 'complex', ts = false, distance = null, deprotonate = false, relax = true, seed = 0 } = {}, onStep = null) {
  if (!components.length) throw new Error('请至少给出两个组分（分子名称 / SMILES / 离子，如 Ce4+）');
  const parts = [];
  for (const [k, c] of components.entries()) {
    const ion = typeof c.ion === 'string' ? parseIon(c.ion) : c.ion || (c.name && parseIon(c.name)) || null;
    onStep?.(`生成组分 ${k + 1}/${components.length}：${ion ? ion.el + (ion.charge > 0 ? ion.charge + '+' : -ion.charge + '-') : c.name || c.smiles}`);
    if (ion) { parts.push({ ion, label: `${ion.el}${ion.charge > 0 ? ion.charge + '+' : -ion.charge + '-'}`, structure: makeStructure([{ el: ion.el, x: 0, y: 0, z: 0 }]), count: c.count || 1 }); continue; }
    let r = await buildMolecule(c.smiles ? { smiles: c.smiles, name: c.name } : c.xyz ? { xyz: c.xyz } : { name: c.name });
    // 有金属离子时，柔性配体（乙二胺、乙醇酸…）换几个构象，找能两齿螯合的那个
    const hasMetal = components.some(x => (typeof x.ion === 'string' ? parseIon(x.ion) : x.ion || (x.name && parseIon(x.name)))?.charge > 0);
    const smi = c.smiles || lookupName(c.name || '');
    if (hasMetal && smi && !c.solvent && donorSets(r.structure)[0]?.atoms.length !== 2 && (r.structure.atoms.filter(a => ['O', 'N', 'S'].includes(a.el)).length >= 2)) {
      const OCL = await getOCL();
      for (let seed = 1; seed <= 16; seed++) { try { const q = moleculeFromSmiles(OCL, smi, { seed, title: c.name || smi }); if (donorSets(q.structure)[0]?.atoms.length === 2) { r = { ...q, source: r.source }; break; } } catch { /* */ } }
    }
    const SOLV = /^(水|水分子|H2O|water|甲醇|methanol|乙腈|acetonitrile|氨|NH3|DMSO)$/i;
    parts.push({ structure: r.structure, label: (c.name && !/[=#()[\]@]/.test(c.name) ? c.name : '') || formula(r.structure), charge: r.charge || 0, multiplicity: r.multiplicity || 1, count: c.count || 1, solvent: c.solvent ?? SOLV.test(String(c.name || c.smiles || '').trim()) });
  }
  onStep?.(parts.length > 1 || parts[0]?.count > 1 ? '寻找配位 / 反应位点，搭第一、第二配位层并整理结构（消除重叠、形成氢键）' : '完成');
  const r = parts.length === 1 && (parts[0].count || 1) === 1 ? { structure: Object.assign(parts[0].structure, { charge: parts[0].ion?.charge ?? parts[0].charge, multiplicity: parts[0].ion ? null : parts[0].multiplicity }), notes: [], placed: [], charge: parts[0].ion?.charge ?? parts[0].charge ?? 0, multiplicity: null }
    : assembleComplex(parts, { mode, ts, distance, deprotonate, relax, seed });
  onStep?.('检查原子间距');
  const warnings = [...r.notes];
  const cc = closeContacts(r.structure); if (cc.length) warnings.unshift(`有 ${cc.length} 对原子距离过近，请在结构面板里调整`);
  return { structure: r.structure, charge: r.charge, multiplicity: r.multiplicity, warnings, info: r.placed.join('；'), pairs: r.pairs || [], ts: !!ts, source: `多组分体系（${parts.map(p => p.label + ((p.count || 1) > 1 ? ' ×' + p.count : '')).join(' + ')}）` };
}
export function structureText(s, fileName) {
  if (/\.xyz$/i.test(fileName)) return writeXYZ(s, s.title || formula(s));
  if (!s.lattice) throw new Error('非周期结构请保存为 .xyz');
  return writePOSCAR(s, { title: s.title || formula(s) }).text;
}
export function describe(s) {
  let t = `${formula(s)}，${s.atoms.length} 个原子`;
  if (s.lattice) { const p = latticeParams(s.lattice); t += `，a=${p.a.toFixed(3)} b=${p.b.toFixed(3)} c=${p.c.toFixed(3)} Å，γ=${p.gamma.toFixed(1)}°`; }
  const nf = s.atoms.filter(a => a.fix?.some(Boolean)).length; if (nf) t += `，固定 ${nf} 个`;
  if (s.charge != null && !s.lattice) t += `，电荷 ${s.charge}`;
  if (s.multiplicity && !s.lattice) t += `，多重度 ${s.multiplicity}`;
  return t;
}
export async function saveStructure(s, relName, { open = true } = {}) {
  if (!state.root) throw new Error('请先打开项目文件夹');
  const parts = relName.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.includes('..')) throw new Error('路径不能包含 ..');
  const p = joinPath(state.root, ...parts);
  await api.fs.write(p, structureText(s, p));
  let d = p.replace(/[\\/][^\\/]+$/, ''); while (d.length > state.root.length) { expand(d); d = d.replace(/[\\/][^\\/]+$/, ''); }
  await refreshExplorer();
  if (open) await openFile(p);
  log(`已保存结构 ${relName}（${describe(s)}）`, 'ok');
  return p;
}
export const defaultName = (s) => (formula(s, !s.lattice).replace(/[^\w]/g, '') || 'structure') + (s.lattice ? '.vasp' : '.xyz');

// ---------- 新建结构对话框 ----------
// 保存位置：默认是资源管理器里选中的文件夹（选中文件时取其所在文件夹），否则为 structures/
export function defaultSaveDir() {
  const root = String(state.root || '').replace(/[\\/]+$/, '');
  const sel = state.selectedLocal;
  if (sel && root && sel.startsWith(root)) {
    const tree = state.selectedLocalType === 'dir' || !/\.[A-Za-z0-9]{1,6}$/.test(basename(sel)) ? sel : sel.replace(/[\\/][^\\/]+$/, '');
    const rel = tree.length > root.length ? tree.slice(root.length + 1).replace(/\\/g, '/') : '';
    return rel;
  }
  return null;     // 交给保存对话框：上次保存的位置，否则项目根目录
}
const STEP_ICON = { run: '◌', ok: '✓', err: '✕', info: '·' };
// 进度清单：AI 识别、联网查找、建模都分步显示“正在做什么”和用时
export function progressList(host) {
  const items = [];
  const t0 = Date.now();
  let timer = null;
  const paint = () => {
    host.innerHTML = '';
    if (!items.length) return;
    const box = h('div', { class: 'steps' });
    for (const it of items) box.append(h('div', { class: 'st ' + it.state }, h('span', { class: 'ic' }, STEP_ICON[it.state] || '·'), h('span', { class: 'tx' }, it.text), h('span', { class: 'tm' }, it.state === 'run' ? ((Date.now() - it.t) / 1000).toFixed(1) + ' s' : it.dt != null ? it.dt.toFixed(1) + ' s' : '')));
    host.append(box);
  };
  const api2 = {
    step(text) { for (const it of items) if (it.state === 'run') { it.state = 'ok'; it.dt = (Date.now() - it.t) / 1000; } items.push({ text, state: 'run', t: Date.now() }); paint(); if (!timer) timer = setInterval(paint, 200); return api2; },
    info(text) { items.push({ text, state: 'info', t: Date.now() }); paint(); return api2; },
    done(text = null, ok = true) { for (const it of items) if (it.state === 'run') { it.state = ok ? 'ok' : 'err'; it.dt = (Date.now() - it.t) / 1000; } if (text) items.push({ text: `${text}（共 ${((Date.now() - t0) / 1000).toFixed(1)} s）`, state: ok ? 'ok' : 'err', t: Date.now() }); clearInterval(timer); timer = null; paint(); return api2; },
    clear() { items.length = 0; clearInterval(timer); timer = null; paint(); return api2; },
  };
  return api2;
}

export async function openBuilder({ kind = 'describe', text = '', folder = null } = {}) {
  if (!state.root) { toast('请先打开项目文件夹', 'warn'); emit('need-project'); return; }
  const B = { kind, result: null, mol: { input: '', mode: 'name' }, cry: { src: 'lib', material: 'Cu', prototype: 'fcc', elements: 'Cu', a: '', c: '', u: '', x: '', primitive: false, sc: [1, 1, 1], cod: null, codRows: null, codQuery: '', file: '' },
    slab: { material: 'Pt', miller: '111', layers: 4, sizeMode: 'n', size: '3x3', target: '20x20', targetC: '', vacuum: 15, fixLayers: 2, ads: '', site: 'top', height: 2.0, orient: 'down', align: 'bottom', bulkPath: '', termination: 0, preset: '', dopant: '', dopantHost: '', dopantCount: 1 },
    cx: { components: [{ name: '', count: 1 }, { name: '', count: 1 }], mode: 'reaction', ts: false, distance: '' },
    name: '', folder: folder ?? defaultSaveDir(), desc: text, history: [] };
  const nav = h('div', { class: 'wiz-nav' });
  const form = h('div', { class: 'wiz-form' });
  const host = h('div', { class: 'build-view' });
  const info = h('div', { class: 'build-info' });
  const warn = h('div', { class: 'issues' });
  // 识别 / 建模进度：放在右侧预览区（切换到分子 / 表面等表单后仍然可见）
  const stepsBox = h('div', { class: 'build-steps' });
  // 保存位置与文件名在点“保存”时用文件夹树选择（不会自动新建文件夹）
  const locHint = h('span', { class: 'muted bf-hint' }, '');
  const saveBtn = h('button', { class: 'btn', 'data-k': 'b-save', onclick: () => save(false) }, icon('check'), '保存…');
  const saveCalcBtn = h('button', { class: 'btn primary', onclick: () => save(true), title: '保存结构后直接打开“新建计算”，并带入电荷与多重度' }, icon('flask'), '保存并建立计算…');
  // GFN2-xTB 预优化（分子 / 多组分体系；过渡态初猜保持反应位点与配位距离）
  const xtbBtn = h('button', { class: 'btn', 'data-k': 'b-xtb', style: { display: 'none' }, onclick: () => preopt() }, icon('flask'), 'xTB 预优化');
  const undoBtn = h('button', { class: 'btn ghost', 'data-k': 'b-xtb-undo', style: { display: 'none' }, onclick: () => { const u = B.history.pop(); if (u) { show(u.r); toolBtns(); } } }, icon('undo'), h('span', {}, '撤销'));
  // 让 AI 修改刚生成的结构（替换元素、掺杂、移动吸附分子、改坐标……），可多次修改、逐步撤销
  const editIn = h('input', { type: 'text', 'data-k': 'b-ai-edit', placeholder: '让 AI 修改这个结构，如：再把一个 Co 换成 Cu；苯酚自由基移到 Cu 上方 1.9 Å；删掉最上面的 O', onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) aiEdit(); } });
  const editBtn = h('button', { class: 'btn sm', 'data-k': 'b-ai-edit-go', onclick: () => aiEdit() }, icon('sparkle'), 'AI 修改');
  const editBox = h('div', { class: 'build-edit', style: { display: 'none' } }, editIn, editBtn);
  const m = modal({ title: '新建结构', width: 'auto', className: 'build-modal', body: h('div', { class: 'wiz' }, nav, form, h('div', { class: 'wiz-prev' }, host, stepsBox, info, editBox, warn)),
    footer: [locHint, h('span', { style: { flex: 1 } }), undoBtn, xtbBtn, h('button', { class: 'btn', onclick: () => m.close() }, '取消'), saveBtn, saveCalcBtn],
    onClose: () => mv.dispose() });
  m.el.querySelector('.modal-body').style.padding = '0';
  const mv = miniViewer(host, { spin: false });
  const KINDS = [['describe', '用一句话描述', '说出要什么结构，自动识别并搭建'], ['molecule', '分子', 'SMILES、名称或常用分子'], ['complex', '多组分 / 反应体系', '反应物对、金属离子 + 配体、水合'], ['crystal', '晶体', '材料库、原型、联网 COD、CIF'], ['surface', '表面', 'Miller 指数切面、吸附']];
  // 溶剂组分：水 / 标了“溶剂”的组分
  const SOLV_NAME = /^(水|水分子|h2o|water)$/i;
  const isSolvComp = (c) => !!String(c.name || '').trim() && (c.solvent || SOLV_NAME.test(String(c.name).trim()));
  const isSolv = () => B.cx.components.some(isSolvComp) && B.cx.components.some(c => String(c.name || '').trim() && !isSolvComp(c));
  // 改用 CREST QCG：先只搭溶质（金属离子 + 配体 / 反应物），再打开“新建计算 → CREST QCG”，溶剂种类和数量带过去
  async function toQcg() {
    const solv = B.cx.components.filter(isSolvComp), solute = B.cx.components.filter(c => String(c.name || '').trim() && !isSolvComp(c));
    const nsolv = solv.reduce((n, c) => n + (+c.count || 1), 0);
    const name = SOLV_NAME.test(String(solv[0].name).trim()) ? '水' : String(solv[0].name).trim();
    const p3 = progressList(stepsBox).step('只搭溶质（不含溶剂分子）');
    try {
      const comps = solute.map(c => (parseIon(c.name) ? { ion: c.name.trim(), count: c.count } : c.smiles ? { name: c.name.trim(), smiles: c.smiles, count: c.count } : { name: c.name.trim(), count: c.count }));
      const r = await buildComplex({ components: comps, mode: B.cx.mode === 'solvate' ? 'complex' : B.cx.mode, ts: B.cx.ts, deprotonate: !!B.cx.deprotonate, relax: B.cx.relax !== false });
      const s = Object.assign(r.structure, { charge: r.charge ?? r.structure.charge ?? 0, multiplicity: r.multiplicity ?? r.structure.multiplicity ?? null });
      p3.done(`溶质 ${formula(s)}，交给 CREST QCG 加 ${nsolv} 个${name}`);
      m.close();
      emit('new-calc', { software: 'xtb', structureText: writeXYZ(s, `${formula(s)} solute for QCG`), structureName: 'solute.xyz', dir: B.folder ? joinPath(state.root, ...B.folder.split('/')) : null,
        preset: { mode: 'crest_qcg', qcgSolvent: name, nsolv, solvent: { 水: 'water', 甲醇: 'methanol', 乙腈: 'acetonitrile' }[name] || '' } });
    } catch (e) { p3.done('搭建溶质失败：' + e.message, false); }
  }
  function renderNav() { nav.innerHTML = ''; for (const [k, l, d] of KINDS) nav.append(h('div', { class: B.kind === k ? 'on' : '', 'data-k': 'bk-' + k, onclick: () => { B.kind = k; renderNav(); renderForm(); run(); } }, h('b', { style: { display: 'block' } }, l), h('span', { style: { fontSize: '11.5px' } }, d))); }
  const row = (l, el, hint) => [h('label', {}, l), el, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);
  const inp = (obj, k, attrs = {}) => { const e = h('input', { type: 'text', value: obj[k] ?? '', ...attrs }); e.oninput = () => { obj[k] = e.value; run(); }; return e; };
  const sel = (obj, k, opts, rerender = true) => { const e = select(opts, obj[k]); e.onchange = () => { obj[k] = e.value; if (rerender) renderForm(); run(); }; return e; };
  // “用一句话描述”
  const descTa = h('textarea', { rows: 4, spellcheck: false, placeholder: '例如：\n· 咖啡因与 Ce4+ 反应的过渡态初猜\n· 苯酚自由基吸附在锐钛矿 TiO2 (001) 面，20×20×20 Å\n· Co3O4 (110) 表面，4 层，固定底部 2 层\n· Fe3+ 与 6 个水分子 · SMILES: CC(=O)Oc1ccccc1C(=O)O' }, B.desc || '');
  descTa.oninput = () => { B.desc = descTa.value; };
  const prog = progressList(stepsBox);
  function fillFrom(kind, a) {
    if (kind === 'molecule') { B.mol = { mode: a.mode || (a.smiles ? 'smiles' : 'name'), input: a.input || a.smiles || a.name || '' }; }
    if (kind === 'crystal') {
      if (a.lattice && a.basis) B.cry = { ...B.cry, src: 'explicit', explicit: { lattice: a.lattice, basis: a.basis, title: a.material || a.title || '' } };
      else B.cry = { ...B.cry, src: a.prototype && !a.material ? 'proto' : 'lib', material: a.material || B.cry.material, prototype: a.prototype || B.cry.prototype, elements: Array.isArray(a.elements) ? a.elements.join(' ') : (a.elements || B.cry.elements), a: a.a || '', c: a.c || '', u: a.u || '', x: a.x || '', sc: a.sc || a.supercell || [1, 1, 1], primitive: !!a.primitive };
    }
    if (kind === 'surface') {
      const ts = a.targetSize || a.target_size;
      B.slab = { ...B.slab, ...(a.material ? { material: a.material } : {}), ...(a.miller ? { miller: Array.isArray(a.miller) ? a.miller.join('') : String(a.miller) } : {}),
        ...(a.size ? { size: Array.isArray(a.size) ? a.size.join('x') : a.size, sizeMode: 'n' } : {}), ...(ts ? { sizeMode: 'len', target: [].concat(ts).join('x') } : {}),
        ...(a.targetC || a.target_c ? { targetC: a.targetC || a.target_c } : {}),
        ...(a.layers ? { layers: a.layers } : {}), ...(a.vacuum ? { vacuum: a.vacuum, targetC: '' } : {}),
        ...(a.fixLayers != null ? { fixLayers: a.fixLayers } : a.fix_layers != null ? { fixLayers: a.fix_layers } : {}),
        ...(a.termination != null ? { termination: a.termination === 'symmetric' ? 'auto' : +a.termination || 0 } : a.miller || a.material ? { termination: 0 } : {}),
        ads: a.ads || a.adsorbate_smiles || a.adsorbate_name || '', ...(a.height ? { height: a.height } : {}), ...(a.orient ? { orient: a.orient } : {}) };
      const dp = a.dopant && typeof a.dopant === 'object' ? a.dopant : { element: a.dopant || a.dopant_element, host: a.dopant_host, count: a.dopant_count };
      Object.assign(B.slab, { dopant: dp.element || '', dopantHost: dp.host || '', dopantCount: +dp.count || 1 });
      // 位点写成掺杂元素（“吸附在 Cu 上”）时就是掺杂原子正上方
      B.slab.site = a.site && dp.element && a.site === dp.element ? 'dopant' : a.site || (dp.element && B.slab.ads && a.adsorb_on_dopant !== false ? 'dopant' : 'top');
    }
    if (kind === 'complex') {
      // 名称和 SMILES 都保留：输入框显示名称（看得懂），生成时优先用 AI 给的 SMILES（准确）
      const comps = (a.components || []).map(c => (c.ion ? { name: typeof c.ion === 'string' ? c.ion : `${c.ion.el}${c.ion.charge > 0 ? c.ion.charge + '+' : -c.ion.charge + '-'}`, count: c.count || 1 }
        : { name: c.name || c.smiles || '', smiles: c.name && c.smiles ? c.smiles : null, count: c.count || 1, solvent: !!c.solvent }));
      B.cx = { ...B.cx, components: comps.length ? comps : B.cx.components, mode: a.mode || 'complex', ts: !!a.ts, distance: a.distance || '', deprotonate: !!a.deprotonate };
    }
    B.kind = kind; renderNav(); renderForm(); run();
  }
  async function describeRule() {
    prog.clear().step('离线规则识别描述');
    const r = parseStructureIntent(descTa.value);
    if (!r.kind || (r.kind === 'surface' && !r.args.material)) { prog.done(r.notes.join('；') || '没有识别出结构，可以试试“AI 识别”', false); return false; }
    prog.done(`识别为${{ molecule: '分子', crystal: '晶体', surface: '表面', complex: '多组分体系' }[r.kind]}${r.notes.length ? '：' + r.notes.join('；') : ''}`);
    fillFrom(r.kind, r.args);
    return true;
  }
  async function describeAI(btn) {
    const t = descTa.value.trim(); if (!t) return toast('先写一句描述', 'warn');
    btn.disabled = true; prog.clear();
    try {
      prog.step(`把描述发给 AI（${state.settings?.llm?.model || '未设置模型'}），等待它选择建模方式`);
      const r = await api.llm.chat({ messages: [{ role: 'system', content: BUILDER_SYS }, { role: 'user', content: t }], tools: BUILD_TOOLS_ALL() });
      const calls = r.message?.tool_calls || [];
      const c = calls[0];
      if (!c) throw new Error(r.message?.content?.slice(0, 160) || 'AI 没有调用建模工具');
      const a = JSON.parse(c.function.arguments || '{}');
      const NAME = { build_molecule: '建分子', build_crystal: '建晶体', build_surface: '切表面 / 吸附', build_complex: '组装多组分体系' };
      prog.step(`AI（${r.model}）选择：${NAME[c.function.name] || c.function.name}${a.notes ? ' —— ' + a.notes : ''}`);
      if (a.reasoning || a.notes) B.aiNote = a.reasoning || a.notes;
      if (c.function.name === 'build_molecule') fillFrom('molecule', a.smiles ? { mode: 'smiles', input: a.smiles } : { mode: 'name', input: a.name || '' });
      else if (c.function.name === 'build_crystal') fillFrom('crystal', a);
      else if (c.function.name === 'build_surface') fillFrom('surface', { ...a, ads: a.adsorbate_smiles || a.adsorbate_name || '' });
      else if (c.function.name === 'build_complex') fillFrom('complex', a);
      prog.step('按 AI 给出的参数搭建结构');
      await run.now();
      prog.done(B.result ? '完成，可在左侧继续修改参数' : '参数已填写，但搭建失败，见右侧提示', !!B.result);
    } catch (e) {
      prog.done('AI 不可用（' + e.message.slice(0, 80) + '），改用规则识别', false);
      await describeRule();
    } finally { btn.disabled = false; }
  }
  function componentRows() {
    const box = h('div', { class: 'full cx-list' });
    B.cx.components.forEach((c, i) => {
      const nm = h('input', { type: 'text', value: c.name, placeholder: i === 0 ? '如 咖啡因、苯酚、CCO' : '如 Ce4+、Fe(III)、OH自由基、水', 'data-k': 'cx-name-' + i });
      nm.oninput = () => { c.name = nm.value; c.smiles = null; c.solvent = undefined; run(); };
      if (c.smiles) nm.title = 'SMILES：' + c.smiles;
      const ct = h('input', { type: 'number', min: 1, max: 40, value: c.count || 1, title: '数量' }); ct.oninput = () => { c.count = Math.max(1, Math.min(40, +ct.value || 1)); run(); };
      const isSolv = c.solvent ?? /^(水|水分子|H2O|water|甲醇|乙腈|氨|NH3|DMSO)$/i.test(String(c.name || '').trim());
      const kind = parseIon(c.name || '') ? h('span', { class: 'tag ion' }, '离子') : !c.name ? h('span', { class: 'tag dim' }, '—')
        : h('span', { class: 'tag' + (isSolv ? ' solv' : ''), title: '点击切换：溶剂（填配位层 / 包在外层）或反应物 / 配体', style: { cursor: 'pointer' }, onclick: () => { c.solvent = !isSolv; renderForm(); run(); } }, isSolv ? '溶剂' : /[=#()[\]]/.test(c.name) ? 'SMILES' : '分子');
      box.append(h('div', { class: 'cx-row' }, h('span', { class: 'n' }, String(i + 1)), nm, h('span', { class: 'x' }, '×'), ct, kind,
        h('button', { class: 'icon-btn', title: '删除', disabled: B.cx.components.length <= 1, onclick: () => { B.cx.components.splice(i, 1); renderForm(); run(); } }, icon('trash'))));
    });
    box.append(h('button', { class: 'btn sm', onclick: () => { B.cx.components.push({ name: '', count: 1 }); renderForm(); } }, icon('plus'), '添加组分'));
    return box;
  }
  async function renderForm() {
    const f = h('div', { class: 'form' });
    if (B.kind === 'describe') {
      const bAI = h('button', { class: 'btn', 'data-k': 'desc-ai', onclick: (e) => describeAI(e.currentTarget) }, icon('sparkle'), 'AI 识别');
      f.append(h('h4', {}, '描述你需要的结构'), h('div', { class: 'full' }, descTa),
        h('div', { class: 'full inline', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn primary', 'data-k': 'desc-rule', onclick: describeRule }, '按描述生成'), bAI),
        h('div', { class: 'full hint', style: { marginTop: '2px' } }, '“按描述生成”离线识别：分子名称 / SMILES；材料 + 晶面 + 扩胞或尺寸（Å）+ 层数 + 吸附分子 + 位点；“A 与 B 反应”“Ce4+ 与 6 个水”等多组分体系。复杂描述用“AI 识别”（需在设置里配置 AI），右侧会显示每一步在做什么。'));
      form.innerHTML = ''; form.append(f); setTimeout(() => descTa.focus(), 30);
      return;
    }
    if (B.kind === 'molecule') {
      const quick = ['水', '甲醇', '乙醇', '苯', '吡啶', '苯酚', '苯酚自由基', '乙酸', '丙酮', 'CO', 'CO2', 'NH3', '咖啡因', '葡萄糖', '阿司匹林', '羟基自由基'];
      f.append(...row('输入方式', sel(B.mol, 'mode', [['name', '名称（中/英文）'], ['smiles', 'SMILES']])),
        ...row(B.mol.mode === 'name' ? '分子名称' : 'SMILES', inp(B.mol, 'input', { placeholder: B.mol.mode === 'name' ? '如 乙醇、caffeine、ibuprofen' : '如 CCO、c1ccccc1、[NH4+]、[O]c1ccccc1', class: B.mol.mode === 'smiles' ? 'mono' : '' }),
          B.mol.mode === 'name' ? '先查内置常用分子库，查不到再联网查 PubChem（需英文名）' : '构象由 openchemlib 生成，并用 MMFF94s+ 力场优化；自由基用 [O]、[CH3] 等写法'),
        h('div', { class: 'full chips' }, ...quick.map(q => h('button', { class: 'chip', onclick: () => { B.mol.mode = 'name'; B.mol.input = q; renderForm(); run(); } }, q))));
    } else if (B.kind === 'complex') {
      const dIn = inp(B.cx, 'distance', { type: 'number', step: 0.1, placeholder: B.cx.ts ? '自动（过渡态约 2.2）' : '自动（离子按半径，分子约 2.9）' });
      const tsBox = h('input', { type: 'checkbox', checked: B.cx.ts }); tsBox.onchange = () => { B.cx.ts = tsBox.checked; renderForm(); run(); };
      f.append(h('h4', {}, '组分'), componentRows(),
        h('div', { class: 'full hint' }, '每行一个分子或离子：名称（常用库 / PubChem）、SMILES，或离子写法 Ce4+、Fe3+、Cu(II)、Cl-。数量可以大于 1（如 6 个水分子）。'),
        h('h4', {}, '组装方式'),
        ...row('体系类型', sel(B.cx, 'mode', [['reaction', '反应物对（位点相对）'], ['complex', '配位 / 非共价复合物'], ['solvate', '中心离子 + 溶剂壳']])),
        ...row('', h('label', { class: 'check' }, tsBox, '用于过渡态搜索（位点间距更短，并给出 TS 流程建议）')),
        ...row('位点间距 (Å)', dIn, '留空自动；生成后可在“结构”面板里用键长卡片继续微调'),
        ...row('', h('label', { class: 'check' }, (() => { const e = h('input', { type: 'checkbox', checked: !!B.cx.deprotonate }); e.onchange = () => { B.cx.deprotonate = e.checked; run(); }; return e; })(), '羧酸去质子后以羧酸根配位（高价金属、水溶液中更常见）')),
        ...row('', h('label', { class: 'check' }, (() => { const e = h('input', { type: 'checkbox', checked: B.cx.relax !== false }); e.onchange = () => { B.cx.relax = e.checked; run(); }; return e; })(), '自动整理结构（类似 GaussView Clean：消除重叠、形成氢键，分子自身构型不变）')),
        h('div', { class: 'full hint' }, '有金属离子时：配体优先两齿螯合，水先补满第一配位层（Ce⁴⁺ 约 8 配位、Fe³⁺ 6 配位…），多出来的水放在第二层与第一层水形成氢键。只是几何初猜，请再用 xTB / DFT 优化。'),
        h('div', { class: 'full inline', style: { justifyContent: 'flex-start' } }, h('button', { class: 'btn sm', 'data-k': 'cx-reclean', title: '用不同的随机起点重新整理一次', onclick: () => { B.cx.seed = (B.cx.seed || 0) + 1; run(); } }, icon('refresh'), '重新整理一次'),
          h('button', { class: 'btn sm', 'data-k': 'cx-qcg', title: '只搭溶质，溶剂分子交给 CREST QCG 在超算上用 xTB 能量逐个“长”出来（比按规则摆放更符合物理）', onclick: () => (isSolv() ? toQcg() : toast('需要至少一个溶质组分和一个溶剂组分（如“水 ×12”，或给组分标上“溶剂”）', 'warn', 6000)) }, icon('flask'), '改用 CREST QCG 生成溶剂层…')));
    } else if (B.kind === 'crystal') {
      const mats = Object.entries(MATERIALS).sort((p, q) => p[0].localeCompare(q[0])).map(([k, v]) => [k, `${k}　${PROTOTYPES[v.proto].label}${v.note ? '，' + v.note : ''}`]);
      f.append(...row('来源', sel(B.cry, 'src', [['lib', `材料库（${Object.keys(MATERIALS).length} 种）`], ['proto', '自定义原型'], ['cod', '联网查找（COD 开放晶体数据库）'], ['file', '导入 CIF / POSCAR 文件'], ...(B.cry.explicit ? [['explicit', 'AI 给出的晶格与坐标']] : [])])));
      if (B.cry.src === 'lib') f.append(...row('材料', sel(B.cry, 'material', mats)), ...row('晶格常数 a', inp(B.cry, 'a', { type: 'number', step: 0.001, placeholder: String(MATERIALS[B.cry.material]?.p.a ?? '') }), '留空用库中的实验值'));
      else if (B.cry.src === 'proto') {
        const P = PROTOTYPES[B.cry.prototype];
        const LBL = { a: '晶格常数 a (Å)', c: '晶格常数 c (Å)', u: '内坐标 u', x: P.params.includes('h') ? '外层高度 x (Å)' : '内坐标 x', h: '层高 h (Å)' };
        f.append(...row('原型', sel(B.cry, 'prototype', Object.entries(PROTOTYPES).map(([k, v]) => [k, v.label]))),
          ...row('元素', inp(B.cry, 'elements', { placeholder: P.sites.join(' ') + ' 位，如 ' + (P.sites.length === 1 ? 'Cu' : P.sites.length === 2 ? 'Zn O' : 'Co Co O') }), `依次对应 ${P.sites.join('、')} 位，用空格分隔`),
          ...P.params.map(k => row(LBL[k] || k, inp(B.cry, k, { type: 'number', step: 0.001 }))).flat());
      } else if (B.cry.src === 'cod') {
        const q = h('input', { type: 'text', class: 'mono', value: B.cry.codQuery, placeholder: '化学式，如 Co3O4、BiVO4、LiCoO2', 'data-k': 'cod-q' });
        q.oninput = () => { B.cry.codQuery = q.value.trim(); };
        const go = h('button', { class: 'btn sm', onclick: async () => {
          if (!B.cry.codQuery) return toast('先输入化学式', 'warn');
          go.disabled = true; prog2.clear().step(`在 COD 中查找 ${B.cry.codQuery}`);
          try { const r = await codSearch(B.cry.codQuery); B.cry.codRows = r.rows; prog2.done(`找到 ${r.rows.length} 条（${r.formula}）`, true); renderForm(); }
          catch (e) { prog2.done(e.message, false); } finally { go.disabled = false; }
        } }, '查找');
        q.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
        const out = h('div', { class: 'full' }); const prog2 = progressList(out);
        f.append(...row('化学式', h('div', { class: 'inline' }, q, go), '数据来自 crystallography.net（CC0 开放许可）；需要能访问外网'), out);
        if (B.cry.codRows) {
          const list = h('div', { class: 'full cod-list' });
          if (!B.cry.codRows.length) list.append(h('div', { class: 'muted' }, '没有找到，换一种写法试试（化学式需与 CIF 中的 _chemical_formula_sum 一致）'));
          for (const e of B.cry.codRows) list.append(h('div', { class: 'cod-row' + (B.cry.cod === e.id ? ' on' : ''), onclick: () => { B.cry.cod = e.id; renderForm(); run(); } },
            h('b', { class: 'mono' }, e.id), h('span', { class: 'mono' }, e.sg), h('span', { class: 'dim mono' }, `a=${(+e.a).toFixed(3)} b=${(+e.b).toFixed(3)} c=${(+e.c).toFixed(3)}`), h('span', { class: 'dim' }, String(e.year || '')),
            h('div', { class: 't', title: e.title }, e.mineral ? `${e.mineral} · ${e.title}` : e.title)));
          f.append(list);
        }
      } else if (B.cry.src === 'file') {
        const files = await listProjectFiles({ filter: (n) => /\.(cif|vasp)$|^(POSCAR|CONTCAR)/i.test(n), max: 300 });
        f.append(...row('结构文件', sel(B.cry, 'file', [['', '— 选择项目中的 CIF / POSCAR —'], ...files.map(x => [x.path, x.rel])])),
          ...row('', h('button', { class: 'btn sm', onclick: async () => { const r = await api.dialog.openFile([{ name: '晶体结构', extensions: ['cif', 'vasp', '*'] }]); if (r?.[0]) { B.cry.file = r[0]; renderForm(); run(); } } }, '从电脑中选择…'), 'CIF 会按其中的对称操作展开成完整晶胞'));
      } else if (B.cry.src === 'explicit') f.append(...row('说明', h('div', { class: 'muted' }, `AI 给出了 ${B.cry.explicit.basis.length} 个原子位点的分数坐标，请核对原子数与化学计量比`)));
      const scIn = (i) => { const e = h('input', { type: 'number', min: 1, max: 8, value: B.cry.sc[i] }); e.oninput = () => { B.cry.sc[i] = +e.value || 1; run(); }; return e; };
      const prim = h('input', { type: 'checkbox', checked: B.cry.primitive }); prim.onchange = () => { B.cry.primitive = prim.checked; run(); };
      f.append(...row('扩胞', h('div', { class: 'inline' }, scIn(0), scIn(1), scIn(2))));
      if (B.cry.src === 'lib' || B.cry.src === 'proto') f.append(...row('', h('label', { class: 'check' }, prim, '使用原胞（fcc/bcc/金刚石/尖晶石等）')));
    } else {
      const mats = [['', '— 选择材料 —'], ...Object.keys(MATERIALS).sort((p, q) => p.localeCompare(q)).map(k => [k, k + (MATERIALS[k].note ? '（' + MATERIALS[k].note + '）' : '')])];
      const bulkFiles = await listProjectFiles({ filter: (n) => /\.(vasp|cif)$|^(POSCAR|CONTCAR)/i.test(n), max: 200 });
      // 常用表面预设（按类别分组）
      const groups = [...new Set(SURFACE_PRESETS.map(p => p.group))];
      const pre = h('select', { 'data-k': 'slab-preset' }, h('option', { value: '' }, `— 常用表面（${SURFACE_PRESETS.length} 个）—`),
        ...groups.map(g => h('optgroup', { label: g }, ...SURFACE_PRESETS.map((p, i) => [p, i]).filter(([p]) => p.group === g).map(([p, i]) => h('option', { value: String(i), selected: B.slab.preset === String(i) }, `${p.material}(${p.miller})${p.note ? ' · ' + p.note : ''}`)))));
      pre.onchange = () => {
        B.slab.preset = pre.value; const p = SURFACE_PRESETS[+pre.value]; if (!p) return;
        Object.assign(B.slab, { material: p.material, miller: p.miller, layers: p.layers, sizeMode: 'n', size: p.size, termination: 'auto' });
        renderForm(); run();
      };
      const mKey = B.slab.material && !B.slab.material.startsWith('file:') ? B.slab.material : null;
      const proto = mKey ? findMaterial(mKey)?.proto : null;
      const is2D = proto && TWO_D.has(proto);
      const chips = h('div', { class: 'mi-chips' }, ...(mKey ? millerHints(mKey) : ['111', '100', '110']).map(m => h('button', { class: 'chip' + (String(B.slab.miller).replace(/[()\s]/g, '') === m ? ' on' : ''), 'data-miller': m, onclick: () => { B.slab.miller = m; B.slab.termination = 'auto'; const mi = form.querySelector('[data-k="slab-miller"]'); if (mi) mi.value = m; refreshTerm(); run(); } }, `(${m})`)));
      // 终止面：列出顶层 / 底层组成不同的切法（改晶面 / 层数时就地刷新，不重建表单，避免输入焦点丢失）
      const termSel = h('select', { 'data-k': 'slab-term' });
      const termHint = h('div', { class: 'hint' });
      const refreshTerm = () => {
        let terms = [];
        if (mKey && !is2D) { try { terms = surfaceTerminations({ material: mKey, miller: B.slab.miller || '111', layers: +B.slab.layers || 4 }); } catch { terms = []; } }
        if (B.slab.termination === 'auto') B.slab.termination = (terms.find(t => t.symmetric) || terms[0] || { termination: 0 }).termination;
        if (terms.length && !terms.some(t => t.termination === +B.slab.termination)) B.slab.termination = terms[0].termination;
        termSel.innerHTML = '';
        for (const t of terms) termSel.append(h('option', { value: String(t.termination) }, `顶层 ${t.top} · 底层 ${t.bottom}${t.symmetric ? '（上下对称）' : ''} · ${t.formula}`));
        if (!terms.length) termSel.append(h('option', { value: '0' }, mKey ? '（无法切出这个晶面）' : '（用项目文件作体相时按默认切法）'));
        termSel.value = String(B.slab.termination || 0);
        termSel.disabled = terms.length <= 1;
        termHint.textContent = terms.length > 1 ? `这个晶面有 ${terms.length} 种不同的切法；上下对称的板层没有净偶极，更适合算表面能` : '这个晶面只有一种切法';
        for (const c of chips.querySelectorAll('.chip')) c.classList.toggle('on', String(B.slab.miller).replace(/[()\s]/g, '') === c.dataset.miller);
      };
      termSel.onchange = () => { B.slab.termination = +termSel.value; run(); };
      refreshTerm();
      f.append(...row('常用表面', pre, '选中后自动填好材料、晶面、层数和扩胞，并优先选上下对称的终止面；之后仍可修改'),
        ...row('体相', (() => { const e = sel(B.slab, 'material', mats.concat(bulkFiles.map(x => ['file:' + x.path, '项目文件：' + x.rel]))); e.onchange = () => { B.slab.material = e.value; B.slab.termination = 'auto'; B.slab.preset = ''; renderForm(); run(); }; return e; })()),
        ...(is2D ? row('晶面', h('div', { class: 'muted' }, '二维单层材料：直接取一整片，只需设置扩胞与真空层')) : [
          ...row('Miller 指数', h('div', {}, (() => { const e = inp(B.slab, 'miller', { class: 'mono', placeholder: '111', 'data-k': 'slab-miller' }); e.onchange = () => { B.slab.termination = 'auto'; refreshTerm(); run(); }; return e; })(), chips), '立方晶系按惯用胞写，如 111、100、110、211；六方晶系可写四指数，如 0001、10-10、11-20、1-102'),
          ...row('原子层数', (() => { const e = inp(B.slab, 'layers', { type: 'number', min: 1, max: 60 }); e.onchange = () => { refreshTerm(); run(); }; return e; })(), '按高度区分的原子层（氧化物一层“化学计量单元”通常含 2–3 个原子层）'),
          h('label', {}, '终止面'), termSel, termHint]),
        ...row('面内大小', sel(B.slab, 'sizeMode', [['n', '扩胞倍数'], ['len', '目标尺寸（Å）']])),
        ...(B.slab.sizeMode === 'len' ? row('尺寸 a×b (Å)', inp(B.slab, 'target', { class: 'mono', placeholder: '20x20' }), '自动选择扩胞倍数，使边长不小于目标值') : row('扩胞', inp(B.slab, 'size', { class: 'mono', placeholder: '3x3' }))),
        ...row('真空层 (Å)', inp(B.slab, 'vacuum', { type: 'number' }), B.slab.targetC ? `已按 c = ${B.slab.targetC} Å 计算真空层；改这里会取消` : null),
        ...row('c 方向总长 (Å)', inp(B.slab, 'targetC', { type: 'number', placeholder: '可选，如 20' }), '填写后按“板层厚度 + 真空 = c”自动算真空层'),
        ...row('板层位置', sel(B.slab, 'align', [['bottom', '晶胞底部（真空在上方，推荐）'], ['center', '晶胞中间（上下各一半真空）']], false)),
        ...row('固定底层', inp(B.slab, 'fixLayers', { type: 'number', min: 0 })),
        h('h4', {}, '掺杂 / 元素替换（可选）'),
        ...row('掺杂元素', inp(B.slab, 'dopant', { class: 'mono', placeholder: '如 Cu、Ni、N；留空不掺杂', 'data-k': 'slab-dopant' }), '把顶层（最外层同类原子层）离中心最近的宿主原子换成它；多个时彼此分散'),
        ...row('替换 / 数量', h('div', { class: 'inline' },
          (() => { const els = [...new Set(findMaterial(mKey || '')?.sites || [])]; const e = select([['', '自动（金属换金属，非金属换非金属）'], ...els.map(x => [x, '替换 ' + x])], B.slab.dopantHost); e.dataset.k = 'slab-dopant-host'; e.onchange = () => { B.slab.dopantHost = e.value; run(); }; return e; })(),
          (() => { const e = inp(B.slab, 'dopantCount', { type: 'number', min: 1, max: 12, style: { flex: '0 0 72px' }, title: '掺杂原子个数' }); return e; })())),
        h('h4', {}, '吸附分子（可选）'),
        ...row('分子', inp(B.slab, 'ads', { placeholder: '名称或 SMILES，如 CO、H2O、苯酚自由基、[OH]' })),
        ...row('位点', sel(B.slab, 'site', [['top', '顶位 top'], ['bridge', '桥位 bridge'], ['fcc', 'fcc 空位'], ['hcp', 'hcp 空位'], ['hollow', '空位（四重/自动）'], ['dopant', '掺杂原子正上方']]), B.slab.site === 'dopant' && !String(B.slab.dopant).trim() ? '先在上面填写掺杂元素' : null),
        ...row('取向', sel(B.slab, 'orient', [['down', '自动：配位原子朝下（O、N、CO 的 C）'], ['flat', '平躺（分子平面平行于表面）'], ['upright', '竖直（长轴垂直表面）'], ['keep', '保持原坐标，第一个原子为锚点']], false)),
        ...row('高度 (Å)', inp(B.slab, 'height', { type: 'number', step: 0.1 }), '锚点原子（平躺时为分子最低点）距表面最高层的高度'));
    }
    form.innerHTML = ''; form.append(f);
  }
  let runSeq = 0;
  const doRun = async () => {
    const my = ++runSeq;
    warn.innerHTML = ''; info.textContent = '生成中…';
    try {
      let r;
      if (B.kind === 'describe') { info.textContent = B.result ? describe(B.result.structure) : '写一句描述，点“按描述生成”'; return; }
      if (B.kind === 'molecule') {
        const t = B.mol.input.trim(); if (!t) { info.textContent = '输入分子名称或 SMILES，或点下方常用分子'; mv.update(null); B.result = null; return; }
        r = await buildMolecule(B.mol.mode === 'smiles' ? { smiles: t } : { name: t });
      } else if (B.kind === 'complex') {
        const comps = B.cx.components.filter(c => c.name.trim()).map(c => (parseIon(c.name) ? { ion: c.name.trim(), count: c.count }
          : c.smiles ? { name: c.name.trim(), smiles: c.smiles, count: c.count, solvent: c.solvent }
          : /[=#()[\]@]/.test(c.name) && !/[一-龥]/.test(c.name) ? { smiles: c.name.trim(), count: c.count, solvent: c.solvent } : { name: c.name.trim(), count: c.count, solvent: c.solvent }));
        if (!comps.length) { info.textContent = '填写组分（至少一个分子或离子）'; mv.update(null); B.result = null; return; }
        r = await buildComplex({ components: comps, mode: B.cx.mode, ts: B.cx.ts, distance: B.cx.distance ? +B.cx.distance : null, deprotonate: !!B.cx.deprotonate, relax: B.cx.relax !== false, seed: B.cx.seed || 0 }, (t) => { if (my === runSeq) info.textContent = t + '…'; });
      } else if (B.kind === 'crystal') {
        if (B.cry.src === 'cod') { if (!B.cry.cod) { info.textContent = '输入化学式查找，然后点选一条记录'; mv.update(null); B.result = null; return; } info.textContent = `下载 COD ${B.cry.cod} 的 CIF…`; r = await codStructure(B.cry.cod); r.source = `COD ${B.cry.cod}（crystallography.net）`; if (B.cry.sc.some(v => v > 1)) r.structure = supercell(r.structure, ...B.cry.sc); }
        else if (B.cry.src === 'file') { if (!B.cry.file) { info.textContent = '选择 CIF / POSCAR 文件'; mv.update(null); B.result = null; return; } const s0 = parseStructure(basename(B.cry.file), (await api.fs.read(B.cry.file)).text); r = { structure: B.cry.sc.some(v => v > 1) ? supercell(s0, ...B.cry.sc) : s0, warnings: s0.warnings || [], source: basename(B.cry.file) }; }
        else if (B.cry.src === 'explicit') r = buildCrystal({ ...B.cry.explicit, supercell: B.cry.sc });
        else r = B.cry.src === 'proto' ? buildCrystal({ prototype: B.cry.prototype, elements: B.cry.elements, a: B.cry.a || null, c: B.cry.c || null, u: B.cry.u || null, x: B.cry.x || null, h: B.cry.h || null, primitive: B.cry.primitive, supercell: B.cry.sc })
          : buildCrystal({ material: B.cry.material, a: B.cry.a || null, primitive: B.cry.primitive, supercell: B.cry.sc });
      } else {
        if (!B.slab.material) { info.textContent = '选择体相材料或项目中的体相结构文件'; mv.update(null); B.result = null; return; }
        let bulkStructure = null, material = B.slab.material;
        if (material.startsWith('file:')) { const p = material.slice(5); bulkStructure = parseStructure(basename(p), (await api.fs.read(p)).text); material = null; }
        const two = (t) => String(t || '').split(/[x×*,\s]+/).map(Number).filter(v => v > 0);
        if (B.slab.termination === 'auto') {   // 预设 / 换材料后：优先上下对称的终止面
          let t = []; try { t = material ? surfaceTerminations({ material, miller: B.slab.miller || '111', layers: +B.slab.layers || 4 }) : []; } catch { /* */ }
          B.slab.termination = (t.find(o => o.symmetric) || t[0] || { termination: 0 }).termination;
          const ts = form.querySelector('[data-k="slab-term"]'); if (ts) ts.value = String(B.slab.termination);
        }
        r = await buildSlab({ material, bulkStructure, miller: B.slab.miller || '111', layers: +B.slab.layers || 4, size: B.slab.sizeMode === 'len' ? [1, 1] : two(B.slab.size || '1x1'), targetSize: B.slab.sizeMode === 'len' ? two(B.slab.target) : null,
          targetC: B.slab.targetC ? +B.slab.targetC : null, vacuum: +B.slab.vacuum || 15, align: B.slab.align, fixLayers: +B.slab.fixLayers || 0, termination: +B.slab.termination || 0,
          adsorbate: B.slab.ads ? (/[=#\[\]()]/.test(B.slab.ads) && !/[一-龥]/.test(B.slab.ads) ? { smiles: B.slab.ads } : { name: B.slab.ads }) : null, site: B.slab.site, height: +B.slab.height || 2,
          dopant: String(B.slab.dopant || '').trim() ? { element: String(B.slab.dopant).trim(), host: B.slab.dopantHost || null, count: Math.max(1, Math.round(+B.slab.dopantCount || 1)) } : null,
          anchor: B.slab.orient === 'keep' ? 0 : 'auto', orient: B.slab.orient === 'keep' ? null : B.slab.orient });
      }
      if (my !== runSeq) return;
      B.history = [];
      show(r);
    } catch (e) { if (my !== runSeq) return; B.result = null; mv.update(null); info.textContent = ''; warn.append(h('div', { class: 'issue error' }, h('div', {}, e.message))); }
    finally { toolBtns(); }
  };
  function show(r, { mark = [] } = {}) {
    B.result = r;
    mv.update(r.structure, { mark });
    warn.innerHTML = '';
    const q = r.charge ?? r.structure.charge, mu = r.multiplicity ?? r.structure.multiplicity;
    info.textContent = describe(r.structure) + (!r.structure.lattice && (q || (mu && mu > 1)) && !/电荷/.test(describe(r.structure)) ? `，电荷 ${q || 0}，多重度 ${mu || 1}` : '') + (r.info ? '。' + r.info : '') + '。来源：' + r.source;
    for (const w of r.warnings || []) warn.append(h('div', { class: 'issue ' + (/过近|失败|不满足|重叠|过大|未收敛/.test(w) ? 'warning' : 'info') }, h('div', {}, w)));
    if (B.aiNote && B.kind !== 'describe') warn.append(h('div', { class: 'issue info' }, h('div', {}, 'AI 说明：' + B.aiNote)));
    locHint.textContent = `保存时选择文件夹和文件名（默认 ${defaultName(r.structure)}）`;
  }
  function toolBtns() {
    const mol = !!B.result && !B.result.structure.lattice && B.result.structure.atoms.length > 1;
    xtbBtn.style.display = mol ? '' : 'none';
    const u = B.history[B.history.length - 1];
    undoBtn.style.display = u ? '' : 'none';
    if (u) { undoBtn.lastChild.textContent = '撤销' + u.label; undoBtn.title = '恢复' + u.label + '之前的结构'; }
    editBox.style.display = B.result ? '' : 'none';
  }
  // AI 修改：把当前结构（原子序号、元素、坐标、顶层 / 吸附 / 掺杂标记）交给 AI，AI 返回编辑操作，在本地执行
  async function aiEdit() {
    const r0 = B.result, t = editIn.value.trim();
    if (!r0) return toast('先生成结构', 'warn');
    if (!t) { editIn.focus(); return toast('写一句要怎么改', 'warn'); }
    editBtn.disabled = true;
    const p = progressList(stepsBox);
    try {
      p.step(`把结构和要求发给 AI（${state.settings?.llm?.model || '未设置模型'}）`);
      const s0 = r0.structure;
      const res = await api.llm.chat({ messages: [{ role: 'system', content: EDIT_SYS }, { role: 'user', content: `结构：${describe(s0)}\n${atomTable(s0)}\n\n修改要求：${t}` }], tools: [EDIT_TOOL] });
      const c = (res.message?.tool_calls || [])[0];
      if (!c) throw new Error(res.message?.content?.slice(0, 160) || 'AI 没有给出修改操作');
      const a = JSON.parse(c.function.arguments || '{}');
      if (!Array.isArray(a.ops) || !a.ops.length) throw new Error('AI 没有给出修改操作');
      p.step(`执行 ${a.ops.length} 个操作：${a.ops.map(o => o.op).join('、')}`);
      const e = applyEdits(s0, a.ops);
      const same = e.structure.atoms.length === s0.atoms.length;
      const mark = same ? e.structure.atoms.map((x, i) => { const y = s0.atoms[i]; return x.el !== y.el || Math.hypot(x.x - y.x, x.y - y.y, x.z - y.z) > 0.05 ? i : -1; }).filter(i => i >= 0) : [];
      B.history.push({ r: r0, label: ' AI 修改' });
      show({ ...r0, structure: e.structure, info: [r0.info, 'AI 修改：' + e.log.filter(x => !x.startsWith('⚠')).join('；')].filter(Boolean).join('；'),
        warnings: [...e.log.filter(x => x.startsWith('⚠')).map(x => x.slice(2)), ...(a.notes ? ['AI 说明：' + a.notes] : []), ...(r0.warnings || [])], source: r0.source + ' → AI 修改' }, { mark });
      p.done(`已修改${mark.length ? `（${mark.length} 个原子有变化，预览中以品红光晕标出）` : ''}；不满意可点“撤销 AI 修改”`, true);
      editIn.value = '';
    } catch (err) { p.done('AI 修改失败：' + err.message.slice(0, 160), false); }
    finally { editBtn.disabled = false; toolBtns(); }
  }
  async function preopt() {
    const r0 = B.result; if (!r0 || r0.structure.lattice) return;
    const { xtbPreopt, preoptWhere } = await import('./xtbpre.js');
    if (!preoptWhere()) { toast('还不能运行 xTB：请在“设置 → 本机程序”里选择本机 xtb，或先添加超算', 'warn', 7000); return; }
    const q = r0.charge ?? r0.structure.charge ?? 0, mult = r0.multiplicity ?? r0.structure.multiplicity ?? null;
    // 多电荷离子在气相里容易“掉”配体或转移质子：有水或带 ≥2 个电荷时用 ALPB(水) 隐式溶剂
    const water = B.kind === 'complex' && B.cx.components.some(c => /^(水|水分子|h2o|water)$/i.test(String(c.name).trim()));
    const solvent = water || Math.abs(q) >= 2 ? 'water' : '';
    const pairs = r0.ts ? (r0.pairs || []) : [];
    const p2 = progressList(stepsBox);
    xtbBtn.disabled = true;
    try {
      const sIn = Object.assign(cloneStructure(r0.structure), { charge: q, multiplicity: mult });
      const r = await xtbPreopt(sIn, { charge: q, pairs, solvent, onStep: (t) => p2.step(t) });
      p2.done(`xTB 预优化完成：E = ${r.energy != null ? r.energy.toFixed(6) + ' Eh' : '—'}，原子平均移动 ${r.rmsd.toFixed(2)} Å`, true);
      const note = `GFN2-xTB 预优化（${r.where === 'local' ? '本机' : '超算登录节点'}${solvent ? '，ALPB 水溶剂' : '，气相'}${r.constrained ? `，保持了 ${r.constrained} 个反应 / 配位距离` : ''}）：E = ${r.energy != null ? r.energy.toFixed(6) : '—'} Eh，原子平均移动 ${r.rmsd.toFixed(2)} Å`;
      B.history.push({ r: r0, label: '预优化' });
      show({ ...r0, structure: r.structure, charge: q, multiplicity: mult, source: r0.source + ' → xTB 预优化', warnings: [note, ...(r.converged ? [] : ['xTB 优化未完全收敛（已到最大步数）：结构已改善，可直接进入 DFT 优化，或再预优化一次']), ...r.warnings.map(w => 'xTB：' + w), ...(r0.warnings || []).filter(w => !/预优化/.test(w))] });
    } catch (e) { p2.done('xTB 预优化失败：' + e.message, false); }
    xtbBtn.disabled = false; toolBtns();
  }
  const run = debounce(doRun, 350);
  run.now = doRun;
  async function save(thenCalc) {
    if (!B.result) return toast('还没有生成结构', 'warn');
    const { saveStructureDialog } = await import('./savedlg.js');
    const pick = await saveStructureDialog({ defaultName: B.name || defaultName(B.result.structure), defaultDir: B.folder, title: thenCalc ? '保存结构，然后建立计算' : '保存结构' });
    if (!pick) return;
    const name = pick.name;
    const fname = B.result.structure.lattice && /\.xyz$/i.test(name) ? name.replace(/\.xyz$/i, '.vasp') : !B.result.structure.lattice && !/\.xyz$/i.test(name) ? name.replace(/\.[^.]*$/, '') + '.xyz' : name;
    const rel = pick.rel.replace(/[^/]+$/, fname);
    B.folder = pick.rel.includes('/') ? pick.rel.replace(/\/[^/]+$/, '') : '';
    try {
      const s = B.result.structure;
      if (B.result.charge != null && s.charge == null) s.charge = B.result.charge;
      if (B.result.multiplicity != null && s.multiplicity == null) s.multiplicity = B.result.multiplicity;
      const p = await saveStructure(s, rel, { open: !thenCalc });
      m.close(); toast(`已保存 ${rel}`, 'ok');
      if (thenCalc) { await openFile(p); emit('new-calc', { software: s.lattice ? 'vasp' : 'gaussian', structurePath: p, dir: p.replace(/[\\/][^\\/]+$/, '') }); }
    } catch (e) { toast(e.message, 'error'); }
  }
  renderNav(); await renderForm(); run();
  requestAnimationFrame(() => mv.resize());
  if (text && kind === 'describe') setTimeout(() => describeRule(), 60);
  return m;
}
// 新建结构窗口里的“AI 修改”：原子表（序号从 1 开始）+ 编辑操作
function atomTable(s) {
  const ads = new Set(s.lattice ? adsorbateAtoms(s) : []), dop = new Set(s.meta?.dopants || []);
  const slabZ = s.atoms.filter((_, i) => !ads.has(i)).map(a => a.z), zTop = slabZ.length ? Math.max(...slabZ) : 0;
  const tag = (a, i) => [ads.has(i) && '吸附分子', dop.has(i) && '掺杂', s.lattice && !ads.has(i) && a.z > zTop - 1.2 && '顶层', a.fix?.some(Boolean) && '固定'].filter(Boolean).join(',');
  const rows = s.atoms.map((a, i) => ({ a, i })).filter(({ a, i }) => s.atoms.length <= 500 || ads.has(i) || dop.has(i) || a.z > zTop - 3);
  const L = s.lattice ? `晶格（Å）：a=(${s.lattice[0].map(v => v.toFixed(3)).join(', ')}) b=(${s.lattice[1].map(v => v.toFixed(3)).join(', ')}) c=(${s.lattice[2].map(v => v.toFixed(3)).join(', ')})\n` : '';
  return `${L}原子（序号 元素 x y z [标记]）${rows.length < s.atoms.length ? `，只列出最上面 3 Å 与吸附分子（共 ${s.atoms.length} 个）` : ''}：\n` + rows.map(({ a, i }) => `${i + 1} ${a.el} ${a.x.toFixed(3)} ${a.y.toFixed(3)} ${a.z.toFixed(3)}${tag(a, i) ? ' [' + tag(a, i) + ']' : ''}`).join('\n');
}
const EDIT_SYS = `你在“新建结构”窗口里修改一个刚生成、还没保存的结构。调用一次 modify_structure，ops 按顺序执行；只做用户要求的修改，并在 notes 里用一句中文说明。
原子序号从 1 开始（见原子表），坐标为笛卡尔坐标（Å）。优先用不需要序号的写法：表面掺杂用 dope（自动选顶层离中心最近的宿主原子，多个时彼此分散）；把吸附分子移到某个原子正上方用 place_on（atoms 写 "adsorbate"，target 写 "dopant"、元素符号或序号）。
替换个别原子用 replace（atoms 写序号），删除用 delete，平移 translate，指定坐标 set_position，转动 rotate，键长 set_distance。`;
const EDIT_TOOL = { type: 'function', function: { name: 'modify_structure', description: '按顺序执行结构编辑操作。' + EDIT_OPS_DOC, parameters: { type: 'object', properties: {
  ops: { type: 'array', description: '编辑操作列表', items: { type: 'object' } }, notes: { type: 'string', description: '一句话说明做了什么' } }, required: ['ops'] } } };
const BUILDER_SYS = `你是计算化学建模助手。根据用户的描述调用且只调用一个建模工具（build_molecule / build_crystal / build_surface / build_complex），并在 notes 参数里用一句中文说明你的判断（例如选了哪个晶相、哪个反应位点）。
规则：分子优先给准确的 SMILES（注意电荷、自由基用 [O] 这类写法、立体化学）。
涉及两个或更多反应物 / 离子 + 分子 / 水合离子时用 build_complex：components 逐个列出（离子写 "Ce4+" 这类化学式；分子同时给中文 name 和准确的 smiles），mode 选 reaction / complex / solvate；过渡态搜索把 ts 设为 true。用户说“周围要有很多水 / 在水溶液中”时加一个 {"name":"水","count":10~16,"solvent":true}；金属离子与羧酸在水中反应时考虑 deprotonate=true。
晶体材料库没有的化合物（如复杂氧化物）用 build_crystal 的 lattice（a,b,c,alpha,beta,gamma）+ basis（完整晶胞内全部原子的分数坐标 [元素,x,y,z]）。
表面：吸附分子会自动让配位原子朝下；用户给出 Å 尺寸（如 20×20×20 Å）时用 target_size 与 target_c，而不是 size。TiO2 默认金红石，锐钛矿用 material "TiO2-anatase"。六方晶系的晶面可用四指数（如 [1,0,-1,0]）；氧化物表面要算表面能时 termination 设为 "symmetric"。二维材料（graphene、MoS2、TiS2、Ti3C2 等单层）晶面用 [0,0,1]，只需给扩胞。
掺杂 / 元素替换（如“Co3O4(001) 掺杂一个 Cu，苯酚自由基吸附在 Cu 上”）：material 仍是基体 Co3O4，dopant_element 填 Cu（dopant_host 可填 Co，dopant_count 个数），吸附在掺杂原子上时 site 设为 "dopant"；掺杂后体系一般需要更大的面内扩胞（至少 2×2）。`;
const BUILD_TOOLS_ALL = () => BUILD_TOOL_DEFS;
// 建模工具定义（新建结构对话框的“AI 识别”与 AI 对话共用）
const S_ = (type, description, extra = {}) => ({ type, description, ...extra });
export const BUILD_TOOL_DEFS = [
  ['build_molecule', '建立分子的三维结构并保存为 .xyz（openchemlib 构象 + MMFF94 力场优化）。优先给 SMILES；也可给名称（常用分子库/PubChem）', {
    smiles: S_('string', 'SMILES，如 CCO、c1ccccc1、[NH4+]、[O]c1ccccc1（苯氧自由基）'), name: S_('string', '分子名称（中文或英文），没有 SMILES 时使用'), xyz: S_('string', '仅当无法用 SMILES 描述时直接给 XYZ 坐标'),
    save_as: S_('string', '保存路径（相对项目根目录），默认 structures/<化学式>.xyz'), notes: S_('string', '一句话说明') }],
  ['build_crystal', '建立晶体体相结构并保存为 POSCAR 格式（.vasp）。材料库：' + Object.keys(MATERIALS).join(' ') + '。库里没有时：用原型+元素+晶格常数，或直接给 lattice + basis', {
    material: S_('string', '材料库中的名称，如 Cu、TiO2、TiO2-anatase、Co3O4、Fe2O3、MgO、graphene、MoS2'), prototype: S_('string', '自定义时的原型', { enum: Object.keys(PROTOTYPES) }),
    elements: S_('array', '自定义时各位点的元素，如 ["Co","Co","O"]（尖晶石 A B X）', { items: { type: 'string' } }), a: S_('number', '晶格常数 a（Å）'), c: S_('number', '晶格常数 c（Å）'), u: S_('number', '内坐标 u'), x: S_('number', '内坐标 x（刚玉）'), h: S_('number', '单层原型的层高 h（Å，mx2 / mx2_1t / mxene）'),
    lattice: S_('object', '显式晶格 {a,b,c,alpha,beta,gamma}（Å、度）'), basis: S_('array', '显式晶胞内全部原子的分数坐标，如 [["Li",0,0,0],["Co",0,0,0.5],["O",0,0,0.26]]', { items: { type: 'array' } }),
    primitive: S_('boolean', '使用原胞'), supercell: S_('array', '扩胞 [na,nb,nc]', { items: { type: 'integer' } }), save_as: S_('string', '保存路径，默认 structures/<材料>_bulk.vasp'), notes: S_('string', '一句话说明') }],
  ['build_surface', '按 Miller 指数切表面 slab（板层在晶胞底部、真空在上方；可选放置吸附分子，配位原子自动朝下），保存为 POSCAR 格式（.vasp）', {
    material: S_('string', '材料库名称，如 Pt、Cu、TiO2、TiO2-anatase、Co3O4'), bulk_path: S_('string', '或项目中的体相结构文件'), miller: S_('array', 'Miller 指数，立方晶系按惯用胞，如 [1,1,1]；六方晶系可给四指数 [1,0,-1,0]', { items: { type: 'integer' } }),
    termination: S_('string', '终止面：不填为默认切法；"symmetric" 选上下对称的终止面（算表面能推荐）；或给整数表示从第几个原子层开始切'),
    layers: S_('integer', '原子层数，默认 4'), size: S_('array', '面内扩胞倍数 [nx,ny]，默认 [3,3]', { items: { type: 'integer' } }), target_size: S_('array', '或面内目标尺寸 [Lx,Ly]（Å），自动选扩胞', { items: { type: 'number' } }),
    vacuum: S_('number', '真空层 Å，默认 15'), target_c: S_('number', '或 c 方向总长度（Å），自动算真空层'), fix_layers: S_('integer', '固定底部层数，默认 2'),
    adsorbate_smiles: S_('string', '吸附分子 SMILES，如 [C-]#[O+]（CO）、[O]c1ccccc1（苯氧自由基）'), adsorbate_name: S_('string', '或吸附分子名称'),
    dopant_element: S_('string', '表面掺杂元素，如 Cu、Ni、N（把顶层离中心最近的宿主原子换成它）'), dopant_host: S_('string', '被替换的元素，如 Co；不填时金属换金属、非金属换非金属'), dopant_count: S_('integer', '掺杂原子个数，默认 1（多个时彼此分散）'),
    orient: S_('string', '吸附取向', { enum: ['down', 'flat', 'upright'] }), site: S_('string', '吸附位点；"dopant" 表示吸附在掺杂原子正上方（用户说“吸附在 Cu 上”且 Cu 是掺杂元素时用它）', { enum: ['top', 'bridge', 'fcc', 'hcp', 'hollow', 'dopant'] }), height: S_('number', '锚点原子距表面（或距掺杂原子）高度 Å，默认 2.0'),
    save_as: S_('string', '保存路径，默认 structures/<名称>.vasp'), notes: S_('string', '一句话说明') }],
  ['build_complex', '组装多组分体系（非周期）：反应物对 / 过渡态初猜（反应位点相对）、金属离子 + 有机分子（离子放在羰基 O / sp² N 等配位原子的孤对方向）、水合 / 溶剂化离子。自动给出总电荷与多重度，保存为 .xyz', {
    components: S_('array', '组分列表，如 [{"name":"咖啡因","smiles":"Cn1cnc2c1c(=O)n(C)c(=O)n2C"},{"ion":"Ce4+"},{"name":"水","count":12,"solvent":true}]；分子同时给 name（中文名）和 smiles；溶剂（水等）标 solvent=true 并给数量，有金属时会先补满第一配位层、其余放第二层', { items: { type: 'object', properties: { name: { type: 'string' }, smiles: { type: 'string' }, ion: { type: 'string' }, count: { type: 'integer' }, solvent: { type: 'boolean' } } } }),
    deprotonate: S_('boolean', '羧酸去质子后以羧酸根配位（高价金属、水溶液中常见）'),
    mode: S_('string', 'reaction（反应物对）/ complex（配位或非共价复合物）/ solvate（中心离子 + 溶剂壳）', { enum: ['reaction', 'complex', 'solvate'] }),
    ts: S_('boolean', '用于过渡态搜索（位点间距更短，附带 TS 流程建议）'), distance: S_('number', '反应 / 配位位点间距（Å），不填自动'),
    save_as: S_('string', '保存路径，默认 structures/<化学式>.xyz'), notes: S_('string', '一句话说明（例如选择哪个原子作为反应位点及理由）') }, ['components']],
].map(([name, description, props, required = []]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: props, required } } }));
void icon; void COMMON; void $;
