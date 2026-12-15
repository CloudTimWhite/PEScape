// 3D 结构视窗（基于 3Dmol.js）：分子/晶体显示、晶胞、超胞预览、测距/测角、固定原子着色、截图
import { h, $ } from './dom.js';
import { latticeParams, formula, distance, add, scale, sub, norm, dot, cross } from '../../core/structure.js';
import { viewerColors } from './theme.js';
import { on } from './state.js';

let viewer = null;
let current = null;
let frames = null, frameIdx = 0, playTimer = null;
const opts = { style: 'ballstick', cell: true, labels: false, rep: [1, 1, 1] };
let picked = [];
// 元素配色：在 Jmol 配色基础上调得柔和一些（C 改为石板灰、N/O 更饱和），选中高亮用品红，二者不会混淆
let scheme = null;
export function elementScheme() {
  if (scheme) return scheme;
  const base = { ...($3Dmol.elementColors?.Jmol || {}) };
  Object.assign(base, { C: 0x8a949e, H: 0xf4f6f8, N: 0x3f6fff, O: 0xff4545, F: 0x8fdc5c, Cl: 0x2fcf5f, Br: 0xa9493a, I: 0x8f3fc4, S: 0xf2cf2c, P: 0xff8f1f, Si: 0xd8b48a, B: 0xffb0a8, Li: 0xb455f5, Na: 0x9b6bf2 });
  scheme = { prop: 'elem', map: base };
  return scheme;
}
const VDW = { H: 1.2, C: 1.7, N: 1.55, O: 1.52, F: 1.47, P: 1.8, S: 1.8, Cl: 1.75, Br: 1.85, I: 1.98 };
const listeners = [];
export const onViewerAction = (fn) => listeners.push(fn);

export function initViewer() {
  try { viewer = $3Dmol.createViewer($('#viewer3d'), { backgroundColor: viewerColors().background, backgroundAlpha: 0, antialias: true }); if (!viewer) throw new Error('WebGL 不可用'); try { viewer.setViewStyle({ style: 'outline', color: viewerColors().outline, width: 0.02 }); } catch { /* 旧版 3Dmol 不支持描边 */ } }
  catch (e) { viewer = null; $('#viewer3d').innerHTML = '<div class="empty" style="padding-top:80px">3D 显示不可用（WebGL 初始化失败）。<br>可尝试更新显卡驱动；编辑与计算功能不受影响。</div>'; console.warn(e); }
  const tools = $('#viewer-tools');
  const B = (label, fn, key, title = '') => { const b = h('button', { title, onclick: () => { if (viewer || label.startsWith('结构工具')) fn(b); } }, label); if (key) b.dataset.k = key; tools.append(b); return b; };
  const sep = () => tools.append(h('span', { class: 'sep' }));
  B('重置视角', () => { viewer.zoomTo(); viewer.zoom(current?.lattice ? 1.25 : 0.9); viewer.render(); }, null, '缩放到整个结构');
  sep();
  B('球棍', () => setStyle('ballstick'), 'ballstick');
  B('比例球', () => setStyle('sphere'), 'sphere');
  B('线框', () => setStyle('line'), 'line');
  tools.append(h('span', { class: 'sep per' }));
  B('晶胞', (b) => { opts.cell = !opts.cell; b.classList.toggle('on', opts.cell); draw(); }, 'cell', '显示晶胞边框');
  B('序号', (b) => { opts.labels = !opts.labels; b.classList.toggle('on', opts.labels); draw(); }, 'labels', '显示原子序号（与文件中的顺序一致）');
  B('2×2×1', (b) => { opts.rep = opts.rep[0] === 1 ? [2, 2, 1] : [1, 1, 1]; b.classList.toggle('on', opts.rep[0] > 1); draw(); }, 'rep', '周期性结构显示 2×2×1 超胞');
  for (const k of ['cell', 'rep']) tools.querySelector(`[data-k="${k}"]`).classList.add('per');
  sep();
  B('截图', () => { const a = document.createElement('a'); a.href = viewer.pngURI(); a.download = 'structure.png'; a.click(); }, null, '保存当前视图为 PNG');
  B('结构工具 ▾', (b) => listeners.forEach(fn => fn('tools', b)));
  syncButtons();
  on('theme', () => { if (viewer) { viewer.setBackgroundColor(viewerColors().background, 0); try { viewer.setViewStyle({ style: 'outline', color: viewerColors().outline, width: 0.02 }); } catch { /* */ } draw(true); } });
  new ResizeObserver(() => { if (viewer) { viewer.resize(); viewer.render(); } }).observe($('#viewer-canvas'));
}
function syncButtons() {
  for (const b of document.querySelectorAll('#viewer-tools button')) {
    const k = b.dataset.k;
    if (['ballstick', 'sphere', 'line'].includes(k)) b.classList.toggle('on', opts.style === k);
    if (k === 'cell') b.classList.toggle('on', opts.cell);
  }
}
function setStyle(s) { opts.style = s; syncButtons(); draw(); }

// 多帧（CREST 构象、优化轨迹、MD 轨迹）：显示帧滑块与播放按钮
export function showFrames(list, { keepView = false, energies = null } = {}) {
  stopPlay();
  frames = list && list.length > 1 ? list : null;
  frameIdx = frames ? Math.min(frameIdx, frames.length - 1) : 0;
  frameEnergies = energies;
  renderFrameBar();
  showStructure(frames ? frames[frameIdx] : list?.[0] || null, { keepView, fromFrames: true });
}
let frameEnergies = null;
function stopPlay() { clearInterval(playTimer); playTimer = null; }
function renderFrameBar() {
  let bar = $('#frame-bar');
  if (!bar) { bar = h('div', { id: 'frame-bar', class: 'frame-bar' }); $('#frame-slot').append(bar); }
  if (!frames) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden'); bar.innerHTML = '';
  const lab = h('span', { class: 'mono' });
  const upd = () => { lab.textContent = `帧 ${frameIdx + 1}/${frames.length}${frameEnergies?.[frameIdx] != null ? ` · ΔE ${frameEnergies[frameIdx].toFixed(2)}` : ''}`; };
  const rng = h('input', { type: 'range', min: 0, max: frames.length - 1, value: frameIdx, oninput: (e) => { frameIdx = +e.target.value; upd(); showStructure(frames[frameIdx], { keepView: true, fromFrames: true }); } });
  const play = h('button', { class: 'btn sm', onclick: () => {
    if (playTimer) { stopPlay(); play.textContent = '▶ 播放'; return; }
    play.textContent = '⏸ 暂停';
    playTimer = setInterval(() => { frameIdx = (frameIdx + 1) % frames.length; rng.value = frameIdx; upd(); showStructure(frames[frameIdx], { keepView: true, fromFrames: true }); }, 350);
  } }, '▶ 播放');
  bar.append(play, rng, lab); upd();
}
export const currentFrame = () => (frames ? { index: frameIdx, count: frames.length } : null);
export function showStructure(s, { keepView = false, fromFrames = false } = {}) {
  if (!fromFrames && frames) { frames = null; stopPlay(); renderFrameBar(); }
  current = s;
  picked = picked.filter(i => s && i < s.atoms.length);
  draw(keepView);
}
function expanded() {
  const s = current;
  if (!s) return { atoms: [], map: [] };
  const atoms = [], map = [];
  const [na, nb, nc] = s.lattice ? opts.rep : [1, 1, 1];
  for (let i = 0; i < na; i++) for (let j = 0; j < nb; j++) for (let k = 0; k < nc; k++) {
    const t = s.lattice ? add(add(scale(s.lattice[0], i), scale(s.lattice[1], j)), scale(s.lattice[2], k)) : [0, 0, 0];
    s.atoms.forEach((a, idx) => { atoms.push({ ...a, x: a.x + t[0], y: a.y + t[1], z: a.z + t[2], ghost: i + j + k > 0 }); map.push(idx); });
  }
  return { atoms, map };
}
function draw(keepView = true) {
  if (!viewer) { if (current) $('#viewer-info').textContent = `${formula(current)} · ${current.atoms.length} 个原子（3D 不可用）`; return; }
  const view = keepView ? viewer.getView() : null;
  viewer.removeAllModels(); viewer.removeAllShapes(); viewer.removeAllLabels();
  const info = $('#viewer-info');
  // 分子没有晶胞：隐藏“晶胞 / 2×2×1”，工具栏更紧凑
  document.querySelectorAll('#viewer-tools .per').forEach(b => b.classList.toggle('hidden', !current?.lattice));
  if (!current || !current.atoms.length) { info.textContent = '没有可显示的结构'; viewer.render(); return; }
  const { atoms, map } = expanded();
  const xyz = `${atoms.length}\n\n` + atoms.map(a => `${a.el} ${a.x} ${a.y} ${a.z}`).join('\n');
  const m = viewer.addModel(xyz, 'xyz');
  const styleFn = (extra = {}) => {
    const base = opts.style === 'sphere' ? { sphere: { scale: 0.95 } } : opts.style === 'line' ? { line: { linewidth: 2 }, sphere: { scale: 0.12 } } : { stick: { radius: 0.14 }, sphere: { scale: 0.3 } };
    for (const k of Object.keys(base)) Object.assign(base[k], { colorscheme: elementScheme() }, extra);
    return base;
  };
  // 选中光晕半径随显示方式变化，保证始终比原子球大一圈
  const haloR = (a) => (opts.style === 'sphere' ? (VDW[a.el] || 1.8) * 0.95 + 0.3 : opts.style === 'line' ? 0.45 : Math.max(0.6, (VDW[a.el] || 1.8) * 0.3 + 0.3));
  m.setStyle({}, styleFn());
  const fixIdx = [], ghostIdx = [];
  atoms.forEach((a, i) => { if (a.ghost) ghostIdx.push(i); else if (a.fix && a.fix.some(Boolean)) fixIdx.push(i); });
  if (fixIdx.length) m.setStyle({ index: fixIdx }, styleFn({ color: viewerColors().fixed }));
  if (ghostIdx.length) m.setStyle({ index: ghostIdx }, styleFn({ opacity: 0.4 }));
  m.setClickable({}, true, (atom) => {
    const idx = map[atom.index];
    // 再次点击已选原子 = 取消选择；不重复选同一个原子（避免出现 “C2–C2” 和 NaN 角度）
    if (picked.includes(idx)) picked = picked.filter(i => i !== idx);
    else { picked.push(idx); if (picked.length > 4) picked = [idx]; }
    draw(true);
    listeners.forEach(fn => fn('pick', idx));
    listeners.forEach(fn => fn('selection', [...picked]));
  });
  if (opts.cell && current.lattice) drawCell(current.lattice);
  if (opts.labels) atoms.forEach((a, i) => { if (!a.ghost) viewer.addLabel(`${map[i] + 1}`, { position: { x: a.x, y: a.y, z: a.z }, fontSize: 11, fontColor: '#ffffff', backgroundOpacity: 0.45, backgroundColor: '#1b2430', showBackground: true, inFront: true }); });
  // 问题标记：过近的原子对用红色标出
  for (const pm of problemMarks) {
    const [i, j] = pm.atoms; const A = current.atoms[i], B2 = current.atoms[j]; if (!A || !B2) continue;
    for (const a of [A, B2]) viewer.addSphere({ center: pos(a), radius: 0.62, color: viewerColors().bad || '#ee6a65', opacity: 0.35 });
    viewer.addCylinder({ start: pos(A), end: pos(B2), radius: 0.05, color: viewerColors().bad || '#ee6a65', dashed: true, fromCap: 1, toCap: 1 });
  }
  // 测量
  const msg = $('#viewer-msg');
  msg.classList.toggle('hidden', !picked.length);
  if (picked.length > 4) { msg.innerHTML = ''; msg.append(h('b', {}, `已选 ${picked.length} 个原子`), h('span', { class: 'dim' }, picked.slice(0, 12).map(i => `${current.atoms[i].el}${i + 1}`).join(' ') + (picked.length > 12 ? ' …' : '')), h('button', { class: 'btn sm ghost x', onclick: () => { picked = []; draw(true); listeners.forEach(fn => fn('selection', [])); } }, '清除选择')); picked.forEach(i => { const a = current.atoms[i]; viewer.addSphere({ center: pos(a), radius: haloR(a), color: viewerColors().select, opacity: 0.62 }); }); }
  else if (picked.length) {
    const P = picked.map(i => current.atoms[i]);
    const C = viewerColors();
    P.forEach((a, n) => {
      viewer.addSphere({ center: pos(a), radius: haloR(a), color: C.select, opacity: 0.62 });
      viewer.addLabel(`${n + 1}`, { position: pos(a), fontSize: 12, fontColor: C.selectText, backgroundColor: C.select, backgroundOpacity: 0.95, borderRadius: 6, inFront: true, alignment: 'bottomLeft', screenOffset: { x: 8, y: -8 } });
    });
    for (let k = 0; k + 1 < P.length; k++) viewer.addCylinder({ start: pos(P[k]), end: pos(P[k + 1]), radius: 0.05, color: C.select, dashed: true, fromCap: 1, toCap: 1 });
    msg.innerHTML = '';
    const lab = picked.map(i => `${current.atoms[i].el}${i + 1}`).join(' – ');
    const parts = [h('b', {}, lab)];
    for (let k = 0; k + 1 < picked.length; k++) parts.push(h('span', {}, `d(${picked[k] + 1},${picked[k + 1] + 1}) = ${distance(current, picked[k], picked[k + 1]).toFixed(3)} Å`));
    if (picked.length >= 3) parts.push(h('span', {}, `∠ = ${angle(P[0], P[1], P[2]).toFixed(2)}°`));
    if (picked.length === 4) parts.push(h('span', {}, `二面角 = ${dihedral(P[0], P[1], P[2], P[3]).toFixed(2)}°`));
    if (picked.length === 1) parts.push(h('span', { class: 'dim' }, `(${P[0].x.toFixed(3)}, ${P[0].y.toFixed(3)}, ${P[0].z.toFixed(3)})  再点 1–3 个原子测距离/角度/二面角`));
    msg.append(...parts, h('button', { class: 'btn sm ghost x', onclick: () => { picked = []; draw(true); listeners.forEach(fn => fn('selection', [])); } }, '清除选择'));
  }
  if (view) viewer.setView(view); else { viewer.zoomTo(); viewer.zoom(current.lattice ? 1.25 : 0.9); }
  viewer.render();
  let t = `${formula(current)}　${current.atoms.length} 个原子`;
  if (current.lattice) { const p = latticeParams(current.lattice); t += `　a ${p.a.toFixed(3)}  b ${p.b.toFixed(3)}  c ${p.c.toFixed(3)} Å　α ${p.alpha.toFixed(1)}  β ${p.beta.toFixed(1)}  γ ${p.gamma.toFixed(1)}°　V ${p.volume.toFixed(1)} Å³`; }
  const nf = current.atoms.filter(a => a.fix && a.fix.some(Boolean)).length;
  if (nf) t += `　固定 ${nf} 个`;
  t += picked.length ? '' : '　单击原子选择 / 测量，再次单击取消';
  info.textContent = t;
}
const pos = (a) => ({ x: a.x, y: a.y, z: a.z });
const pos3 = (a) => [a.x, a.y, a.z];
function drawCell(L) {
  const o = [0, 0, 0], [a, b, c] = L;
  const pts = [o, a, b, c, add(a, b), add(a, c), add(b, c), add(add(a, b), c)];
  const edges = [[0, 1], [0, 2], [0, 3], [1, 4], [1, 5], [2, 4], [2, 6], [3, 5], [3, 6], [4, 7], [5, 7], [6, 7]];
  for (const [i, j] of edges) viewer.addCylinder({ start: { x: pts[i][0], y: pts[i][1], z: pts[i][2] }, end: { x: pts[j][0], y: pts[j][1], z: pts[j][2] }, radius: 0.03, color: viewerColors().cell, dashed: true, fromCap: 1, toCap: 1 });
}
export const getPicked = () => [...picked];
// 由结构面板设置选中的原子（不触发 selection 回调，避免循环）
export function setPicked(list = []) { picked = [...new Set(list)].filter(i => current && i < current.atoms.length).slice(0, 50); draw(true); }
let problemMarks = [];
export function setProblemMarks(list = []) { problemMarks = list; if (current) draw(true); }
function angle(a, b, c) { const v1 = sub(pos3(a), pos3(b)), v2 = sub(pos3(c), pos3(b)); return Math.acos(Math.max(-1, Math.min(1, dot(v1, v2) / (norm(v1) * norm(v2) || 1)))) * 180 / Math.PI; }
function dihedral(a, b, c, d) {
  const b0 = sub(pos3(a), pos3(b)), b1 = sub(pos3(c), pos3(b)), b2 = sub(pos3(d), pos3(c));
  const n1 = norm(b1) || 1; const u = scale(b1, 1 / n1);
  const v = sub(b0, scale(u, dot(b0, u))), w = sub(b2, scale(u, dot(b2, u)));
  return Math.atan2(dot(cross(u, v), w), dot(v, w)) * 180 / Math.PI;
}
export const getCurrent = () => current;
export function resize() { viewer?.resize(); viewer?.render(); }

// 小型 3D 预览（新建结构对话框、AI 确认卡片）：返回 { update(structure), dispose() }
export function miniViewer(host, { background = null, spin = false } = {}) {
  let v = null;
  try { v = $3Dmol.createViewer(host, { backgroundColor: background || viewerColors().background, antialias: true }); } catch { v = null; }
  // 预览区大小变化（例如右侧出现进度清单、窗口缩放）时重新适配，避免结构被裁掉或挤到角落；用户手动转动 / 缩放后不再自动适配
  let touched = false, last = null, fitT = null;
  host.addEventListener('mousedown', () => { touched = true; }); host.addEventListener('wheel', () => { touched = true; }, { passive: true });
  const fit = () => { if (!v || !last) return; v.resize(); if (!touched) { v.zoomTo(); v.zoom(last.lattice ? 1.1 : 0.85); } v.render(); };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { clearTimeout(fitT); fitT = setTimeout(fit, 60); }) : null;
  ro?.observe(host);
  const api = {
    // mark：要标出的原子（0 起）；结构里记录的掺杂原子也一并标出（品红光晕，与选中原子同色）
    update(s, { mark = [] } = {}) {
      last = s; touched = false;
      if (!v) { host.textContent = s ? `${formula(s)}（3D 预览不可用）` : ''; return; }
      v.clear();
      if (!s || !s.atoms.length) { v.render(); return; }
      const m = v.addModel(`${s.atoms.length}\n\n` + s.atoms.map(a => `${a.el} ${a.x} ${a.y} ${a.z}`).join('\n'), 'xyz');
      m.setStyle({}, { stick: { radius: 0.12, colorscheme: elementScheme() }, sphere: { scale: 0.27, colorscheme: elementScheme() } });
      const fixed = s.atoms.map((a, i) => (a.fix?.some(Boolean) ? i : -1)).filter(i => i >= 0);
      if (fixed.length) m.setStyle({ index: fixed }, { stick: { radius: 0.12, color: viewerColors().fixed }, sphere: { scale: 0.27, color: viewerColors().fixed } });
      for (const i of new Set([...(s.meta?.dopants || []), ...mark])) { const a = s.atoms[i]; if (a) v.addSphere({ center: { x: a.x, y: a.y, z: a.z }, radius: 0.78, color: viewerColors().select, opacity: 0.38 }); }
      if (s.lattice) {
        const [a, b, c] = s.lattice; const P0 = [[0, 0, 0], a, b, c, add(a, b), add(a, c), add(b, c), add(add(a, b), c)];
        for (const [i, j] of [[0, 1], [0, 2], [0, 3], [1, 4], [1, 5], [2, 4], [2, 6], [3, 5], [3, 6], [4, 7], [5, 7], [6, 7]])
          v.addLine({ start: { x: P0[i][0], y: P0[i][1], z: P0[i][2] }, end: { x: P0[j][0], y: P0[j][1], z: P0[j][2] }, color: viewerColors().cell, dashed: true });
      }
      v.resize(); v.zoomTo(); v.zoom(s.lattice ? 1.2 : 0.85);
      // 表面模型（c 方向有真空层）：改成斜侧视，能看清板层在底部、吸附分子在上方
      if (s.lattice) { try { const zs = s.atoms.map(a => a.z), c = Math.hypot(...s.lattice[2]); if (c - (Math.max(...zs) - Math.min(...zs)) > 6) { v.rotate(-72, 'x'); v.rotate(18, 'z'); v.zoomTo(); v.zoom(1.1); } } catch { /* */ } }
      if (spin && !matchMedia('(prefers-reduced-motion: reduce)').matches) v.spin('y', 0.5); else v.spin(false);
      v.render();
    },
    resize() { v?.resize(); v?.render(); },
    dispose() { ro?.disconnect(); clearTimeout(fitT); try { v?.spin(false); v?.clear(); } catch { /* */ } host.innerHTML = ''; },
    get viewer() { return v; },
  };
  return api;
}
