// 基组与赝势：Gaussian 内置基组的元素覆盖范围、GenECP 段落生成（SDD / LANL2DZ / def2-ECP / Stuttgart 小核 / 镧系 4f 进核大核）、
// Basis Set Exchange（BSE）gaussian94 格式解析。联网下载在主进程（chem:bse），这里只做纯计算，便于单元测试。
import { Z, SYMBOLS } from './elements.js';
import { gjfLayout, setRouteModel } from './gjf.js';

const span = (...rs) => { const s = new Set(); for (const r of rs) { const [a, b] = Array.isArray(r) ? r : [r, r]; for (let z = a; z <= b; z++) s.add(z); } return s; };
const ALL_BUT_FR_RA = span([1, 86], [89, 103]);
// Gaussian 16 内置基组的适用元素（gaussian.com/basissets 的 “Applies to” 表；按名称前缀匹配，先匹配更具体的）
const COVERAGE = [
  [/^6-311/, span([1, 36])], [/^6-31/, span([1, 36])], [/^3-21/, span([1, 54])], [/^sto-?3g/, span([1, 54])],
  [/^d95v/, span([1, 10])], [/^d95/, span([1, 10], [13, 17])], [/^shc/, span([1, 17])], [/^cep-/, span([1, 86])],
  [/^lanl2mb/, span([1, 57], [72, 83])], [/^lanl2dz/, span(1, [3, 57], [72, 83])], [/^(sdd|sddall)$/, ALL_BUT_FR_RA],
  [/^aug-cc-pv[dtq5]z/, span([1, 18], [21, 36])], [/^cc-pv6z/, span(1, [5, 10])], [/^cc-pv[dtq5]z/, span([1, 18], [20, 36])],
  [/^(def2|qzvp$)/, span([1, 57], [72, 86])], [/^midix/, span(1, [6, 9], [16, 17], 35, 53)], [/^epr-ii/, span(1, [5, 9])],
  [/^ugbs/, span([1, 103])], [/^dgdzvp2/, span([1, 9], [13, 18], [21, 30])], [/^dgdzvp/, span([1, 54])], [/^dgtzvp/, span(1, [6, 9], [13, 18])],
  [/^tzvp?$/, span([1, 36])], [/^svp?$/, span([1, 36])],
];
const norm = (b) => String(b || '').trim().toLowerCase().replace(/\s+/g, '');
export const isGenBasis = (b) => /^gen(ecp)?$/i.test(String(b || '').trim());
// 返回内置基组覆盖的原子序数集合；未知 / Gen 返回 null（不做判断，避免误报）
export function basisCoverage(basis) {
  const b = norm(basis);
  if (!b || isGenBasis(b)) return null;
  for (const [re, set] of COVERAGE) if (re.test(b)) return set;
  return null;
}
export function uncoveredElements(basis, elements) {
  const cov = basisCoverage(basis);
  if (!cov) return [];
  return [...new Set(elements)].filter(e => Z(e) && !cov.has(Z(e)));
}
export const isLanthanide = (el) => { const z = Z(el); return z >= 57 && z <= 71; };
// 镧系 4f 进核（大核）赝势的芯电子数：三价 Z−11（La 46 … Lu 60），二价多一个 f 电子进核，四价少一个
export const lnLargeCore = (el, valence = 3) => Z(el) - 11 + (3 - valence);

// 赝势方案（重元素 / 当前基组不覆盖的元素用）
export const ECP_CHOICES = {
  sdd: { label: 'SDD（Gaussian 内置 Stuttgart–Dresden，小核）', offline: true, covers: ALL_BUT_FR_RA,
    note: 'Gaussian 自带，不需要联网。Ar 之后的元素用 Stuttgart–Dresden 赝势 + 价基组；镧系为 28 电子小核（4f 在价层）。' },
  lanl2dz: { label: 'LANL2DZ（Gaussian 内置）', offline: true, covers: span(1, [3, 57], [72, 83]),
    note: 'Gaussian 自带。过渡金属常用；不含 Ce–Lu，也不含 Po 之后的元素。' },
  def2: { label: 'def2 基组 + def2-ECP（联网从 Basis Set Exchange 下载）', offline: false, covers: span([1, 86]),
    note: '与轻元素同一套 def2；Rb 之后的元素用 def2-ECP（Stuttgart 小核），镧系也有。需要能访问 basissetexchange.org，下载后会缓存。' },
  'stuttgart-rsc': { label: 'Stuttgart RSC 1997 小核（联网从 Basis Set Exchange 下载）', offline: false, covers: span([19, 30], [37, 48], [55, 56], [58, 70], [72, 80], [89, 103]),
    note: 'Stuttgart 相对论小核赝势及其价基组。镧系 4f 在价层，适合 Ce(IV)/Ce(III) 这类 f 电子数会变化的反应。' },
  'ln-large': { label: '镧系 4f 进核大核赝势（Stuttgart MWB，Gaussian 内置命名）', offline: true, covers: span([57, 71]), lanthanideOnly: true,
    note: '4f 电子冻结在芯里（按所选价态），计算快、SCF 好收敛，但不能描述 4f 电子数的变化：氧化还原（如 Ce⁴⁺→Ce³⁺ 的电子转移）不要用。写法为 MWB+芯电子数（如三价 Ce 为 MWB47），需要 g16 的 SDD 库里有这个赝势；若报“找不到”，改用小核。其他重元素仍用 SDD。' },
};
// BSE 中对应的基组名（def2：与轻元素基组同档次）
export function bseNameFor(choice, lightBasis = '') {
  if (choice === 'stuttgart-rsc') return 'stuttgart rsc 1997';
  if (choice !== 'def2') return null;
  const b = norm(lightBasis).replace(/^def2-?/, '');
  const known = { svp: 'def2-svp', 'sv(p)': 'def2-sv(p)', svpp: 'def2-sv(p)', svpd: 'def2-svpd', tzvp: 'def2-tzvp', tzvpp: 'def2-tzvpp', tzvpd: 'def2-tzvpd', tzvppd: 'def2-tzvppd', qzvp: 'def2-qzvp', qzvpp: 'def2-qzvpp', qzvpd: 'def2-qzvpd', qzvppd: 'def2-qzvppd' };
  if (/^def2/.test(norm(lightBasis)) && known[b]) return known[b];
  return /311|tz/i.test(lightBasis) ? 'def2-tzvp' : 'def2-svp';
}

// BSE gaussian94 文本 → { basis: {El: 块}, ecp: {El: 块} }（块内含 “El 0” 头行；basis 块以 **** 结尾）
export function parseGaussian94(text) {
  const L = String(text || '').replace(/\r/g, '').split('\n').filter(l => !/^\s*!/.test(l));
  const basis = {}, ecp = {};
  const hdr = (l) => { const m = l.match(/^\s*([A-Za-z]{1,2})\s+0\s*$/); if (!m) return null; const s = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(); return SYMBOLS.includes(s) ? s : null; };
  let i = 0;
  while (i < L.length) {
    const el = hdr(L[i]);
    if (!el) { i++; continue; }
    // 下一个 **** 之前遇到的是 “EL-ECP n m” 行则为赝势块
    const isEcp = /-ECP\b/i.test(L[i + 1] || '') || /^\s*[A-Za-z]{1,2}-ECP\s+\d+\s+\d+/i.test(L[i + 1] || '');
    const start = i; i++;
    if (isEcp) { while (i < L.length && !hdr(L[i]) && L[i].trim() !== '****') i++; ecp[el] = [`${el} 0`, ...L.slice(start + 1, i)].join('\n').replace(/\n+$/, ''); }
    else { while (i < L.length && L[i].trim() !== '****') i++; basis[el] = [`${el} 0`, ...L.slice(start + 1, i), '****'].join('\n'); i++; }
  }
  return { basis, ecp };
}

// 生成 GenECP 段落。elements：体系中的全部元素；lightBasis：轻元素用的内置基组；choice：ECP_CHOICES 的键；
// valence：镧系大核的价态（{El: 3}）；bse：已下载的 parseGaussian94 结果（def2 / stuttgart-rsc 需要）
export function buildGenEcp({ elements, lightBasis = 'def2SVP', choice = 'sdd', valence = {}, bse = null }) {
  const els = [...new Set(elements)].filter(e => Z(e)).sort((a, b) => Z(a) - Z(b));
  const lb = isGenBasis(lightBasis) || !basisCoverage(lightBasis) ? 'def2SVP' : lightBasis;
  const cov = basisCoverage(lb);
  const C = ECP_CHOICES[choice] || ECP_CHOICES.sdd;
  // 哪些元素交给赝势方案：轻元素基组不覆盖的；镧系大核方案下所有镧系；def2 / Stuttgart 方案下所有 Z ≥ 37 且方案覆盖的元素
  const heavy = els.filter(e => !cov.has(Z(e)) || (choice === 'ln-large' && isLanthanide(e)));
  const light = els.filter(e => !heavy.includes(e));
  const notes = [];
  const basisBlocks = [], ecpBlocks = [];
  if (light.length) basisBlocks.push(`${light.join(' ')} 0\n${lb}\n****`);
  // 轻元素基组自带赝势（def2 的 Rb 之后、LANL2DZ 的 Na 之后）：GenECP 里也要在赝势段写出来
  const lightEcp = light.filter(e => (/^def2/i.test(norm(lb)) && Z(e) >= 37) || (/^lanl2/i.test(norm(lb)) && Z(e) >= 11) || (/^sdd/i.test(norm(lb)) && Z(e) >= 19));
  if (lightEcp.length) ecpBlocks.push(`${lightEcp.join(' ')} 0\n${lb}`);
  const named = (list, name) => { if (!list.length) return; basisBlocks.push(`${list.join(' ')} 0\n${name}\n****`); ecpBlocks.push(`${list.join(' ')} 0\n${name}`); };
  if (choice === 'def2' || choice === 'stuttgart-rsc') {
    const missing = [];
    for (const e of heavy) {
      if (bse?.basis?.[e]) { basisBlocks.push(bse.basis[e]); if (bse.ecp?.[e]) ecpBlocks.push(bse.ecp[e]); } else missing.push(e);
    }
    if (missing.length) { notes.push(`${missing.join('、')} 没有拿到 ${C.label.split('（')[0]} 的数据，暂用 SDD`); named(missing, 'SDD'); }
  } else if (choice === 'ln-large') {
    const ln = heavy.filter(isLanthanide), other = heavy.filter(e => !isLanthanide(e));
    for (const e of ln) { const v = valence[e] || 3; const n = lnLargeCore(e, v); named([e], `MWB${n}`); notes.push(`${e}：${v} 价，4f 进核大核赝势 MWB${n}`); }
    named(other, 'SDD');
  } else if (choice === 'lanl2dz') {
    const ok = heavy.filter(e => C.covers.has(Z(e))), rest = heavy.filter(e => !C.covers.has(Z(e)));
    named(ok, 'LANL2DZ');
    if (rest.length) { notes.push(`LANL2DZ 不含 ${rest.join('、')}，这些元素改用 SDD`); named(rest, 'SDD'); }
  } else named(heavy, 'SDD');
  if (!heavy.length) notes.push(`${lb} 已覆盖体系中的全部元素，其实不需要 GenECP`);
  const text = [...basisBlocks, '', ...ecpBlocks].join('\n');
  return { keyword: ecpBlocks.length ? 'GenECP' : 'Gen', text, heavy, light, lightBasis: lb, notes };
}

// 把一个 .gjf 改成 GenECP：替换 方法/基组 中的基组，把基组 / 赝势段追加在最后（Gaussian 要求它们在 ModRedundant 等段之后）
export function applyGenEcpToGjf(text, gen) {
  if (/^\s*--link1--\s*$/im.test(text)) throw new Error('多步作业（--Link1--）请分别修改每一步的基组段');
  const lay = gjfLayout(text);
  const L = [...lay.lines];
  const routeText = lay.route.map(i => L[i].trim()).join(' ');
  const m = routeText.match(/(?:^|\s)([^\s/=()]+)\/(\S+)/);
  if (m && isGenBasis(m[2])) throw new Error('这个输入已经是 Gen / GenECP，请直接修改坐标后的基组段');
  L[lay.route[0]] = m ? setRouteModel(routeText, m[1], gen.keyword) : `${routeText} ${gen.keyword}`;
  for (const i of lay.route.slice(1)) L[i] = null;
  const body = L.filter(x => x !== null).join('\n').replace(/\s+$/, '');
  return `${body}\n\n${gen.text.replace(/\s+$/, '')}\n\n\n`;
}
