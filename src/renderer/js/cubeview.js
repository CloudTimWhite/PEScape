// 格点数据（Gaussian cube：Multiwfn / cubegen 生成的轨道、电子密度、ESP、ELF 等）等值面查看器
// 用 3Dmol.js 的 VolumeData 画正负两个等值面，可调等值面数值、透明度、颜色；可以截图保存
import { h, icon, basename, dirname, fmtSize } from './dom.js';
import { api, on } from './state.js';
import { modal, toast } from './ui.js';
import { elementScheme } from './viewer.js';
import { viewerColors } from './theme.js';
import { parseCubeAtoms, formula } from '../../core/structure.js';

const MAX = 300 * 1048576;
export async function openCube(path) {
  let st = null; try { st = await api.fs.stat(path); } catch { /* */ }
  if (st?.size > MAX) { toast(`${basename(path)} 有 ${fmtSize(st.size)}，太大了（上限 300 MB）。可以在 Multiwfn 里用较粗的格点重新生成`, 'warn', 8000); return; }
  const host = h('div', { class: 'cube-view' });
  const info = h('div', { class: 'muted', style: { fontSize: '12px' } }, '读取中…');
  const iso = h('input', { type: 'range', min: -4, max: 0, step: 0.01, value: Math.log10(0.05), 'data-k': 'cube-iso' });
  const isoTxt = h('input', { type: 'number', step: 0.001, value: 0.05, style: { width: '90px' } });
  const op = h('input', { type: 'range', min: 0.2, max: 1, step: 0.05, value: 0.85 });
  const both = h('input', { type: 'checkbox', checked: true });
  const cPos = h('input', { type: 'color', value: '#2f80ed' }), cNeg = h('input', { type: 'color', value: '#e8a33d' });
  const shot = h('button', { class: 'btn sm', onclick: () => { try { const a = h('a', { href: v.pngURI(), download: basename(path).replace(/\.[^.]+$/, '') + '.png' }); a.click(); } catch (e) { toast('截图失败：' + e.message, 'error'); } } }, icon('download2'), '保存图片');
  const m = modal({ title: `等值面 · ${basename(path)}`, width: 'min(1100px, 94vw)', className: 'cube-modal',
    body: h('div', { class: 'cube-wrap' }, host, h('div', { class: 'cube-side' },
      h('div', { class: 'cs-h' }, '等值面'), h('div', { class: 'cs-row' }, iso, isoTxt),
      h('label', { class: 'check' }, both, '同时显示负值等值面（轨道、ESP 等有正负的数据）'),
      h('div', { class: 'cs-row' }, h('span', { class: 'muted' }, '正'), cPos, h('span', { class: 'muted' }, '负'), cNeg),
      h('div', { class: 'cs-h' }, '透明度'), op,
      h('div', { class: 'cs-h' }, '文件'), info,
      h('div', { class: 'cs-row', style: { marginTop: '8px', flexWrap: 'wrap' } }, shot, h('button', { class: 'btn sm', onclick: () => api.app.reveal(path) }, icon('folder'), '在文件夹中显示')),
      h('div', { class: 'hint', style: { marginTop: '10px' } }, '常用等值面：分子轨道 0.02–0.05，电子密度 0.001–0.05，ELF 0.7–0.8，ESP ±0.01–0.03（a.u.）'))),
    onClose: () => { try { v?.clear(); } catch { /* */ } } });
  let v = null, vol = null;
  try {
    const r = await api.fs.read(path, { maxBytes: MAX });
    if (r.binary) throw new Error('不是文本格式的 cube 文件');
    const text = r.text;
    const head = parseCubeAtoms(text);
    v = $3Dmol.createViewer(host, { backgroundColor: viewerColors().background, antialias: true });
    const mdl = v.addModel(`${head.structure.atoms.length}\n\n` + head.structure.atoms.map(a => `${a.el} ${a.x} ${a.y} ${a.z}`).join('\n'), 'xyz');
    mdl.setStyle({}, { stick: { radius: 0.11, colorscheme: elementScheme() }, sphere: { scale: 0.24, colorscheme: elementScheme() } });
    vol = new $3Dmol.VolumeData(text, 'cube');
    let lo = Infinity, hi = -Infinity; const d = vol.data; for (let i = 0; i < d.length; i += Math.max(1, Math.floor(d.length / 400000))) { if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; }
    const signed = lo < -1e-6 && hi > 1e-6;
    both.checked = signed;
    const def = signed ? Math.min(0.05, Math.max(Math.abs(lo), hi) / 4) : Math.min(0.05, hi / 4);
    isoTxt.value = +def.toPrecision(2); iso.value = Math.log10(Math.max(1e-4, def));
    info.textContent = `${formula(head.structure)} · ${head.structure.atoms.length} 原子 · 格点 ${head.grid.join('×')} · 数值范围 ${lo.toExponential(2)} ~ ${hi.toExponential(2)} · ${fmtSize(r.size || text.length)}`;
    const draw = () => {
      v.removeAllShapes();
      const val = Math.abs(+isoTxt.value) || 0.05, o = +op.value;
      v.addIsosurface(vol, { isoval: val, color: cPos.value, opacity: o, smoothness: 2 });
      if (both.checked) v.addIsosurface(vol, { isoval: -val, color: cNeg.value, opacity: o, smoothness: 2 });
      v.render();
    };
    iso.oninput = () => { isoTxt.value = (+Math.pow(10, +iso.value).toPrecision(2)); draw(); };
    isoTxt.onchange = () => { iso.value = Math.log10(Math.max(1e-4, Math.abs(+isoTxt.value) || 0.05)); draw(); };
    for (const e of [op, both, cPos, cNeg]) e.oninput = draw;
    both.onchange = draw;
    v.zoomTo(); draw(); v.zoom(0.9); v.render();
  } catch (e) { info.textContent = '无法显示：' + e.message; host.append(h('div', { class: 'empty', style: { margin: 'auto' } }, '无法显示：' + e.message)); }
  void dirname; return m;
}
on('view-cube', ({ path }) => openCube(path));
