// 修改已有输入文件：只改动需要改的行，其余（注释、自定义关键词、附加段）原样保留
// 供“参数面板”（表单修改 + 红绿对比确认）与 AI 工具共用
import { JOB_TYPES, defaultMultiplicity } from './gaussian.js';
import { gjfLayout, normalizeRoute } from './gjf.js';
import { parseGJF, parsePOSCAR, writeXYZ, writePOSCAR, parseStructure, detectFormat, electronCount } from './structure.js';
import { toAscii } from './ascii.js';
import { dispersionFor, methodInfo, methodBasisToken, isNoBasisMethodToken } from './catalog.js';

// ---------- Gaussian 路由行 ----------
export function tokenizeRoute(route) {
  const out = []; let cur = '', depth = 0;
  for (const ch of String(route)) {
    if (ch === '(') depth++; if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const JOB_TOKEN = /^(opt|freq|irc|td|tda|sp|nmr|scan)\b/i;
function classify(tokens) {
  const c = { prefix: '#p', mb: -1, job: [], disp: -1, scrf: -1, other: [] };
  tokens.forEach((t, i) => {
    if (i === 0 && /^#[pnt]?$/i.test(t)) { c.prefix = t; c.prefixIdx = 0; return; }
    if (c.mb < 0 && (/^[^=/]+\/[^=]+$/.test(t.replace(/^#[pnt]?/i, '')) || isNoBasisMethodToken(t))) { c.mb = i; return; }   // 方法/基组，或不写基组的方法（PM6、CBS-QB3）
    if (JOB_TOKEN.test(t)) { c.job.push(i); return; }
    if (/^empiricaldispersion\s*=/i.test(t)) { c.disp = i; return; }
    if (/^scrf\b/i.test(t)) { c.scrf = i; return; }
    c.other.push(i);
  });
  return c;
}
export function jobFromTokens(toks, constraints = null) {
  const j = toks.join(' ').toLowerCase();
  if (/\birc\b/.test(j)) return 'irc';
  if (/\bnmr\b/.test(j)) return 'nmr';
  const opt = /\bopt\b|\bopt=/.test(j), freq = /\bfreq\b|\bfreq=/.test(j), td = /\btda?\b|\btda?=/.test(j);
  // ModRedundant 只有在约束段里有扫描（S）时才算“柔性扫描”；只有冻结（F）时仍是普通优化
  if (opt && /modredundant/.test(j) && (constraints == null || constraints.some(c => /\sS\s/i.test(' ' + c + ' ')))) return 'scan';
  if (opt && /\bts\b|[(,]ts[,)]|=ts\b/.test(j)) return 'ts';
  if (opt && td) return 'opttd';
  if (td) return 'td';
  if (opt && freq) return 'optfreq';
  if (opt) return 'opt';
  if (freq) return 'freq';
  return 'sp';
}
// 读出已有 gjf 的参数（表单初值）
export function gjfParams(text) {
  const lay = gjfLayout(text);
  const L = lay.lines;
  const g = parseGJF(text);
  const link = (re) => { const l = lay.link0.map(i => L[i]).find(x => re.test(x)); return l ? l.split('=').slice(1).join('=').trim() : ''; };
  const toks = tokenizeRoute(lay.route.map(i => L[i].trim()).join(' '));
  const c = classify(toks);
  const mbTok = c.mb >= 0 ? toks[c.mb].replace(/^#[pnt]?/i, '') : '';
  const [method = '', basis = ''] = mbTok.split('/');
  const disp = c.disp >= 0 ? toks[c.disp].split('=').slice(1).join('=').replace(/[()]/g, '') : 'none';
  let solvent = '', solventModel = 'SMD';
  if (c.scrf >= 0) {
    const t = toks[c.scrf];
    solvent = t.match(/solvent\s*=\s*([^,)\s]+)/i)?.[1] || (/scrf$/i.test(t) ? 'Water' : '');
    solventModel = /smd/i.test(t) ? 'SMD' : /cpcm/i.test(t) ? 'CPCM' : /pcm|iefpcm/i.test(t) ? 'PCM' : 'SMD';
  }
  return {
    nproc: link(/^\s*%nproc(shared)?\s*=/i), mem: link(/^\s*%mem\s*=/i), chk: link(/^\s*%chk\s*=/i),
    method, basis, job: jobFromTokens(c.job.map(i => toks[i]), gjfConstraints(text)), jobTokens: c.job.map(i => toks[i]).join(' '),
    dispersion: disp || 'none', solvent, solventModel, extraRoute: c.other.map(i => toks[i]).join(' '),
    title: lay.title.map(i => L[i].trim()).join(' '), charge: g.chargeMultLine[0] ?? 0, multiplicity: g.chargeMultLine[1] ?? 1,
    prefix: c.prefix, natoms: g.structure.atoms.length,
  };
}
// 按变化修改 gjf；ch 中出现的键才会改。返回新文本
export function patchGjf(text, ch = {}) {
  const lay = gjfLayout(text);
  const L = [...lay.lines];
  const cur = gjfParams(text);
  const changed = (k) => k in ch && ch[k] !== undefined && String(ch[k]) !== String(cur[k] ?? '');
  // Link0
  const setLink = (re, key, val) => {
    const i = lay.link0.find(k => re.test(L[k]));
    if (val === '' || val == null) { if (i != null) L[i] = null; return; }
    const line = `%${key}=${val}`;
    if (i != null) L[i] = line;
    else { const at = lay.link0.length ? lay.link0[0] : (lay.route[0] ?? 0); L.splice(at, 0, line); shift(at); }
  };
  const shift = (at) => { for (const k of ['link0', 'route', 'title', 'atoms']) lay[k] = lay[k].map(x => (x >= at ? x + 1 : x)); if (lay.cm >= at) lay.cm++; };
  if (changed('nproc')) setLink(/^\s*%nproc(shared)?\s*=/i, 'nprocshared', ch.nproc);
  if (changed('mem')) setLink(/^\s*%mem\s*=/i, 'mem', ch.mem);
  if (changed('chk')) setLink(/^\s*%chk\s*=/i, 'chk', ch.chk);
  // 路由行
  if (['method', 'basis', 'job', 'dispersion', 'solvent', 'solventModel', 'extraRoute'].some(changed)) {
    const toks = tokenizeRoute(lay.route.map(i => L[i].trim()).join(' '));
    const c = classify(toks);
    const v = { ...cur, ...Object.fromEntries(Object.entries(ch).filter(([, x]) => x !== undefined)) };
    // 从不需要基组的方法（PM6、CBS-QB3）换回普通方法时补上基组，否则 Gaussian 会默默用 STO-3G
    if (changed('method') && !v.basis && v.method && !methodInfo(v.method).noBasis) v.basis = 'def2SVP';
    let out = [];
    const mb = methodBasisToken(v.method, v.basis);
    const jobToks = changed('job') ? tokenizeRoute((JOB_TYPES[v.job] || { route: v.job }).route) : c.job.map(i => toks[i]);
    // 换方法或换色散时按“这个方法有没有参数”处理；没动这两项就保留原样
    const disp = changed('dispersion') || changed('method') ? dispersionFor(v.method, v.dispersion) : null;
    const dispTok = disp == null ? (c.disp >= 0 ? toks[c.disp] : null) : disp === 'none' ? null : `EmpiricalDispersion=${disp}`;
    const scrfTok = v.solvent ? (changed('solvent') || changed('solventModel') || c.scrf < 0 ? `SCRF=(${v.solventModel || 'SMD'},Solvent=${v.solvent})` : toks[c.scrf]) : null;
    const other = changed('extraRoute') ? tokenizeRoute(v.extraRoute || '') : c.other.map(i => toks[i]);
    out = [c.prefix || '#p', mb || null, ...jobToks, dispTok, scrfTok, ...other].filter(Boolean);
    // 有冻结 / 扫描约束段时，换任务后仍保留 ModRedundant
    let routeLine = out.join(' ');
    if (changed('job') && gjfConstraints(text).length && v.job !== 'scan' && /\bopt\b|\bopt=/i.test(routeLine)) routeLine = routeWithModRed(routeLine).route;
    try { routeLine = normalizeRoute(routeLine).route; } catch { /* 保持原样 */ }   // 参数面板改任务类型后也不会出现重复关键词
    if (lay.route.length) { L[lay.route[0]] = routeLine; for (const i of lay.route.slice(1)) L[i] = null; }
  }
  // 标题
  if (changed('title') && lay.title.length) { L[lay.title[0]] = toAscii(ch.title) || 'PEScape job'; for (const i of lay.title.slice(1)) L[i] = null; }
  // 电荷 / 多重度
  if ((changed('charge') || changed('multiplicity')) && lay.cm >= 0) {
    const q = ch.charge ?? cur.charge, m = ch.multiplicity ?? cur.multiplicity;
    L[lay.cm] = `${q} ${m}`;
  }
  return L.filter(l => l !== null).join('\n');
}
// 只替换坐标段（与电荷多重度），其他内容保持不变
export function replaceGjfGeometry(text, s, { charge = null, multiplicity = null } = {}) {
  const lay = gjfLayout(text);
  const L = [...lay.lines];
  if (lay.cm < 0) throw new Error('没有找到电荷与多重度行');
  // 有冻结原子时每行都写冻结码（-1 冻结 / 0 优化），Gaussian 优化时据此固定原子
  const anyFix = s.atoms.some(a => a.fix?.some(Boolean));
  const coord = s.atoms.map(a => ` ${a.el.padEnd(3)}${anyFix ? (a.fix?.some(Boolean) ? ' -1' : '  0') : ''}${a.x.toFixed(8).padStart(16)}${a.y.toFixed(8).padStart(16)}${a.z.toFixed(8).padStart(16)}`);
  const tv = s.lattice ? s.lattice.map(v => ` Tv ${v.map(x => x.toFixed(8).padStart(16)).join('')}`) : [];
  const first = lay.cm + 1;
  const last = Math.max(lay.cm, ...lay.atoms, ...lay.tv);
  L.splice(first, last - lay.cm, ...coord, ...tv);
  if (charge != null || multiplicity != null) {
    const cm = L[lay.cm].trim().split(/[\s,]+/);
    L[lay.cm] = `${charge ?? cm[0]} ${multiplicity ?? cm[1]}`;
  }
  return L.join('\n');
}

// ---------- 结构文件：按原格式写回 ----------
export function rewriteStructureFile(name, text, s, { charge = null, multiplicity = null } = {}) {
  const fmt = detectFormat(name, text);
  if (fmt === 'gjf') {
    const g = parseGJF(text);
    const q = charge ?? s.charge ?? g.chargeMultLine[0] ?? 0;
    const ne = electronCount(s, q);
    const ok = (m) => m != null && Number.isFinite(+m) && ((ne % 2 === 0) === (+m % 2 === 1));
    // 多重度：显式给定 > 结构自带（奇偶正确时）> 原文件（奇偶正确时）> 按电子数自动
    const m = multiplicity ?? (ok(s.multiplicity) ? s.multiplicity : ok(g.chargeMultLine[1]) ? g.chargeMultLine[1] : defaultMultiplicity(s, q));
    return replaceGjfGeometry(text, s, { charge: q, multiplicity: m });
  }
  if (fmt === 'xyz') {
    const comment = (String(text).split('\n')[1] || s.title || '').trim();
    return writeXYZ(s, comment);
  }
  if (fmt === 'poscar') {
    if (!s.lattice) throw new Error('POSCAR 需要晶胞');
    let sel = null; try { sel = parsePOSCAR(text).selective || null; } catch { /* */ }
    return writePOSCAR(s, { title: toAscii((String(text).split('\n')[0] || '').trim(), s.title || 'structure'), selective: sel || null }).text;
  }
  throw new Error(`${name} 的格式不支持直接写回（可另存为 .xyz 或 POSCAR）`);
}
export const canRewrite = (name, text = '') => ['gjf', 'xyz', 'poscar'].includes(detectFormat(name, text));
export const structureOf = (name, text) => parseStructure(name, text);

// ---------- INCAR ----------
export function incarGet(text) {
  const tags = {};
  for (const raw of String(text).replace(/\r/g, '').split('\n')) {
    const body = raw.replace(/[#!].*$/, '');
    for (const part of body.split(';')) { const m = part.match(/^\s*([A-Za-z_0-9]+)\s*=\s*(.*?)\s*$/); if (m) tags[m[1].toUpperCase()] = m[2]; }
  }
  return tags;
}
// tags: { KEY: 值 | null(删除) }；已有的行原地修改（保留行内注释），没有的追加到末尾
export function incarSet(text, tags) {
  const L = String(text).replace(/\r/g, '').split('\n');
  const done = new Set();
  for (let i = 0; i < L.length; i++) {
    const raw = L[i];
    const cm = raw.match(/\s*([#!].*)$/);
    const body = cm ? raw.slice(0, raw.length - cm[0].length) : raw;
    const parts = body.split(';');
    let touched = false;
    const kept = [];
    for (const part of parts) {
      const m = part.match(/^(\s*)([A-Za-z_0-9]+)(\s*=\s*)(.*?)\s*$/);
      if (m && m[2].toUpperCase() in tags) {
        const k = m[2].toUpperCase(); const v = tags[k]; touched = true; done.add(k);
        if (v === null || v === '' || v === undefined) continue;
        kept.push(`${m[1]}${m[2].toUpperCase().padEnd(Math.max(m[2].length, 0))}${m[3]}${v}`);
      } else kept.push(part);
    }
    if (!touched) continue;
    const joined = kept.filter(p => p.trim()).join(';');
    L[i] = joined ? joined + (cm ? '    ' + cm[1].trim() : '') : null;
  }
  const add = Object.entries(tags).filter(([k, v]) => !done.has(k) && v !== null && v !== '' && v !== undefined);
  let out = L.filter(l => l !== null);
  while (out.length && !out[out.length - 1].trim()) out.pop();
  if (add.length) out.push(...add.map(([k, v]) => `${k.padEnd(9)} = ${v}`));
  return out.join('\n') + '\n';
}

// ---------- KPOINTS ----------
export function kpointsRead(text) {
  const L = String(text).replace(/\r/g, '').split('\n');
  const n = parseInt((L[1] || '').trim(), 10);
  const mode = (L[2] || '').trim();
  if (n === 0 && /^[gmGM]/.test(mode)) {
    const mesh = (L[3] || '').trim().split(/\s+/).slice(0, 3).map(Number);
    return { kind: 'mesh', gamma: /^[gG]/.test(mode), mesh: mesh.every(Number.isFinite) && mesh.length === 3 ? mesh : [1, 1, 1], comment: (L[0] || '').trim() };
  }
  if (/^l/i.test(mode)) return { kind: 'line', npts: n };
  if (n === 0 && /^a/i.test(mode)) return { kind: 'auto', length: +(L[3] || '').trim() };
  return { kind: 'explicit', n };
}
export function kpointsMesh(text, mesh, gamma = true) {
  const r = kpointsRead(text);
  const comment = r.kind === 'mesh' ? toAscii(r.comment) || 'Automatic mesh' : 'Automatic mesh';
  return `${comment}\n0\n${gamma ? 'Gamma' : 'Monkhorst-Pack'}\n  ${mesh.map(v => Math.max(1, Math.round(+v || 1))).join('  ')}\n  0  0  0\n`;
}

// ---------- Gaussian：ModRedundant 冻结 / 扫描行 ----------
const MODRED = /^\s*(?:[BADXL]\s+)?\d+(?:\s+\d+){0,3}\s+(?:[FASBKR]\b|\+?=)/i;
function geomEnd(lay) { return Math.max(lay.cm, ...lay.atoms, ...lay.tv); }
// 读出坐标后紧跟的 ModRedundant 段
export function gjfConstraints(text) {
  const lay = gjfLayout(text); const L = lay.lines; const out = [];
  let i = geomEnd(lay) + 1; while (i < L.length && !L[i].trim()) i++;
  for (; i < L.length && L[i].trim(); i++) { if (MODRED.test(L[i])) out.push(L[i].trim()); else return []; }
  return out;
}
function routeWithModRed(route) {
  const toks = tokenizeRoute(route);
  const k = toks.findIndex(t => /^opt\b/i.test(t));
  if (k < 0) { const mb = toks.findIndex((t, i) => i > 0 && /\//.test(t)); toks.splice(mb >= 0 ? mb + 1 : toks.length, 0, 'Opt=ModRedundant'); return { route: toks.join(' '), added: true }; }
  const t = toks[k];
  if (/modredundant|addredundant/i.test(t)) return { route: toks.join(' '), added: false };
  if (/^opt$/i.test(t)) toks[k] = 'Opt=ModRedundant';
  else if (/^opt\s*=\s*\(/i.test(t)) toks[k] = t.replace(/\)\s*$/, ',ModRedundant)');
  else toks[k] = t.replace(/^opt\s*=\s*/i, 'Opt=(') + ',ModRedundant)';
  return { route: toks.join(' '), added: false };
}
// 追加一行约束（如 "B 1 2 F"），自动给路由行加 ModRedundant
export function addGjfConstraint(text, line) {
  const lay = gjfLayout(text); const L = [...lay.lines];
  const end = geomEnd(lay);
  let i = end + 1; while (i < L.length && !L[i].trim()) i++;
  const existing = gjfConstraints(text);
  if (existing.some(x => x.replace(/\s+/g, ' ') === line.trim().replace(/\s+/g, ' '))) return text;
  if (existing.length) { let j = i; while (j < L.length && L[j].trim()) j++; L.splice(j, 0, line); }
  else L.splice(end + 2 <= L.length ? end + 2 : L.length, 0, line, '');
  const r = routeWithModRed(lay.route.map(k => lay.lines[k].trim()).join(' '));
  if (lay.route.length) { L[lay.route[0]] = r.route; for (const k of lay.route.slice(1)) L[k] = null; }
  let out = L.filter(x => x !== null).join('\n');
  if (!/\n\s*\n\s*$/.test(out)) out = out.replace(/\s*$/, '\n\n');
  return out;
}
export function removeGjfConstraint(text, line) {
  const lay = gjfLayout(text); const L = [...lay.lines];
  let i = geomEnd(lay) + 1; while (i < L.length && !L[i].trim()) i++;
  const norm = (x) => x.trim().replace(/\s+/g, ' ');
  for (let j = i; j < L.length && L[j].trim(); j++) if (norm(L[j]) === norm(line)) { L.splice(j, 1); break; }
  // 约束段删空后去掉多余空行（路由行的 ModRedundant 保留，没有约束时 Gaussian 也接受）
  return L.join('\n').replace(/\n\n\n+$/, '\n\n');
}
