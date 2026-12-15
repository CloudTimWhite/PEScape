// 轻量 SVG 图表：折线 / 柱状 / 棒状谱（带高斯展宽）
import { cssVar } from './theme.js';
const NS = 'http://www.w3.org/2000/svg';
const el = (t, a = {}) => { const e = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };

function niceTicks(lo, hi, n = 5) {
  if (!isFinite(lo) || !isFinite(hi)) return [0, 1];
  if (lo === hi) { lo -= 1; hi += 1; }
  const step0 = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= step0) || step0;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}
// 刻度标签：按刻度间隔决定小数位，避免 -76.409 / -76.409 这样的重复标签
const fmtFor = (step) => { const d = Math.max(0, Math.min(8, Math.ceil(-Math.log10(Math.abs(step) || 1)) + (/^2\.5/.test(String(Math.abs(step) / Math.pow(10, Math.floor(Math.log10(Math.abs(step) || 1))))) ? 1 : 0))); return (v) => { const a = Math.abs(v); return a !== 0 && (a < 1e-4 || a >= 1e6) ? v.toExponential(2) : v.toFixed(d); }; };

export function chart(spec, { width = 460, height = 220 } = {}) {
  const C = { grid: cssVar('--border'), text: cssVar('--muted'), axis: cssVar('--dim'), s1: cssVar('--accent'), s2: cssVar('--violet'), neg: cssVar('--red'), stick: cssVar('--blue') };
  const wrap = document.createElement('div'); wrap.className = 'chart';
  const t = document.createElement('div'); t.className = 'ct'; t.textContent = spec.title || ''; wrap.append(t);
  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', style: `max-width:${Math.round(width * 1.25)}px;display:block` });
  const L = 74, R = 12, T = 22, B = 34, W = width - L - R, H = height - T - B;
  let xs, ys, ys2 = spec.y2 || null;
  if (spec.sticks) {
    const st = spec.sticks.filter(s => isFinite(s[0]) && isFinite(s[1]));
    const xmin = Math.min(...st.map(s => s[0])) - 40, xmax = Math.max(...st.map(s => s[0])) + 40;
    xs = []; ys = [];
    const sig = (xmax - xmin) / 60;
    for (let i = 0; i <= 300; i++) { const x = xmin + (xmax - xmin) * i / 300; xs.push(x); ys.push(st.reduce((s, [c, f]) => s + f * Math.exp(-((x - c) ** 2) / (2 * sig * sig)), 0)); }
    const m = Math.max(...ys) || 1; const fm = Math.max(...st.map(s => s[1])) || 1;
    ys = ys.map(v => v / m * fm);
    spec = { ...spec, _sticks: st };
  } else {
    ys = spec.y.map(Number);
    xs = spec.x ? spec.x.map(Number) : ys.map((_, i) => i + 1);
  }
  const tr = spec.log ? (v) => Math.log10(Math.max(v, 1e-12)) : (v) => v;
  const all = [...ys, ...(ys2 || [])].map(tr).filter(isFinite);
  let ylo = Math.min(...all), yhi = Math.max(...all);
  if (spec.bars || spec._sticks) ylo = Math.min(0, ylo);
  const pad = (yhi - ylo) * 0.06 || 1; ylo -= spec.bars || spec._sticks ? 0 : pad; yhi += pad;
  let xlo = Math.min(...xs), xhi = Math.max(...xs);
  if (spec.bars) { xlo -= 0.6; xhi += 0.6; }
  const X = (v) => L + (xhi === xlo ? W / 2 : (v - xlo) / (xhi - xlo) * W);
  const Y = (v) => T + (yhi - tr(v)) / (yhi - ylo) * H;
  const Yt = (v) => T + (yhi - v) / (yhi - ylo) * H;
  const yt = niceTicks(ylo, yhi), fy = fmtFor(yt.length > 1 ? yt[1] - yt[0] : 1);
  for (const v of yt) {
    svg.append(el('line', { x1: L, x2: L + W, y1: Yt(v), y2: Yt(v), stroke: C.grid, 'stroke-width': 1 }));
    const tx = el('text', { x: L - 6, y: Yt(v) + 4, 'text-anchor': 'end', 'font-size': 10.5, fill: C.text }); tx.textContent = spec.log ? '1e' + v : fy(v); svg.append(tx);
  }
  if (spec.bars) {
    // 柱状图：每根柱子下标注类别（原子标签或序号），太多时抽稀
    const every = Math.ceil(xs.length / 16);
    xs.forEach((x, i) => { if (i % every) return; const tx = el('text', { x: X(x), y: T + H + 16, 'text-anchor': 'middle', 'font-size': 10.5, fill: C.text }); tx.textContent = spec.labels?.[i] ?? String(x); svg.append(tx); });
  }
  const xt = spec.bars ? [] : niceTicks(xlo, xhi, 6), fx = fmtFor(xt.length > 1 ? xt[1] - xt[0] : 1);
  for (const v of xt) {
    if (v < xlo || v > xhi) continue;
    const tx = el('text', { x: X(v), y: T + H + 16, 'text-anchor': 'middle', 'font-size': 10.5, fill: C.text }); tx.textContent = fx(v); svg.append(tx);
  }
  svg.append(el('line', { x1: L, x2: L, y1: T, y2: T + H, stroke: C.axis }));
  svg.append(el('line', { x1: L, x2: L + W, y1: T + H, y2: T + H, stroke: C.axis }));
  if (spec.xlabel) { const tx = el('text', { x: L + W, y: height - 4, 'text-anchor': 'end', 'font-size': 11, fill: C.text }); tx.textContent = spec.xlabel; svg.append(tx); }
  if (spec.ylabel) { const tx = el('text', { x: 4, y: 12, 'font-size': 11, fill: C.text }); tx.textContent = spec.ylabel; svg.append(tx); }
  if (spec.bars) {
    const bw = Math.max(2, Math.min(60, W / (xs.length + 1.2) * 0.7));
    xs.forEach((x, i) => { const y0 = Yt(Math.max(0, ylo)), y = Y(ys[i]); svg.append(el('rect', { x: X(x) - bw / 2, y: Math.min(y, y0), width: bw, height: Math.abs(y0 - y) || 1, fill: ys[i] < 0 ? C.neg : C.s1, opacity: .85, rx: 2 })); });
  } else {
    const path = (arr, color) => { let d = ''; arr.forEach((v, i) => { if (!isFinite(tr(v))) return; d += (d ? 'L' : 'M') + X(xs[i]).toFixed(1) + ',' + Y(v).toFixed(1); }); svg.append(el('path', { d, fill: 'none', stroke: color, 'stroke-width': 2 })); };
    path(ys, C.s1); if (ys2) path(ys2, C.s2);
    if (xs.length <= 60 && !spec._sticks) xs.forEach((x, i) => svg.append(el('circle', { cx: X(x), cy: Y(ys[i]), r: 2.4, fill: C.s1 })));
    if (spec._sticks) for (const [c, f] of spec._sticks) svg.append(el('line', { x1: X(c), x2: X(c), y1: Yt(0), y2: Y(f), stroke: C.stick, 'stroke-width': 1.5 }));
  }
  wrap.append(svg);
  return wrap;
}
