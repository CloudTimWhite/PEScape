// 结构读写与几何工具：xyz / gjf / POSCAR(CONTCAR) / CIF / Gaussian log 最终结构
import { normalizeSymbol, Z, rcov, mass, isMetal, SYMBOLS as SYM_LIST } from './elements.js';
// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');

// ---------- 线性代数 ----------
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.sqrt(dot(a, a));
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export function det3(m) { return dot(m[0], cross(m[1], m[2])); }
export function inv3(m) {
  const d = det3(m);
  if (Math.abs(d) < 1e-12) throw new Error('晶格矩阵奇异，无法求逆');
  const c0 = cross(m[1], m[2]), c1 = cross(m[2], m[0]), c2 = cross(m[0], m[1]);
  // 返回 inv 使得 frac = cart · inv（行向量约定：cart = frac · M）
  return [[c0[0] / d, c1[0] / d, c2[0] / d], [c0[1] / d, c1[1] / d, c2[1] / d], [c0[2] / d, c1[2] / d, c2[2] / d]];
}
const mulVecMat = (v, m) => [v[0] * m[0][0] + v[1] * m[1][0] + v[2] * m[2][0],
  v[0] * m[0][1] + v[1] * m[1][1] + v[2] * m[2][1], v[0] * m[0][2] + v[1] * m[1][2] + v[2] * m[2][2]];
export const fracToCart = (f, lat) => mulVecMat(f, lat);
export const cartToFrac = (c, lat) => mulVecMat(c, inv3(lat));

export function latticeFromParams(a, b, c, alpha, beta, gamma) {
  const r = Math.PI / 180;
  const ca = Math.cos(alpha * r), cb = Math.cos(beta * r), cg = Math.cos(gamma * r), sg = Math.sin(gamma * r);
  const v1 = [a, 0, 0];
  const v2 = [b * cg, b * sg, 0];
  const cx = c * cb, cy = c * (ca - cb * cg) / sg;
  const cz = Math.sqrt(Math.max(c * c - cx * cx - cy * cy, 0));
  return [v1, v2, [cx, cy, cz]];
}
export function latticeParams(lat) {
  const [A, B, C] = lat;
  const a = norm(A), b = norm(B), c = norm(C);
  const ang = (u, v) => Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (norm(u) * norm(v))))) * 180 / Math.PI;
  return { a, b, c, alpha: ang(B, C), beta: ang(A, C), gamma: ang(A, B), volume: Math.abs(det3(lat)) };
}
export function reciprocal(lat) {
  const v = det3(lat), f = 2 * Math.PI / v;
  return [scale(cross(lat[1], lat[2]), f), scale(cross(lat[2], lat[0]), f), scale(cross(lat[0], lat[1]), f)];
}

// ---------- 结构对象 ----------
// { title, atoms:[{el,x,y,z,fix?:[bool,bool,bool]}], lattice: [[..],[..],[..]] | null, charge?, multiplicity? }
export function makeStructure(atoms, lattice = null, title = '') {
  return { title, atoms: atoms.map(a => ({ ...a, el: normalizeSymbol(a.el) })), lattice };
}
export function cloneStructure(s) { return JSON.parse(JSON.stringify(s)); }

export function formula(s, hill = true) {
  const cnt = {};
  for (const a of s.atoms) cnt[a.el] = (cnt[a.el] || 0) + 1;
  let keys = Object.keys(cnt);
  if (hill && cnt.C) keys = ['C', ...(cnt.H ? ['H'] : []), ...keys.filter(k => k !== 'C' && k !== 'H').sort()];
  else keys.sort((x, y) => Z(x) - Z(y));
  return keys.map(k => k + (cnt[k] > 1 ? cnt[k] : '')).join('');
}
export function elementCounts(s) {
  const order = [], cnt = {};
  for (const a of s.atoms) { if (!(a.el in cnt)) { order.push(a.el); cnt[a.el] = 0; } cnt[a.el]++; }
  return { order, cnt };
}
export function electronCount(s, charge = 0) { return s.atoms.reduce((n, a) => n + Z(a.el), 0) - charge; }
export function molecularMass(s) { return s.atoms.reduce((m, a) => m + mass(a.el), 0); }
export function centroid(s) {
  const n = s.atoms.length || 1;
  return s.atoms.reduce((c, a) => [c[0] + a.x / n, c[1] + a.y / n, c[2] + a.z / n], [0, 0, 0]);
}

// 最小像距离（周期性时做分数坐标取整）
export function distance(s, i, j) {
  const a = s.atoms[i], b = s.atoms[j];
  let d = [b.x - a.x, b.y - a.y, b.z - a.z];
  if (s.lattice) {
    const f = cartToFrac(d, s.lattice).map(v => v - Math.round(v));
    d = fracToCart(f, s.lattice);
  }
  return norm(d);
}
export function bonds(s, tol = 1.15) {
  const out = [];
  const n = s.atoms.length;
  if (n > 3000) return out;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const d = distance(s, i, j);
    if (d > 0.1 && d < tol * (rcov(s.atoms[i].el) + rcov(s.atoms[j].el))) out.push([i, j, d]);
  }
  return out;
}
export function closeContacts(s, factor = 0.6) {
  const out = [];
  const n = s.atoms.length;
  if (n > 3000) return out;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const d = distance(s, i, j);
    const lim = Math.max(0.5, factor * (rcov(s.atoms[i].el) + rcov(s.atoms[j].el)));
    if (d < lim) out.push({ i, j, d });
  }
  return out;
}

// ---------- 格式识别 ----------
export function detectFormat(name = '', text = '') {
  text = toLF(text);
  const n = name.toLowerCase();
  const base = n.split(/[\\/]/).pop();
  if (/\.(xyz)$/.test(n)) return 'xyz';
  if (/\.(gjf|com)$/.test(n)) return 'gjf';
  if (/\.cif$/.test(n)) return 'cif';
  if (/^(poscar|contcar)/.test(base) || /\.vasp$/.test(n) || /^poscar|^contcar/.test(base)) return 'poscar';
  if (/\.(log|out)$/.test(n) && /Gaussian|Entering Link 1/.test(text.slice(0, 5000))) return 'gaussian-log';
  if (/\.(mol|sdf)$/.test(n)) return 'mol';
  if (/\.pdb$/.test(n)) return 'pdb';
  // 内容嗅探
  const lines = text.split(/\r?\n/);
  if (/^\s*\d+\s*$/.test(lines[0] || '') && lines.length > 2) return 'xyz';
  if (/^\s*%|^\s*#/.test(lines[0] || '')) return 'gjf';
  return '';
}

// ---------- XYZ ----------
export function parseXYZ(text, { allFrames = false } = {}) {
  text = toLF(text);
  const lines = text.split(/\r?\n/);
  const frames = [];
  let i = 0;
  while (i < lines.length) {
    const n = parseInt((lines[i] || '').trim(), 10);
    if (!Number.isFinite(n) || n <= 0) { i++; continue; }
    const title = lines[i + 1] || '';
    const atoms = [];
    for (let k = 0; k < n; k++) {
      const p = (lines[i + 2 + k] || '').trim().split(/\s+/);
      if (p.length < 4) break;
      atoms.push({ el: normalizeSymbol(p[0]), x: +p[1], y: +p[2], z: +p[3] });
    }
    if (atoms.length === n) {
      const s = makeStructure(atoms, null, title.trim());
      // 扩展 XYZ 的 Lattice="..."
      const m = title.match(/Lattice="([^"]+)"/i);
      if (m) {
        const v = m[1].trim().split(/\s+/).map(Number);
        if (v.length === 9) s.lattice = [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9)];
      }
      // 注释行里的电荷与多重度（PEScape 写出的多组分体系、ORCA/xtb 习惯）：charge=4 multiplicity=1 / chrg=-1 uhf=1
      const q = title.match(/\b(?:charge|chrg)\s*=\s*(-?\d+)/i), mu = title.match(/\b(?:multiplicity|mult|spin)\s*=\s*(\d+)/i), uhf = title.match(/\buhf\s*=\s*(\d+)/i);
      if (q) s.charge = +q[1];
      if (mu && +mu[1] > 0) s.multiplicity = +mu[1]; else if (uhf) s.multiplicity = +uhf[1] + 1;
      frames.push(s);
    }
    i += 2 + n;
    if (!allFrames && frames.length) break;
  }
  if (!frames.length) throw new Error('无法解析 XYZ：未找到原子数行');
  return allFrames ? frames : frames[0];
}
export function writeXYZ(s, comment) {
  let c = (comment ?? s.title ?? '').replace(/\n/g, ' ');
  // 非中性或开壳层体系：把电荷与多重度写进注释行，重新打开时自动带入
  if (!s.lattice && ((s.charge && s.charge !== 0) || (s.multiplicity && s.multiplicity > 1)) && !/charge\s*=/i.test(c)) c = `${c} charge=${s.charge || 0} multiplicity=${s.multiplicity || 1}`.trim();
  const lines = [String(s.atoms.length), c];
  for (const a of s.atoms) lines.push(`${a.el.padEnd(3)} ${f(a.x)} ${f(a.y)} ${f(a.z)}`);
  return lines.join('\n') + '\n';
}
const f = (v, w = 14, p = 8) => Number(v).toFixed(p).padStart(w);

// ---------- Gaussian 输入（gjf/com） ----------
// Gaussian 虚原子：Bq、X（dummy），或 “元素-Bq” 写法的鬼原子
export const isGhostToken = (t) => { const b = String(t || '').replace(/\(.*\)/, ''); return /^(bq|x)\d*$/i.test(b) || /-bq$/i.test(b); };
export function parseGJF(text) {
  text = toLF(text);
  // Gaussian 允许以 ! 开头的注释行（本软件的 [AI 生成] 标识就写在这里）
  const lines = text.replace(/\r/g, '').split('\n').filter(l => !/^\s*!/.test(l));
  let i = 0;
  const link0 = [];
  while (i < lines.length && /^\s*%/.test(lines[i])) link0.push(lines[i++].trim());
  while (i < lines.length && lines[i].trim() === '') i++;
  const route = [];
  while (i < lines.length && lines[i].trim() !== '') route.push(lines[i++].trim());
  i++;
  const titleLines = [];
  while (i < lines.length && lines[i].trim() !== '') titleLines.push(lines[i++].trim());
  i++;
  const cm = (lines[i++] || '').trim().split(/[\s,]+/).map(Number);
  const atoms = [];
  let zmatrix = false, ghosts = 0;
  const fixed = [];
  while (i < lines.length && lines[i].trim() !== '') {
    const raw = lines[i++].trim();
    const p = raw.split(/[\s,]+/);
    // 虚原子 / 鬼原子（Bq、X、C-Bq）：没有电子，不算进结构（NICS、Counterpoise 常用）
    if (isGhostToken(p[0])) { ghosts++; continue; }
    // 支持 "C 0 x y z"（冻结标记）、"C(Fragment=1) x y z"、"C-C_3 x y z"
    let el = p[0].replace(/\(.*\)/, '').split(/[-_]/)[0];
    let nums = p.slice(1).map(Number);
    let fz = false;
    if (nums.length >= 4 && (nums[0] === 0 || nums[0] === -1) && Number.isInteger(nums[0])) { fz = nums[0] === -1; nums = nums.slice(1); }
    if (nums.length < 3 || nums.slice(0, 3).some(v => !Number.isFinite(v))) { zmatrix = true; continue; }
    // 冻结标记 -1：优化时该原子不动（与 POSCAR 的 F F F 一样用 fix 表示）
    atoms.push({ el: normalizeSymbol(el), x: nums[0], y: nums[1], z: nums[2], ...(fz ? { fix: [true, true, true] } : {}) });
    fixed.push(fz);
  }
  // 周期性 Tv 行
  const tv = [];
  const realAtoms = [];
  atoms.forEach((a) => { if (a.el === '' || /^Tv$/i.test(a.el)) tv.push([a.x, a.y, a.z]); else realAtoms.push(a); });
  i++;
  const rest = lines.slice(i).join('\n');
  const s = makeStructure(realAtoms, tv.length === 3 ? tv : null, titleLines.join(' '));
  s.charge = Number.isFinite(cm[0]) ? cm[0] : 0;
  s.multiplicity = Number.isFinite(cm[1]) ? cm[1] : 1;
  return { structure: s, link0, route: route.join(' '), title: titleLines.join(' '), extra: rest.trim(), zmatrix, chargeMultLine: cm, ghosts };
}

// ---------- POSCAR / CONTCAR ----------
export function parsePOSCAR(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const title = (lines[0] || '').trim();
  let sc = (lines[1] || '1').trim().split(/\s+/).map(Number);
  let lat = [2, 3, 4].map(k => (lines[k] || '').trim().split(/\s+/).slice(0, 3).map(Number));
  if (lat.some(v => v.length < 3 || v.some(x => !Number.isFinite(x)))) throw new Error('POSCAR 晶格矢量行格式错误');
  if (sc.length === 3) lat = lat.map(v => [v[0] * sc[0], v[1] * sc[1], v[2] * sc[2]]);
  else if (sc[0] < 0) { const f3 = Math.cbrt(-sc[0] / Math.abs(det3(lat))); lat = lat.map(v => scale(v, f3)); }
  else lat = lat.map(v => scale(v, sc[0]));
  let k = 5;
  let species;
  let counts = (lines[5] || '').trim().split(/\s+/);
  if (counts.every(t => /^\d+$/.test(t))) {
    // VASP4：从标题行猜元素
    species = title.split(/\s+/).map(normalizeSymbol).filter(Boolean).slice(0, counts.length);
    counts = counts.map(Number);
    k = 6;
  } else {
    species = counts.map(t => normalizeSymbol(t.split('/')[0]));
    counts = (lines[6] || '').trim().split(/\s+/).map(Number);
    k = 7;
  }
  if (!counts.length || counts.some(c => !Number.isFinite(c))) throw new Error('POSCAR 元素数量行格式错误');
  let selective = false;
  if (/^\s*s/i.test(lines[k] || '')) { selective = true; k++; }
  const mode = (lines[k] || '').trim();
  const direct = /^[dD]/.test(mode);
  k++;
  const atoms = [];
  let si = 0;
  const total = counts.reduce((x, y) => x + y, 0);
  const elList = [];
  counts.forEach((c, idx) => { for (let t = 0; t < c; t++) elList.push(species[idx] || 'X'); });
  for (let n = 0; n < total; n++) {
    const p = (lines[k + n] || '').trim().split(/\s+/);
    if (p.length < 3) throw new Error(`POSCAR 第 ${k + n + 1} 行坐标不足`);
    let v = p.slice(0, 3).map(Number);
    let cart = direct ? fracToCart(v, lat) : (sc.length === 1 && sc[0] > 0 ? scale(v, sc[0]) : v);
    const a = { el: elList[n], x: cart[0], y: cart[1], z: cart[2] };
    if (selective) a.fix = p.slice(3, 6).map(t => /^f/i.test(t));
    atoms.push(a);
    si++;
  }
  const s = makeStructure(atoms, lat, title);
  s.selective = selective;
  const q = title.match(/\bcharge\s*=\s*([+-]?\d+)/i); if (q && +q[1]) s.charge = +q[1];      // 标题行里的总电荷（writePOSCAR 写入）
  s.counts = counts;                                // 每段的原子数
  s.species = species.slice(0, counts.length);      // 文件里的元素分段（可能重复，如 Fe O Fe）：POTCAR、LDAU* 都按它逐段对应
  return s;
}
// POSCAR 的元素分段；元素行缺失或认不出时抛出说明
export function poscarSpecies(text) {
  const { species } = parsePOSCAR(text);
  const n = (String(text).replace(/\r/g, '').split('\n')[5] || '').trim().split(/\s+/).length;
  if (species.length < n || species.some(e => !Z(e))) throw new Error('POSCAR 第 6 行没有元素符号（VASP 4 格式），无法确定用哪些 POTCAR：请补上元素行，例如 “Fe O”');
  return species;
}
export function writePOSCAR(s, { title, direct = true, selective = null, sort = true } = {}) {
  if (!s.lattice) throw new Error('POSCAR 需要晶格（当前结构无晶胞）');
  let atoms = s.atoms.map((a, idx) => ({ ...a, idx }));
  const order = [];
  for (const a of atoms) if (!order.includes(a.el)) order.push(a.el);
  if (sort) atoms.sort((p, q) => order.indexOf(p.el) - order.indexOf(q.el) || p.idx - q.idx);
  const counts = order.map(e => atoms.filter(a => a.el === e).length);
  const useSel = selective ?? atoms.some(a => a.fix && a.fix.some(Boolean));
  const L = [];
  // POSCAR 没有写电荷的地方：带电体系记在标题行，重新打开、复制成新计算时不会丢
  const head = (title ?? s.title ?? '').replace(/\n/g, ' ').replace(/\s*\bcharge\s*=\s*[+-]?\d+/ig, '').trim() || order.join(' ');
  L.push(s.charge ? `${head} charge=${s.charge}` : head);
  L.push('   1.0');
  for (const v of s.lattice) L.push(v.map(x => x.toFixed(10).padStart(20)).join(''));
  L.push(order.map(e => e.padStart(5)).join(''));
  L.push(counts.map(c => String(c).padStart(5)).join(''));
  if (useSel) L.push('Selective dynamics');
  L.push(direct ? 'Direct' : 'Cartesian');
  for (const a of atoms) {
    const v = direct ? cartToFrac([a.x, a.y, a.z], s.lattice) : [a.x, a.y, a.z];
    let line = v.map(x => x.toFixed(10).padStart(16)).join('');
    if (useSel) line += '  ' + (a.fix || [false, false, false]).map(b => (b ? 'F' : 'T')).join(' ');
    L.push(line);
  }
  return { text: L.join('\n') + '\n', order, counts, atoms };
}

// ---------- CIF（含对称操作展开） ----------
function cifNum(t) { return parseFloat(String(t).replace(/\(.*\)/, '')); }
function tokenizeCifLine(line) {
  const out = []; const re = /'([^']*)'|"([^"]*)"|(\S+)/g; let m;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
function parseSymop(op) {
  const parts = op.toLowerCase().replace(/\s/g, '').split(',');
  if (parts.length !== 3) return null;
  return parts.map(expr => {
    const terms = expr.replace(/-/g, '+-').split('+').filter(Boolean);
    let cx = 0, cy = 0, cz = 0, c0 = 0;
    for (let t of terms) {
      let sign = 1;
      if (t.startsWith('-')) { sign = -1; t = t.slice(1); }
      if (t.includes('x') || t.includes('y') || t.includes('z')) {
        const coef = t.replace(/[xyz*]/g, '');
        const c = coef === '' ? 1 : (coef.includes('/') ? coef.split('/').reduce((a, b) => +a / +b) : +coef);
        if (t.includes('x')) cx += sign * c; if (t.includes('y')) cy += sign * c; if (t.includes('z')) cz += sign * c;
      } else c0 += sign * (t.includes('/') ? t.split('/').reduce((a, b) => +a / +b) : +t);
    }
    return [cx, cy, cz, c0];
  });
}
export function parseCIF(text) {
  text = toLF(text);
  const lines = text.replace(/\r/g, '').split('\n');
  const kv = {};
  const loops = [];
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i].trim();
    if (!L || L.startsWith('#')) continue;
    if (/^loop_/i.test(L)) {
      const heads = [];
      i++;
      while (i < lines.length && /^_/.test(lines[i].trim())) heads.push(lines[i++].trim().split(/\s+/)[0].toLowerCase());
      const rows = [];
      let buf = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        if (!t || /^(loop_|_|data_)/i.test(t)) break;
        if (t.startsWith('#')) { i++; continue; }
        buf.push(...tokenizeCifLine(t));
        while (buf.length >= heads.length) rows.push(buf.splice(0, heads.length));
        i++;
      }
      i--;
      loops.push({ heads, rows });
    } else if (/^_/.test(L)) {
      const tok = tokenizeCifLine(L);
      kv[tok[0].toLowerCase()] = tok.slice(1).join(' ') || (lines[i + 1] || '').trim();
    }
  }
  const a = cifNum(kv._cell_length_a), b = cifNum(kv._cell_length_b), c = cifNum(kv._cell_length_c);
  const al = cifNum(kv._cell_angle_alpha ?? 90), be = cifNum(kv._cell_angle_beta ?? 90), ga = cifNum(kv._cell_angle_gamma ?? 90);
  if (![a, b, c].every(Number.isFinite)) throw new Error('CIF 缺少晶胞参数');
  const lat = latticeFromParams(a, b, c, al, be, ga);
  const atomLoop = loops.find(l => l.heads.includes('_atom_site_fract_x'));
  if (!atomLoop) throw new Error('CIF 缺少 _atom_site_fract_x 坐标');
  const H = (k) => atomLoop.heads.indexOf(k);
  const iSym = H('_atom_site_type_symbol'), iLab = H('_atom_site_label');
  const ix = H('_atom_site_fract_x'), iy = H('_atom_site_fract_y'), iz = H('_atom_site_fract_z'), iocc = H('_atom_site_occupancy');
  const symLoop = loops.find(l => l.heads.some(h => /_symmetry_equiv_pos_as_xyz|_space_group_symop_operation_xyz/.test(h)));
  let ops = [[[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]];
  const one = Object.keys(kv).find(k => /_symmetry_equiv_pos_as_xyz|_space_group_symop_operation_xyz/.test(k));
  const listed = symLoop ? symLoop.rows.map(r => parseSymop(r[symLoop.heads.findIndex(h => /_xyz$/.test(h))])).filter(Boolean) : one ? [parseSymop(kv[one])].filter(Boolean) : [];
  if (listed.length) ops = listed;
  else {
    // 只写了空间群、没有列出对称操作：按现有坐标只能得到不对称单元，原子会缺，不能继续
    const sg = String(kv['_symmetry_space_group_name_h-m'] || kv['_space_group_name_h-m_alt'] || '').trim(), num = +cifNum(kv._symmetry_int_tables_number ?? kv._space_group_it_number);
    if ((sg && !/^[?.]$/.test(sg) && !/^P\s*1$/i.test(sg)) || num > 1) throw new Error(`这个 CIF 只写了空间群 ${sg || num}，没有列出对称操作，直接读取会缺原子。请用 VESTA 打开后导出为 P1 的 CIF 或 POSCAR，再导入`);
  }
  const frac = [], warnings = [];
  let partial = false, mixed = 0;
  // 混合占据的位点：按占据率从高到低放，同一位置已有其他元素时不再放
  const rows = iocc >= 0 ? [...atomLoop.rows].sort((x, y) => (cifNum(y[iocc]) || 1) - (cifNum(x[iocc]) || 1)) : atomLoop.rows;
  for (const r of rows) {
    const el = normalizeSymbol(iSym >= 0 ? r[iSym] : r[iLab]);
    const p = [cifNum(r[ix]), cifNum(r[iy]), cifNum(r[iz])];
    const low = iocc >= 0 && cifNum(r[iocc]) < 0.999;
    if (low) partial = true;
    for (const op of ops) {
      let q = op.map(row => row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3]);
      q = q.map(v => ((v % 1) + 1) % 1);
      const same = frac.find(o => norm(fracToCart(o.f.map((v, k) => { const t = v - q[k]; return t - Math.round(t); }), lat)) < (low ? 0.3 : 0.05));
      if (same && same.el !== el && low) mixed++;
      if (!same || (same.el !== el && !low)) frac.push({ el, f: q });
    }
  }
  const atoms = frac.map(({ el, f: q }) => { const c3 = fracToCart(q, lat); return { el, x: c3[0], y: c3[1], z: c3[2] }; });
  const s = makeStructure(atoms, lat, kv._chemical_formula_sum || kv._chemical_name_systematic || 'from CIF');
  if (mixed) s.disorder = `CIF 里有 ${mixed} 个位点由两种元素混合占据（无序结构），现在只保留了占据较多的那种元素，组成与原来不同`;
  if (mixed) warnings.push(s.disorder);
  else if (partial) warnings.push('CIF 含部分占据位点，已全部按满占据处理，请检查');
  // 与 CIF 写的化学式核对（氢的位置常常没有测出，不比较）
  const want = {}, got = {};
  for (const m of String(kv._chemical_formula_sum || '').matchAll(/([A-Z][a-z]?)\s*(\d*\.?\d*)/g)) if (m[1] !== 'H' && Z(m[1])) want[m[1]] = +(m[2] || 1);
  for (const a of s.atoms) if (a.el !== 'H') got[a.el] = (got[a.el] || 0) + 1;
  const ratio = Object.keys(want).map(e => (got[e] || 0) / want[e]);
  if (ratio.length && !partial && Math.max(...ratio) - Math.min(...ratio) > 0.02 * Math.max(...ratio)) warnings.push(`读到的原子（${formula(s, false)}）与 CIF 写的化学式 ${kv._chemical_formula_sum} 比例不一致，可能缺原子，请核对`);
  s.warnings = warnings;
  return s;
}

// ---------- Gaussian 格式化检查点 .fchk：原子序数 + 当前笛卡尔坐标（Bohr） ----------
const BOHR = 0.529177210903;
export function parseFCHK(text) {
  text = toLF(text);
  const arr = (name) => {
    const m = text.match(new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+([IR])\\s+N=\\s*(\\d+)\\s*$', 'm'));
    if (!m) return null;
    const n = +m[2]; const out = [];
    const rest = text.slice(m.index + m[0].length).split('\n');
    for (const line of rest) { if (out.length >= n) break; if (/^[A-Za-z]/.test(line)) break; for (const t of line.trim().split(/\s+/)) if (t) out.push(+t.replace(/D/i, 'E')); }
    return out.slice(0, n);
  };
  const Zs = arr('Atomic numbers'), xyz = arr('Current cartesian coordinates');
  if (!Zs || !xyz || xyz.length < Zs.length * 3) throw new Error('fchk 中没有找到原子序数或坐标');
  const atoms = Zs.map((z, i) => ({ el: SYMBOLS_BY_Z(z), x: xyz[3 * i] * BOHR, y: xyz[3 * i + 1] * BOHR, z: xyz[3 * i + 2] * BOHR }));
  const s = makeStructure(atoms, null, (text.split('\n')[0] || 'fchk').trim());
  const q = text.match(/^Charge\s+I\s+(-?\d+)/m), mu = text.match(/^Multiplicity\s+I\s+(\d+)/m);
  if (q) s.charge = +q[1]; if (mu) s.multiplicity = +mu[1];
  return s;
}
// ---------- Gaussian cube：原子（Bohr，或 N<0 时为 Å）与格点头信息 ----------
export function parseCubeAtoms(text) {
  text = toLF(text);
  const L = text.split(/\r?\n/);
  const h3 = (L[2] || '').trim().split(/\s+/).map(Number);
  let nat = h3[0]; const ang = [3, 4, 5].some(i => +(L[i] || '').trim().split(/\s+/)[0] < 0);
  nat = Math.abs(nat);
  const k = ang ? 1 : BOHR;
  const atoms = [];
  for (let i = 0; i < nat; i++) { const p = (L[6 + i] || '').trim().split(/\s+/).map(Number); if (p.length < 5) break; atoms.push({ el: SYMBOLS_BY_Z(p[0]), x: p[2] * k, y: p[3] * k, z: p[4] * k }); }
  if (!atoms.length) throw new Error('cube 文件格式不对');
  const grid = [3, 4, 5].map(i => Math.abs(+(L[i] || '').trim().split(/\s+/)[0]));
  return { structure: makeStructure(atoms, null, ((L[0] || '') + ' ' + (L[1] || '')).trim()), grid };
}
const SYMBOLS_BY_Z = (z) => normalizeSymbol(String(SYM_LIST[Math.round(z)] || 'X'));

// ---------- Gaussian log：最终（或全部）几何 ----------
export function parseGaussianLogGeometries(text) {
  text = toLF(text);
  const out = [];
  const re = /(Standard orientation|Input orientation):\s*\n[-\s]+\n.*\n.*\n[-\s]+\n([\s\S]*?)\n\s*-{10,}/g;
  let m;
  const std = /Standard orientation:/.test(text);
  while ((m = re.exec(text))) {
    if (std && m[1] !== 'Standard orientation') continue;
    const atoms = [];
    for (const line of m[2].split('\n')) {
      const p = line.trim().split(/\s+/).map(Number);
      if (p.length >= 6 && p[1] > 0) atoms.push({ el: normalizeSymbol(String(p[1])), x: p[3], y: p[4], z: p[5] });
    }
    if (atoms.length) out.push(makeStructure(atoms, null, `${m[1]} #${out.length + 1}`));
  }
  return out;
}

// ---------- MOL / SDF（V2000）与 PDB ----------
export function parseMOL(text) {
  text = toLF(text);
  const L = text.replace(/\r/g, '').split('\n');
  const title = (L[0] || '').trim();
  const cnt = L[3] || '';
  if (/V3000/.test(cnt)) {
    const atoms = [];
    let on = false;
    for (const l of L) {
      if (/BEGIN ATOM/.test(l)) { on = true; continue; }
      if (/END ATOM/.test(l)) break;
      if (on) { const p = l.replace(/^M\s+V30\s+/, '').trim().split(/\s+/); atoms.push({ el: normalizeSymbol(p[1]), x: +p[2], y: +p[3], z: +p[4] }); }
    }
    return makeStructure(atoms, null, title);
  }
  const na = parseInt(cnt.slice(0, 3), 10);
  if (!Number.isFinite(na) || na <= 0) throw new Error('MOL/SDF 文件格式不正确（计数行）');
  const atoms = [];
  let charge = 0;
  for (let i = 0; i < na; i++) {
    const l = L[4 + i] || '';
    const p = l.trim().split(/\s+/);
    atoms.push({ el: normalizeSymbol(p[3]), x: +p[0], y: +p[1], z: +p[2] });
  }
  for (const l of L) { const m = l.match(/^M\s+CHG\s+(\d+)(.*)$/); if (m) { const v = m[2].trim().split(/\s+/).map(Number); for (let k = 1; k < v.length; k += 2) charge += v[k]; } }
  const s = makeStructure(atoms, null, title);
  s.charge = charge;
  return s;
}
// 没有元素列时从原子名判断：标准残基里只有 C、N、O、S、P、H（CA 是 α 碳，不是钙）；其余按 PDB 约定，元素符号右对齐在前两列
const PDB_RESIDUE = /^(ALA|ARG|ASN|ASP|CYS|GLN|GLU|GLY|HIS|HID|HIE|HIP|ILE|LEU|LYS|MET|PHE|PRO|SER|THR|TRP|TYR|VAL|ACE|NME|HOH|WAT|D?[ACGTU]|D[ACGT][35]?)$/;
function pdbElement(name, residue) {
  const letters = name.replace(/[^A-Za-z]/g, '');
  return PDB_RESIDUE.test(residue) || /^[\s\d]/.test(name) ? letters.slice(0, 1) : letters.slice(0, 2);
}
export function parsePDB(text) {
  text = toLF(text);
  const atoms = [];
  let lat = null;
  for (const l of text.split(/\r?\n/)) {
    if (/^(ATOM|HETATM)/.test(l)) {
      atoms.push({ el: normalizeSymbol(l.slice(76, 78).trim() || pdbElement(l.slice(12, 16), l.slice(17, 20).trim())), x: +l.slice(30, 38), y: +l.slice(38, 46), z: +l.slice(46, 54) });
    } else if (/^CRYST1/.test(l)) {
      const [a, b, c, al, be, ga] = [6, 15, 24, 33, 40, 47].map((st, i) => +l.slice(st, st + (i < 3 ? 9 : 7)));
      if (a > 1 && b > 1 && c > 1) lat = latticeFromParams(a, b, c, al, be, ga);
    }
  }
  if (!atoms.length) throw new Error('PDB 中没有原子');
  return makeStructure(atoms, lat, 'PDB');
}

// ---------- 统一读取 ----------
export function parseStructure(name, text) {
  text = toLF(text);
  if (/\.(fchk|fch)$/i.test(name)) return parseFCHK(text);
  if (/\.(cub|cube)$/i.test(name)) return parseCubeAtoms(text).structure;
  const fmt = detectFormat(name, text);
  switch (fmt) {
    case 'xyz': return parseXYZ(text);
    case 'gjf': return parseGJF(text).structure;
    case 'poscar': return parsePOSCAR(text);
    case 'cif': return parseCIF(text);
    case 'mol': return parseMOL(text);
    case 'pdb': return parsePDB(text);
    case 'gaussian-log': {
      const g = parseGaussianLogGeometries(text);
      if (!g.length) throw new Error('日志中没有找到几何结构');
      return g[g.length - 1];
    }
    default: throw new Error(`无法识别的结构格式：${name}`);
  }
}

// ---------- 结构操作 ----------
export function supercell(s, na, nb, nc) {
  if (!s.lattice) throw new Error('非周期结构不能扩胞');
  const atoms = [];
  for (let i = 0; i < na; i++) for (let j = 0; j < nb; j++) for (let k = 0; k < nc; k++) {
    const t = add(add(scale(s.lattice[0], i), scale(s.lattice[1], j)), scale(s.lattice[2], k));
    for (const a of s.atoms) atoms.push({ ...a, x: a.x + t[0], y: a.y + t[1], z: a.z + t[2] });
  }
  const out = makeStructure(atoms, [scale(s.lattice[0], na), scale(s.lattice[1], nb), scale(s.lattice[2], nc)], s.title);
  return out;
}
// 沿 c 方向设置真空层厚度（Å）：把原子居中，c 轴长度 = 原子厚度 + vacuum
// 加真空层：align = 'center'（上下各一半）或 'bottom'（板层放在晶胞底部，真空全部在上方，吸附分子在真空一侧）
export function setVacuum(s, vacuum = 15, { align = 'center', margin = 0.5 } = {}) {
  if (!s.lattice) throw new Error('非周期结构不能加真空层');
  const out = cloneStructure(s);
  const cdir = scale(out.lattice[2], 1 / norm(out.lattice[2]));
  const nz = cross(out.lattice[0], out.lattice[1]);
  const nhat = scale(nz, 1 / norm(nz));
  const hs = out.atoms.map(a => dot([a.x, a.y, a.z], nhat));
  const lo = Math.min(...hs), hi = Math.max(...hs);
  const thick = hi - lo;
  const cosT = dot(cdir, nhat);
  const newLenAlongN = thick + vacuum;
  out.lattice[2] = scale(cdir, newLenAlongN / cosT);
  const below = align === 'bottom' ? Math.min(Math.max(0, margin), vacuum / 2) : vacuum / 2;
  const shift = scale(cdir, (below - lo) / cosT);
  out.atoms.forEach(a => { a.x += shift[0]; a.y += shift[1]; a.z += shift[2]; });
  return out;
}
export function detectSlab(s, gap = 6) {
  if (!s.lattice) return { isSlab: false };
  const nz = cross(s.lattice[0], s.lattice[1]);
  const nhat = scale(nz, 1 / norm(nz));
  const cLen = Math.abs(dot(s.lattice[2], nhat));
  const fr = s.atoms.map(a => cartToFrac([a.x, a.y, a.z], s.lattice)[2]).map(v => ((v % 1) + 1) % 1).sort((p, q) => p - q);
  let maxGap = 0;
  for (let i = 0; i < fr.length; i++) {
    const g = ((i + 1 < fr.length ? fr[i + 1] : fr[0] + 1) - fr[i]) * cLen;
    if (g > maxGap) maxGap = g;
  }
  return { isSlab: maxGap > gap, vacuum: maxGap };
}
// 三个晶格方向上的最大真空间隙（Å）；三个方向都大于 gap 时是“盒子里的孤立分子”，只需 Γ 点
export function vacuumGaps(s) {
  if (!s?.lattice || !s.atoms?.length) return null;
  return [0, 1, 2].map((i) => {
    const j = (i + 1) % 3, k = (i + 2) % 3;
    const n = cross(s.lattice[j], s.lattice[k]); const nh = scale(n, 1 / norm(n));
    const len = Math.abs(dot(s.lattice[i], nh));
    const fr = s.atoms.map(a => cartToFrac([a.x, a.y, a.z], s.lattice)[i]).map(v => ((v % 1) + 1) % 1).sort((p, q) => p - q);
    let g = 0;
    for (let t = 0; t < fr.length; t++) g = Math.max(g, ((t + 1 < fr.length ? fr[t + 1] : fr[0] + 1) - fr[t]) * len);
    return g;
  });
}
export const isIsolatedMolecule = (s, gap = 6) => { const g = vacuumGaps(s); return !!g && g.every(x => x > gap); };
// 按高度把底部若干层固定。化合物的一个结构单元可能有几层原子（CeO2(111) 的 O–Ce–O、TiO2(110) 的 O–Ti2O2–O）：
// 只固定到单元中间会留下悬空的半个单元，所以向上补到组成与整个板层最接近的那一层（最多多补 3 层）
export function fixBottom(s, { layers = 2, tol = 0.6 } = {}) {
  const out = cloneStructure(s);
  const nhat = s.lattice ? (() => { const n = cross(s.lattice[0], s.lattice[1]); return scale(n, 1 / norm(n)); })() : [0, 0, 1];
  const hs = out.atoms.map(a => dot([a.x, a.y, a.z], nhat));
  const sorted = [...hs].sort((p, q) => p - q);
  const levels = [];
  for (const h of sorted) if (!levels.length || h - levels[levels.length - 1] > tol) levels.push(h);
  const below = (n) => out.atoms.filter((_, i) => hs[i] <= levels[n - 1] + tol / 2);
  let n = layers;
  // 下半部分就含非金属才是化合物；非金属只在上面的是金属表面 + 吸附物，按层固定即可
  const lower = below(Math.ceil(levels.length / 2));
  if (s.lattice && levels.length > layers && lower.some(a => isMetal(a.el)) && lower.some(a => !isMetal(a.el))) {
    const share = (atoms) => atoms.filter(a => isMetal(a.el)).length / atoms.length;
    const total = share(s.atoms), off = (k) => Math.abs(share(below(k)) - total);
    for (let k = layers + 1; k <= Math.min(layers + 3, levels.length - 1); k++) if (off(k) < off(n) - 0.05) n = k;
  }
  const cut = levels.length > layers ? levels[n - 1] + tol / 2 : -Infinity;
  out.atoms.forEach((a, i) => { a.fix = hs[i] <= cut ? [true, true, true] : [false, false, false]; });
  return { structure: out, nLayers: levels.length, fixedLayers: cut === -Infinity ? 0 : n, nFixed: out.atoms.filter(a => a.fix[0]).length };
}
// 在最高原子正上方放置分子（top 位）
export function placeAdsorbate(slab, adsorbate, { atomIndex = null, height = 2.0, anchor = 0 } = {}) {
  const out = cloneStructure(slab);
  const nhat = slab.lattice ? (() => { const n = cross(slab.lattice[0], slab.lattice[1]); return scale(n, 1 / norm(n)); })() : [0, 0, 1];
  let idx = atomIndex;
  if (idx == null) {
    const hs = slab.atoms.map(a => dot([a.x, a.y, a.z], nhat));
    const top = Math.max(...hs);
    const c = slab.lattice ? scale(add(slab.lattice[0], slab.lattice[1]), 0.5) : centroid(slab);
    let best = -1, bd = Infinity;
    slab.atoms.forEach((a, i) => {
      if (hs[i] < top - 0.5) return;
      const d = Math.hypot(a.x - c[0], a.y - c[1]);
      if (d < bd) { bd = d; best = i; }
    });
    idx = best;
  }
  const site = slab.atoms[idx];
  const anc = adsorbate.atoms[anchor];
  const target = add([site.x, site.y, site.z], scale(nhat, height));
  const sh = sub(target, [anc.x, anc.y, anc.z]);
  for (const a of adsorbate.atoms) out.atoms.push({ el: a.el, x: a.x + sh[0], y: a.y + sh[1], z: a.z + sh[2], fix: [false, false, false] });
  return { structure: out, siteIndex: idx };
}
// 分子放进立方盒子（用于 VASP 气相分子计算）
export function boxMolecule(s, size = 15) {
  const c = centroid(s);
  const out = makeStructure(s.atoms.map(a => ({ ...a, x: a.x - c[0] + size / 2, y: a.y - c[1] + size / 2, z: a.z - c[2] + size / 2 })),
    [[size, 0, 0], [0, size, 0], [0, 0, size]], s.title);
  if (s.charge) out.charge = s.charge;                // 带电分子放进盒子后仍然带电：生成 VASP 输入时要用
  return out;
}
