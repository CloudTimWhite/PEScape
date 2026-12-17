// Gaussian 输入文件的通用解析工具：段落布局（行号）、路由行分词、关键词合并、多步作业（--Link1--）拆分
// gaussian.js（生成）、rules/gaussian.js（规则库）、inputedit.js（原地修改）共用，避免各自写一套解析
import { isGhostToken } from './structure.js';

// 输入文件的行号布局：[AI-generated] 等 ! 注释行保持原位，按 Gaussian 的段落规则定位各部分
export function gjfLayout(text) {
  const L = String(text).replace(/\r/g, '').split('\n');
  const isC = (k) => /^\s*!/.test(L[k] || '');
  const r = { lines: L, link0: [], route: [], title: [], cm: -1, atoms: [], tv: [], ghost: [], extraStart: -1 };
  let i = 0;
  const skipC = () => { while (i < L.length && isC(i)) i++; };
  skipC();
  while (i < L.length && (/^\s*%/.test(L[i]) || isC(i))) { if (!isC(i)) r.link0.push(i); i++; }
  while (i < L.length && (!L[i].trim() || isC(i))) i++;
  while (i < L.length && L[i].trim()) { if (!isC(i)) r.route.push(i); i++; }
  i++; skipC();
  while (i < L.length && L[i].trim()) { if (!isC(i)) r.title.push(i); i++; }
  i++; skipC();
  if (i < L.length) r.cm = i++;
  while (i < L.length && L[i].trim()) {
    if (!isC(i)) { const tok = L[i].trim().split(/[\s,]+/)[0]; const el = tok.replace(/\(.*\)/, '').split(/[-_]/)[0]; (isGhostToken(tok) ? r.ghost : /^tv$/i.test(el) ? r.tv : r.atoms).push(i); }
    i++;
  }
  r.extraStart = i + 1 < L.length ? i + 1 : -1;
  return r;
}

// 按顶层空白分词（括号内的空格不拆）
export function splitRoute(route) {
  const out = []; let cur = '', depth = 0;
  for (const ch of String(route)) { if (ch === '(') depth++; if (ch === ')') depth = Math.max(0, depth - 1); if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch; }
  if (cur) out.push(cur);
  return out;
}
const KW_ALIAS = { integral: 'int', population: 'pop', geometry: 'geom' };
// 选项互斥的关键词：值冲突时保留后出现的（附加关键词里写的通常是用户本意）
const SINGLE_VALUE = new Set(['empiricaldispersion', 'int', 'guess']);
export const kwOf = (tok) => { const k = tok.split(/[=(]/)[0].toLowerCase(); return KW_ALIAS[k] || k; };
export function optsOf(tok) {
  const m = tok.match(/^[^=(]+(?:=)?\(?(.*?)\)?$/); const raw = tok.includes('=') || tok.includes('(') ? (m?.[1] || '') : '';
  const out = []; let cur = '', depth = 0;
  for (const ch of raw) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch; }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const isModelTok = (t) => /\//.test(t) && !/=/.test(t.split('/')[0]);

// 路由行结构化：{ prefix, model: {method, basis, tok} | null, kws: [{ tok, kw, name, opts }] }
export function parseRoute(route) {
  const toks = splitRoute(String(route || '').trim());
  const prefix = /^#/.test(toks[0] || '') && !/\//.test(toks[0]) ? toks.shift() : null;
  let model = null; const kws = [];
  for (const t of toks) {
    if (isModelTok(t)) { if (!model) { const [method, ...b] = t.split('/'); model = { method, basis: b.join('/'), tok: t }; } continue; }
    kws.push({ tok: t, kw: kwOf(t), name: t.split(/[=(]/)[0], opts: optsOf(t) });
  }
  return { prefix, model, kws, has: (k) => kws.some(x => x.kw === k), get: (k) => kws.find(x => x.kw === k) || null };
}
export const fmtKw = (e) => (e.opts.length === 0 ? e.name : e.opts.length === 1 && !/[,=]/.test(e.opts[0]) ? `${e.name}=${e.opts[0]}` : `${e.name}=(${e.opts.join(',')})`);

// 路由行规范化：合并重复关键词（Opt 写了两遍、SCRF 两遍…），找出互相冲突的选项
export function normalizeRoute(route) {
  const toks = splitRoute(String(route).trim());
  const prefix = /^#/.test(toks[0] || '') && !/\//.test(toks[0]) ? toks.shift() : '#p';
  const merged = [], conflicts = [], order = [], map = new Map();
  let mb = null;
  for (const t of toks) {
    if (isModelTok(t)) {        // 方法/基组
      if (mb && mb.toLowerCase() !== t.toLowerCase()) conflicts.push(`方法/基组写了两次：${mb} 与 ${t}（保留 ${mb}）`);
      if (!mb) { mb = t; order.push('@mb'); } else if (mb.toLowerCase() === t.toLowerCase()) merged.push(t);
      continue;
    }
    const k = kwOf(t);
    if (!map.has(k)) { map.set(k, { name: t.split(/[=(]/)[0], opts: optsOf(t) }); order.push(k); continue; }
    const e = map.get(k), add = optsOf(t);
    if (SINGLE_VALUE.has(k) && add.length && e.opts.length && add.join(',').toLowerCase() !== e.opts.join(',').toLowerCase()) { conflicts.push(`${e.name} 写了两次且取值不同：${e.opts.join(',')} 与 ${add.join(',')}（保留后者）`); e.opts = add; continue; }
    // 同一选项写了两次且取值不同（NStates=10 与 NStates=30）：保留后写的
    const optKey = (x) => x.split('=')[0].toLowerCase();
    for (const o of add) {
      if (e.opts.some(x => x.toLowerCase() === o.toLowerCase())) continue;
      const i = o.includes('=') ? e.opts.findIndex(x => x.includes('=') && optKey(x) === optKey(o)) : -1;
      if (i >= 0) { conflicts.push(`${e.name} 的 ${o.split('=')[0]} 写了两次：${e.opts[i]} 与 ${o}（保留后者）`); e.opts[i] = o; } else e.opts.push(o);
    }
    merged.push(e.name);
  }
  const line = [prefix, ...order.map(k => (k === '@mb' ? mb : fmtKw(map.get(k))))].join(' ');
  return { route: line, merged: [...new Set(merged)], conflicts, changed: merged.length > 0 || conflicts.length > 0 };
}

// 改写路由行中的某个关键词（不存在时追加）：fn(opts) → 新选项数组；返回 null 表示删除该关键词
export function editRouteKw(route, kw, fn, name = null) {
  const toks = splitRoute(String(route).trim());
  let found = false;
  const out = [];
  for (const t of toks) {
    if (!isModelTok(t) && !/^#/.test(t) && kwOf(t) === kw) {
      found = true;
      const opts = fn(optsOf(t));
      if (opts) out.push(fmtKw({ name: t.split(/[=(]/)[0], opts }));
      continue;
    }
    out.push(t);
  }
  if (!found) { const opts = fn([]); if (opts) out.push(fmtKw({ name: name || kw, opts })); }
  return out.join(' ');
}
// 替换路由行里的 方法/基组
export function setRouteModel(route, method, basis) {
  return splitRoute(String(route).trim()).map(t => (isModelTok(t) ? `${method}/${basis}` : t)).join(' ');
}

// 多步作业：按 --Link1-- 拆分，返回 [{ text, offset }]（offset 为该步第一行在整个文件中的行号，0 起）
export function splitSteps(text) {
  const L = String(text).replace(/\r/g, '').split('\n');
  const out = []; let start = 0;
  L.forEach((l, i) => { if (/^\s*--link1--\s*$/i.test(l)) { out.push({ text: L.slice(start, i).join('\n'), offset: start }); start = i + 1; } });
  out.push({ text: L.slice(start).join('\n'), offset: start });
  return out;
}
