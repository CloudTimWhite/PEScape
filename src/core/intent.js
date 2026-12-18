// “描述需求 → 自动填写参数”：不依赖 AI 的规则解析（中英文关键词）
// 返回 { params, notes, software }：params 只包含从描述里明确读到的项，其余保持表单原值。

const has = (t, re) => re.test(t);
const num = (m, i = 1) => (m ? +m[i] : null);

// ---------- 公共 ----------
export function guessSoftware(text) {
  const t = String(text).toLowerCase();
  if (/multiwfn|adch|hirshfeld|cm5|chelpg|mayer|键级|电荷分析|静电势分析|esp\b|elf\b|homo|lumo/.test(t) && !/优化|opt/.test(t)) return 'multiwfn';
  if (/crest|构象搜索|构象|xtb|gfn|质子化位点|互变异构/.test(t)) return 'xtb';
  if (/vasp|incar|kpoints|encut|表面|吸附|slab|晶胞|体相|能带|态密度|\bdos\b|aimd|周期|kspacing|ispin|dft\+u|\bu\s*=/.test(t)) return 'vasp';
  if (/gaussian|g16|gjf|b3lyp|m06|wb97|pbe0|def2|6-31|6-311|cc-pv|td-?dft|激发态|nmr|irc|过渡态|溶剂|smd|pcm/.test(t)) return 'gaussian';
  return null;
}
function charge(t) {
  let m = t.match(/(?:电荷|charge|chrg)\s*(?:为|是|=|:|：)?\s*([+-]?\s*\d+)/i);
  if (m) return +m[1].replace(/\s/g, '');
  m = t.match(/([+-]?\d)\s*价\s*(阳|阴)?离子/); if (m) return m[2] === '阴' ? -Math.abs(+m[1]) : +m[1];
  const cn = { 一: 1, 二: 2, 两: 2, 三: 3 };
  m = t.match(/([一二两三])价(阳|阴)离子/); if (m) return (m[2] === '阴' ? -1 : 1) * cn[m[1]];
  m = t.match(/带\s*([一二两三\d])\s*个?\s*(正|负)电荷/); if (m) return (m[2] === '负' ? -1 : 1) * (cn[m[1]] || +m[1]);
  // 写明价态的单个离子：Fe3+、Cu2+、OH-
  m = t.match(/(?<![A-Za-z0-9])(?:[A-Z][a-z]?|OH|NH4|NO3|SO4|CO3|PO4)\s*\^?(\d?)([+-])(?=\s*(?:离子|的|在|，|,|。|$))/); if (m) return (m[2] === '-' ? -1 : 1) * (+m[1] || 1);
  // “阴离子交换膜”“阳离子树脂”“非离子表面活性剂”说的是材料，不是体系带电
  const w = t.replace(/[阴阳]离子(?:型|性)?\s*(?:交换|聚合|表面活性|树脂|膜|通道|传输|传导)/g, ' ');
  if (/阳离子|cation\b/i.test(w)) return 1;
  if (/阴离子|anion\b/i.test(w)) return -1;
  if (/中性|neutral/i.test(t)) return 0;
  return null;
}
function multiplicity(t) {
  const m = t.match(/(?:自旋)?多重度\s*(?:为|是|=|:|：)?\s*(\d)|multiplicity\s*(?:=|:)?\s*(\d)|mult\s*=\s*(\d)/i);
  if (m) return +(m[1] || m[2] || m[3]);
  const w = [[/单重态|singlet/i, 1], [/二重态|双重态|doublet/i, 2], [/三重态|triplet/i, 3], [/四重态|quartet/i, 4], [/五重态|quintet/i, 5], [/六重态|sextet/i, 6]];
  for (const [re, v] of w) if (re.test(t)) return v;
  return null;
}
function cores(t) { return num(t.match(/(\d+)\s*(?:个)?\s*(?:核|cores?|cpus?|线程|threads?|procs?)(?![A-Za-z])/i)) ?? num(t.match(/nproc(?:shared)?\s*=?\s*(\d+)/i)); }
function memory(t) { const m = t.match(/(?:内存|mem(?:ory)?)\s*(?:为|是|=|:|：)?\s*(\d+)\s*(gb|g|mb)\b/i) || t.match(/(\d+)\s*(gb|g)\s*(?:内存|mem)/i); return m ? `${m[1]}${/mb/i.test(m[2]) ? 'MB' : 'GB'}` : null; }
function walltime(t) {
  const hms = (seconds) => {
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600), min = Math.floor((total % 3600) / 60), sec = total % 60;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  };
  let m = t.match(/(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|h\b|hours?\b|hrs?\b)/i);
  if (m) return hms(+m[1] * 3600);
  m = t.match(/(\d+(?:\.\d+)?)\s*(?:天|days?\b)/i); if (m) return hms(+m[1] * 86400);
  m = t.match(/(?:时长|walltime|time)\s*(?:=|:|：)?\s*(\d+:\d{2}(?::\d{2})?)/i); if (m) return m[1].split(':').length === 2 ? m[1] + ':00' : m[1];
  return null;
}

// ---------- 溶剂 ----------
const SOLV = [
  [/水(?!合)|\bwater\b|\bh2o\b/i, 'Water', 'water'], [/甲醇|methanol|meoh/i, 'Methanol', 'methanol'], [/乙醇|ethanol|etoh/i, 'Ethanol', 'ethanol'],
  [/乙腈|acetonitrile|mecn|ch3cn/i, 'Acetonitrile', 'acetonitrile'], [/二甲亚砜|dmso/i, 'DiMethylSulfoxide', 'dmso'],
  [/二氯甲烷|dichloromethane|\bdcm\b|ch2cl2/i, 'Dichloromethane', 'ch2cl2'], [/氯仿|三氯甲烷|chloroform|chcl3/i, 'Chloroform', 'chcl3'],
  [/甲苯|toluene/i, 'Toluene', 'toluene'], [/四氢呋喃|\bthf\b|tetrahydrofuran/i, 'TetraHydroFuran', 'thf'], [/丙酮|acetone/i, 'Acetone', 'acetone'],
  [/\bdmf\b|二甲基甲酰胺|dimethylformamide/i, 'n,n-DiMethylFormamide', 'dmf'], [/正己烷|n-?hexane|己烷/i, 'n-Hexane', 'hexane'],
  [/乙醚|diethyl\s*ether|\bether\b/i, 'DiethylEther', 'ether'], [/苯溶剂|溶剂\s*(?:为|是|:|：)?\s*苯|in\s+benzene|benzene\s+solvent/i, 'Benzene', 'benzene'],
];
const solventsIn = (seg) => SOLV.map(([re, g, x]) => ({ i: seg.search(re), g, x })).filter(m => m.i >= 0).sort((p, q) => p.i - q.i);
// 溶剂只从“……溶剂 / 溶液中”“溶剂为……”“在……中”“in ……”“SMD(……)”这些位置里取，不把被计算的分子名称当成溶剂。
// 返回 { g, x }（Gaussian / xtb 写法）；{ ambiguous: [名称…] } 表示有几种可能，不自动填；null 表示没提到
function solvent(t) {
  if (/气相|真空中|gas[\s-]*phase|in\s+vacuum|无溶剂|不加溶剂/i.test(t)) return { g: '', x: '' };
  if (/水相|水溶液|aqueous/i.test(t)) return { g: 'Water', x: 'water' };
  const near = [                                             // [位置, 取离溶剂字样最近的一个：末尾 -1 / 开头 0]
    [/([^，,。；;]{0,16}?)(?:做|作为?|为)?\s*溶剂(?!模型|化|\s*(?:为|是|用|选|[:：=]))/i, -1], [/([^，,。；;]{1,16}?)\s*溶液/i, -1],
    [/(?:溶剂|solvent)\s*(?:为|是|用|选|[:：=])?\s*([^，,。；;]{1,24})/i, 0], [/\b(?:smd|i?e?f?pcm|cpcm|alpb|gbsa)\s*[(（=:：\s]\s*([^，,。；;)）]{1,20})/i, 0],
    [/在([^，,。；;在]{1,10}?)(?:之?中|里|环境)/, -1], [/\bin\s+([\w\s-]{2,24})/i, 0]];
  for (const [re, end] of near) { const m = t.match(re); const hit = m && solventsIn(m[1]); if (hit?.length) { const { g, x } = hit.at(end); return { g, x }; } }
  if (!/溶剂|溶液|solvent|solvation|\bsmd\b|\b\w?pcm\b|\balpb\b|\bgbsa\b/i.test(t)) return null;
  const all = solventsIn(t.replace(/(?:水|甲醇|乙醇|乙腈|丙酮|甲苯|苯)分子/g, ' '));
  return all.length === 1 ? { g: all[0].g, x: all[0].x } : all.length ? { ambiguous: all.map(m => m.g) } : null;
}
const solventNote = (sv) => (sv?.ambiguous ? [`提到了 ${sv.ambiguous.join('、')}，分不清哪个是溶剂，没有自动填写：请写成“溶剂为 ……”或在表单里选`] : []);

// ---------- Gaussian ----------
const METHOD_RE = [
  [/ωb97x-?d|wb97x-?d|wb97xd/i, 'wB97XD'], [/m06-?2x/i, 'M062X'], [/cam-?b3lyp/i, 'CAM-B3LYP'], [/b2plyp/i, 'B2PLYP'], [/b3lyp/i, 'B3LYP'],
  [/pbe0|pbe1pbe/i, 'PBE1PBE'], [/tpssh/i, 'TPSSh'], [/bp86/i, 'BP86'], [/m06-?l\b/i, 'M06L'], [/\bm06\b/i, 'M06'], [/mn15/i, 'MN15'],
  [/\bmp2\b/i, 'MP2'], [/\bhf\b(?!\s*(?:分子|体系|团簇|二聚|在|与|和|的结构))|hartree[-\s]?fock/i, 'HF'], [/\bpbe\b/i, 'PBEPBE'],
];
const BASIS_RE = [
  [/def2-?qzvp/i, 'def2QZVP'], [/def2-?tzvpp/i, 'def2TZVPP'], [/def2-?tzvp/i, 'def2TZVP'], [/def2-?svp/i, 'def2SVP'],
  [/6-311\+\+g\s*\(2d,\s*2p\)/i, '6-311++G(2d,2p)'], [/6-311\+g\s*\(d,\s*p\)|6-311\+g\*\*/i, '6-311+G(d,p)'], [/6-311g\s*\(d,\s*p\)|6-311g\*\*/i, '6-311G(d,p)'],
  [/6-31\+g\s*\(d,\s*p\)|6-31\+g\*\*/i, '6-31+G(d,p)'], [/6-31g\s*\(d,\s*p\)|6-31g\*\*/i, '6-31G(d,p)'], [/6-31g\s*\(d\)|6-31g\*/i, '6-31G(d)'],
  [/aug-cc-pvtz/i, 'aug-cc-pVTZ'], [/aug-cc-pvdz/i, 'aug-cc-pVDZ'], [/cc-pvtz/i, 'cc-pVTZ'], [/cc-pvdz/i, 'cc-pVDZ'],
  [/lanl2dz/i, 'LANL2DZ'], [/\bsdd\b/i, 'SDD'], [/genecp/i, 'GenECP'],
];
// 常见写法之外，再在完整的选项目录里找（最长的名字优先，前后不能紧挨字母数字）
function catalogHit(groups, t) {
  const names = groups.flatMap(g => g.items.flatMap(x => [[x.v, x.v], ...(x.a || []).map(a => [a, x.v])])).sort((a, b) => b[0].length - a[0].length);
  for (const [n, v] of names) { const re = new RegExp(`(?<![A-Za-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'i'); if (re.test(t)) return v; }
  return null;
}
function gaussianJob(t) {
  if (/\birc\b|反应路径|内禀反应坐标/i.test(t)) return 'irc';
  if (/过渡态|\bts\b|transition\s*state/i.test(t)) return 'ts';
  if (/激发态.{0,4}(优化|opt)|td.{0,4}(优化|opt)|excited.{0,10}opt/i.test(t)) return 'opttd';
  if (/激发态|td-?dft|\btd\b|uv-?vis|紫外|吸收光谱|excited/i.test(t)) return 'td';
  if (/\bnmr\b|核磁|化学位移|giao/i.test(t)) return 'nmr';
  if (/扫描|scan|modredundant/i.test(t)) return 'scan';
  const opt = /优化|opt(imi[sz]ation)?\b|几何结构/i.test(t), freq = /频率|振动|freq|红外|\bir\b|热力学|自由能|零点能/i.test(t);
  if (opt && freq) return 'optfreq';
  if (/单点|single[\s-]*point|\bsp\b|能量计算/i.test(t)) return 'sp';
  if (freq) return 'freq';
  if (opt) return 'opt';
  return null;
}
export function parseGaussianIntent(text) {
  const t = String(text); const p = {}; const notes = [];
  const job = gaussianJob(t); if (job) p.job = job;
  for (const [re, v] of METHOD_RE) if (re.test(t)) { p.method = v; break; }
  const molHF = /\bhf\b\s*(?:分子|体系|团簇|二聚|在|与|和|的结构)/i.test(t) && !p.method;
  if (molHF) notes.push('“HF”按氟化氢分子理解，没有当作 Hartree–Fock 方法；要用 HF 方法请写“HF/基组”');
  if (!p.method) p.method = catalogHit(GAUSSIAN_METHODS, molHF ? t.replace(/\bhf\b/ig, ' ') : t) || undefined;
  if (p.method && /非限制|unrestricted|开壳层/i.test(t) && !/^U/.test(p.method)) p.method = 'U' + p.method;
  for (const [re, v] of BASIS_RE) if (re.test(t)) { p.basis = v; break; }
  if (!p.basis) p.basis = catalogHit(GAUSSIAN_BASIS, t) || undefined;
  if (/d3\s*\(?bj\)?|gd3bj|d3bj/i.test(t)) p.dispersion = 'GD3BJ';
  else if (/d3\s*\(?zero\)?|gd3\b|\bd3\b/i.test(t)) p.dispersion = 'GD3';
  else if (/不加色散|无色散|no\s+dispersion|without\s+dispersion/i.test(t)) p.dispersion = 'none';
  const sv = solvent(t); if (sv && !sv.ambiguous) p.solvent = sv.g; notes.push(...solventNote(sv));
  if (/\bsmd\b/i.test(t)) p.solventModel = 'SMD'; else if (/\bcpcm\b/i.test(t)) p.solventModel = 'CPCM'; else if (/\bpcm\b|iefpcm/i.test(t)) p.solventModel = 'PCM';
  const q = charge(t); if (q != null) p.charge = q;
  const m = multiplicity(t); if (m != null) p.multiplicity = m;
  const c = cores(t); if (c) p.nproc = c;
  const mem = memory(t); if (mem) p.mem = mem;
  const wt = walltime(t); if (wt) p.walltime = wt;
  const extra = [];
  if (/\bnbo\b|自然键轨道/i.test(t)) extra.push('Pop=NBO');
  if (/稳定性|stable=opt|wavefunction stability/i.test(t)) extra.push('Stable=Opt');
  if (/ultrafine|超细格点|精细格点/i.test(t)) extra.push('Int=UltraFine');
  if (/\bnstates\s*=?\s*(\d+)|(\d+)\s*个激发态/i.test(t) && (p.job === 'td' || p.job === 'opttd')) { const n = +(t.match(/nstates\s*=?\s*(\d+)/i)?.[1] || t.match(/(\d+)\s*个激发态/)[1]); extra.push(`TD=(NStates=${n})`); }
  if (extra.length) p.extraRoute = extra.join(' ');
  if (/stable=opt/i.test(p.extraRoute || '') && /opt|freq|irc|scan|ts/.test(p.job || '')) { p.extraRoute = extra.filter(x => x !== 'Stable=Opt').join(' ') || undefined; notes.push('波函数稳定性检查（Stable=Opt）要单独做一次单点，不能和优化 / 频率写在一起：优化完成后任务选“单点能”，附加关键词写 Stable=Opt'); }
  if (/自由基|radical/i.test(t) && m == null) notes.push('描述里有“自由基”：多重度按电子数自动取，请核对是否为 2');
  const dn = dispersionNote(p.method || '', p.dispersion); if (p.method && dn) notes.push(`${p.method} ${dn}，${p.dispersion} 不会写入`);
  return { params: p, notes };
}

// ---------- VASP ----------
export function parseVaspIntent(text) {
  const t = String(text); const p = {}; const notes = [];
  if (/aimd|分子动力学|动力学模拟|\bmd\b|molecular\s+dynamics/i.test(t)) p.task = 'aimd';
  else if (/能带|band\s*structure|\bband\b/i.test(t)) p.task = 'band';
  else if (/态密度|\bpdos\b|\bdos\b/i.test(t)) p.task = 'dos';
  else if (/频率|振动|phonon|freq/i.test(t)) p.task = 'freq';
  else if (/静态|单点|自洽|\bscf\b|static|single[\s-]*point/i.test(t)) p.task = 'static';
  else if (/弛豫|优化|relax|opt/i.test(t)) p.task = /变胞|晶胞(也)?(一起)?(弛豫|优化)|全优化|isif\s*=?\s*3|体相|bulk|lattice/i.test(t) && !/固定晶胞|表面|吸附|slab/i.test(t) ? 'relax' : 'relax-fixcell';
  const enc = t.match(/(?:encut|截断能|cutoff)\s*(?:为|是|=|:|：)?\s*(\d{3,4})/i) || t.match(/(\d{3,4})\s*ev\b/i);
  if (enc) p.encut = +enc[1];
  const ks = t.match(/(?:kspacing|k\s*点?\s*间距|k-?spacing)\s*(?:为|是|=|:|：)?\s*(0?\.\d+)/i); if (ks) p.kspacing = +ks[1];
  if (/不开自旋|非自旋|非磁|ispin\s*=?\s*1|non-?spin|non-?magnetic/i.test(t)) p.ispin = 1;
  else if (/自旋极化|开自旋|磁性|ispin\s*=?\s*2|spin[\s-]*polari[sz]ed|magnetic/i.test(t)) p.ispin = 2;
  if (/d3\s*\(?bj\)?|d3bj|ivdw\s*=?\s*12/i.test(t)) p.ivdw = 12;
  else if (/\bd3\b|ivdw\s*=?\s*11/i.test(t)) p.ivdw = 11;
  else if (/\bts\b.{0,4}(色散|vdw)|tkatchenko|ivdw\s*=?\s*20/i.test(t)) p.ivdw = 20;
  else if (/不加色散|无色散|no\s+(vdw|dispersion)/i.test(t)) p.ivdw = 0;
  // 泛函（键见 catalog.js 的 VASP_FUNCTIONALS）；更具体的写法放前面
  for (const [re, v] of [[/hse-?0?6|\bhse\b/i, 'HSE06'], [/pbe0/i, 'PBE0'], [/r2-?scan/i, 'R2SCAN'], [/scan\s*\+\s*r?vv10/i, 'SCANRVV10'], [/\bscan\b/i, 'SCAN'],
    [/optb86b/i, 'OPTB86B'], [/optb88/i, 'OPTB88'], [/vdw-?df2/i, 'VDWDF2'], [/pbesol/i, 'PS'], [/revpbe/i, 'RE'], [/rpbe/i, 'RP'], [/pw91/i, 'PW91'], [/am05/i, 'AM'], [/\bpbe\b/i, 'PE']]) if (re.test(t)) { p.gga = v; break; }
  const U = [...t.matchAll(/([A-Z][a-z]?)\s*(?:的)?\s*(?:U|ueff|u_eff)\s*(?:值)?\s*(?:=|:|：|为)?\s*(\d+(?:\.\d+)?)/g), ...t.matchAll(/U\s*\(\s*([A-Z][a-z]?)\s*\)\s*=\s*(\d+(?:\.\d+)?)/g)];
  if (U.length) p.ldauText = [...new Map(U.map(m => [m[1], m[2]])).entries()].map(([e, v]) => `${e}:${v}`).join(', ');
  if (/偶极修正|偶极校正|dipole\s*correction|ldipol/i.test(t)) p.dipole = 'on';
  const ediffg = t.match(/ediffg\s*=?\s*(-?\d*\.?\d+)/i); if (ediffg) p.ediffg = +ediffg[1];
  else { const f = t.match(/(?:力|force)\s*(?:收敛)?\s*(?:到|<|小于|=)?\s*(0?\.\d+)\s*(?:ev\/?[aÅ])/i); if (f) p.ediffg = -Math.abs(+f[1]); }
  const T = t.match(/(\d{2,4})\s*k\b/i); if (T && p.task === 'aimd') p.aimdT = +T[1];
  const ps = t.match(/(\d+(?:\.\d+)?)\s*ps\b/i), st = t.match(/(\d{3,6})\s*步/);
  const fs = t.match(/(?:步长|potim|time\s*step)\s*(?:为|是|=|:|：)?\s*(\d+(?:\.\d+)?)\s*(?:fs)?/i) || t.match(/(\d+(?:\.\d+)?)\s*fs\b/i);
  // 只写了总时长时先记下来：步长与结构有关（含 H 为 0.5 fs），生成输入时再换算成步数
  if (p.task === 'aimd') { if (fs) p.aimdPotim = +fs[1]; if (st) p.aimdSteps = +st[1]; else if (ps) p.aimdPs = +ps[1]; }
  const nodes = t.match(/(\d+)\s*(?:个)?\s*(?:节点|nodes?)\b/i); if (nodes) p.nodes = +nodes[1];
  const nc = t.match(/ncore\s*=?\s*(\d+)/i); if (nc) p.ncore = +nc[1];
  const wt = walltime(t); if (wt) p.walltime = wt;
  if (/\bkpoints?\b.{0,6}(\d+)\s*[x×*]\s*(\d+)\s*[x×*]\s*(\d+)|(\d+)\s*[x×*]\s*(\d+)\s*[x×*]\s*(\d+)\s*(的)?\s*k\s*点/i.test(t)) notes.push('向导用 k 点间距生成网格；如需固定网格，保存后在 KPOINTS 参数面板里改');
  return { params: p, notes };
}

// ---------- xTB / CREST ----------
export function parseXtbIntent(text) {
  const t = String(text); const p = {}; const notes = [];
  if (/质子化/i.test(t) || /protonat/i.test(t)) p.mode = 'crest_prot';
  else if (/互变异构|tautomer/i.test(t)) p.mode = 'crest_taut';
  else if (/crest|构象搜索|构象|conformer/i.test(t)) p.mode = 'crest';
  else if (/\bmd\b|动力学|molecular\s+dynamics/i.test(t)) p.mode = 'md';
  else if (/(优化|opt).{0,6}(频率|hess|freq)|ohess/i.test(t)) p.mode = 'ohess';
  else if (/频率|hess|freq/i.test(t)) p.mode = 'hess';
  else if (/单点|single[\s-]*point|\bsp\b/i.test(t)) p.mode = 'sp';
  else if (/优化|opt/i.test(t)) p.mode = 'opt';
  if (/gfn-?ff|力场/i.test(t)) p.gfn = 'ff'; else if (/gfn-?1/i.test(t)) p.gfn = 1; else if (/gfn-?0/i.test(t)) p.gfn = 0; else if (/gfn-?2/i.test(t)) p.gfn = 2;
  const sv = solvent(t); if (sv && !sv.ambiguous) p.solvent = sv.x; notes.push(...solventNote(sv));
  if (/\bgbsa\b/i.test(t)) p.solventModel = 'gbsa'; else if (/\balpb\b/i.test(t)) p.solventModel = 'alpb';
  const q = charge(t); if (q != null) p.charge = q;
  const u = t.match(/(?:未成对电子|uhf)\s*(?:数)?\s*(?:为|是|=|:|：)?\s*(\d+)/i); const m = multiplicity(t);
  if (u) p.uhf = +u[1]; else if (m) p.uhf = m - 1;
  for (const lv of ['extreme', 'vtight', 'tight', 'loose', 'crude']) if (new RegExp(`\\b${lv}\\b`, 'i').test(t)) { p.optLevel = lv; break; }
  const ew = t.match(/(?:能量窗口|ewin)\s*(?:为|是|=|:|：)?\s*(\d+(?:\.\d+)?)/i); if (ew) p.ewin = +ew[1];
  const T = t.match(/(\d{2,4})\s*k\b/i); if (T && p.mode === 'md') p.mdTemp = +T[1];
  const ps = t.match(/(\d+(?:\.\d+)?)\s*ps\b/i); if (ps && p.mode === 'md') p.mdTime = +ps[1];
  const c = cores(t); if (c) p.nproc = c;
  const wt = walltime(t); if (wt) p.walltime = wt;
  return { params: p, notes };
}

// ---------- Multiwfn ----------
export function parseMultiwfnIntent(text) {
  const t = String(text); const p = {};
  const R = [[/adch/i, 'adch'], [/hirshfeld/i, 'hirshfeld'], [/cm5/i, 'cm5'], [/chelpg/i, 'chelpg'], [/merz|\bmk\b/i, 'mk'], [/mayer|键级|bond\s*order/i, 'mayer'],
    [/homo/i, 'homo_cube'], [/lumo/i, 'lumo_cube'], [/\belf\b/i, 'elf_cube'], [/静电势|\besp\b/i, 'esp_surface'], [/uv|紫外|吸收光谱/i, 'uvvis'], [/电荷/i, 'adch']];
  for (const [re, v] of R) if (re.test(t)) { p.recipe = v; break; }
  const c = cores(t); if (c) p.nproc = c;
  return { params: p, notes: [] };
}

export function parseIntent(text, software = null) {
  const sw = software || guessSoftware(text) || 'gaussian';
  const r = sw === 'vasp' ? parseVaspIntent(text) : sw === 'xtb' ? parseXtbIntent(text) : sw === 'multiwfn' ? parseMultiwfnIntent(text) : parseGaussianIntent(text);
  const guess = guessSoftware(text);
  if (software && guess && guess !== software) r.notes.push(`描述里像是 ${{ gaussian: 'Gaussian', vasp: 'VASP', xtb: 'xTB/CREST', multiwfn: 'Multiwfn' }[guess]} 的计算，可以在左侧切换软件`);
  return { software: sw, ...r, suggested: guess };
}

// 参数的中文名（用于“已填写：…”提示）
export const PARAM_LABEL = {
  job: '任务', method: '泛函', basis: '基组', dispersion: '色散', solvent: '溶剂', solventModel: '溶剂模型', charge: '电荷', multiplicity: '多重度',
  nproc: '核数', mem: '内存', walltime: '时长', extraRoute: '附加关键词', task: '任务', encut: 'ENCUT', kspacing: 'k 点间距', ispin: '自旋', ivdw: '色散',
  gga: '泛函', ldauText: 'DFT+U', dipole: '偶极修正', ediffg: 'EDIFFG', aimdT: '温度', aimdSteps: '步数', aimdPs: '总时长(ps)', aimdPotim: '步长(fs)', nodes: '节点数', ncore: 'NCORE', mode: '任务',
  gfn: '方法', uhf: '未成对电子', optLevel: '优化精度', ewin: '能量窗口', mdTemp: '温度', mdTime: '时长(ps)', recipe: '分析内容',
};

// ---------- 新建结构：一句话描述 → 分子 / 晶体 / 表面 ----------
import { findMaterial, ALIAS, MATERIALS } from './crystal.js';
import { GAUSSIAN_METHODS, GAUSSIAN_BASIS, dispersionNote } from './catalog.js';
import { parseIon, normalizeSup, CN_EL } from './complex.js';
import { normalizeSymbol, Z } from './elements.js';
const CNUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十二: 12 };
// 多组分体系：“咖啡因与 Ce4+ 的反应过渡态”“Ce4+ 水合 8 个水分子”“苯酚 + OH 自由基”
const FILLER = /(我想|我要|想要|需要|请你?|帮我|给我|做|构建|建立|搭建|生成|建|一个|一下|之间|相互作用|的|反应|过渡态|搜索|计算|体系|模型|结构|初猜|复合物|配合物|络合物|高价|低价|金属|作用|研究|进行|模拟|分子|进攻|加成|氧化|还原|配位|结合|酯化|水解|取代|消除|聚合|偶联|环加成|加氢|脱氢|氢转移|质子转移|电子转移|插入|开环|关环|重排|异构化|SN2|SN1|Diels-Alder|search|transition\s*state|reaction|between|complex|of|the|a)/gi;
export function parseComplexIntent(text) {
  let t = normalizeSup(String(text || '')).trim();
  if (!t || /吸附|表面|晶面|slab|surface|adsorb/i.test(t)) return null;
  const ts = /过渡态|\bTS\b|transition\s*state|QST|能垒|势垒/i.test(t);
  const reaction = ts || /反应|reaction|进攻|加成|氧化|还原/i.test(t);
  // 先把离子替换成占位符（离子里的 + 会和“A + B”的连接符混淆）
  const ions = [];
  t = t.replace(/[一二两三四五六七八]价\s*[一-龥](?:离子)?|亚铁离子|亚铜离子|[A-Z][a-z]?\s*\^?\s*\(\s*(?:I{1,3}|IV|VI{0,3}|V)\s*\)|[A-Z][a-z]?\s*\^?\s*\d?\s*[+-](?![A-Za-z0-9])/g, (m) => { const ion = parseIon(m); if (!ion) return m; ions.push(ion); return ` §${ions.length - 1}§ `; });
  // 溶剂（显式水等）：“8 个水”“六个水分子”“周围要有好多水”“在水溶液中”“水合”
  const comps = [];
  const SOLV = '(水分子|水|H2O|甲醇|methanol|乙腈|acetonitrile|氨分子|氨|NH3|DMSO)';
  let solvent = null;
  const mNum = t.match(new RegExp('(?:加|再加|放|包上|围上|周围(?:要)?(?:有|放)?)?\\s*(\\d+|十二|[一二两三四五六七八九十])\\s*(?:个)?\\s*' + SOLV + '(?:分子)?', 'i'));
  const mVague = t.match(new RegExp('(?:周围|外面|外层|旁边)?(?:要|需要|再)?(?:有|放|加|包)?\\s*(好多|很多|许多|大量|一些|若干|几个|多个|一圈|一层)的?\\s*' + SOLV + '(?:分子)?', 'i'));
  const mEnv = t.match(/(在)?(水溶液|水环境|水相|水中|水溶剂|显式水|水合|溶剂化|hydrat\w*|aqueous|in water)(中|里|下)?/i);
  const norm = (n) => (/^(水分子|水|h2o)$/i.test(n) ? '水' : /^(氨分子|氨)$/.test(n) ? '氨' : n);
  if (mNum) { solvent = { name: norm(mNum[2]), count: CNUM[mNum[1]] || +mNum[1] }; t = t.replace(mNum[0], ' '); }
  else if (mVague) { solvent = { name: norm(mVague[2]), count: /一些|若干|几个|多个/.test(mVague[1]) ? 6 : /一圈|一层/.test(mVague[1]) ? 8 : 12 }; t = t.replace(mVague[0], ' '); }
  else if (mEnv) { solvent = { name: '水', count: 8 }; t = t.replace(mEnv[0], ' '); }
  t = t.replace(/周围(?:要|需要)?(?:有|放|加)?|外面(?:要)?(?:有)?|(?:再)?加上?(?=\s|$|[，,。])/g, ' ');
  if (solvent && ions.length === 1 && !t.replace(/§\d+§|[\s，,。.;；和与跟及以及+＋、]/g, '').replace(FILLER, '').trim()) {
    comps.push({ ion: ions[0], count: 1 }, { ...solvent, solvent: true });
    return { kind: 'complex', args: { components: comps, mode: 'solvate', ts: false }, notes: [`溶剂：${solvent.count} 个${solvent.name}分子（第一配位层不够时放到第二层）`] };
  }
  const chunks = t.split(/\s*(?:与|和|跟|同|及|以及|\+|＋|、|，|,|;|；|\band\b|\bwith\b|\bvs\.?\b)\s*/i).map(x => x.trim()).filter(Boolean);
  for (const ch of chunks) {
    const ph = [...ch.matchAll(/§(\d+)§/g)];
    if (ph.length) { for (const m of ph) comps.push({ ion: ions[+m[1]], count: 1 }); continue; }
    let rest = ch.replace(FILLER, ' ').replace(/[。.!！?？()（）]/g, ' ').trim();
    let count = 1;
    const cm = rest.match(/^(\d+|十二|[一二两三四五六七八九十])\s*个?\s*(.+)$/); if (cm && (CNUM[cm[1]] || +cm[1]) <= 24) { count = CNUM[cm[1]] || +cm[1]; rest = cm[2].trim(); }
    rest = rest.replace(/\s+/g, ' ').trim();
    if (!rest || rest.length > 60) continue;
    const smilesLike = /[=#()[\]@]/.test(rest) && !/[一-龥]/.test(rest);
    comps.push(smilesLike ? { smiles: rest, count } : { name: rest, count });
  }
  if (solvent) comps.push({ ...solvent, solvent: true });
  if (comps.length < 2) return null;
  const notes = [];
  if (ts) notes.push('过渡态：先生成反应物复合物初猜，再按提示做扫描或 TS 优化');
  if (solvent) notes.push(`溶剂：${solvent.count} 个${solvent.name}分子（${ions.length ? '先补满金属的第一配位层，其余放在第二层形成氢键' : '包在外层与杂原子形成氢键'}）`);
  return { kind: 'complex', args: { components: comps, mode: reaction ? 'reaction' : 'complex', ts }, notes };
}
const SITE = [[/顶位|top/i, 'top'], [/桥位|bridge/i, 'bridge'], [/fcc/i, 'fcc'], [/hcp/i, 'hcp'], [/空位|hollow|穴位/i, 'hollow']];
function materialIn(t, skip = null) {
  // “金属原子”“非金属”里的“金”不是金（Au）；掺杂元素本身也不是基体材料
  t = t.replace(/非?金属(?:原子|离子|位点?)?/g, ' ');
  // 先找中文名，再找化学式样的词（Pt、TiO2、MgO、graphene…）
  for (const k of Object.keys(ALIAS).sort((a, b) => b.length - a.length)) if (/[一-龥]/.test(k) && t.includes(k) && ALIAS[k] !== skip) return ALIAS[k];
  const words = t.match(/[A-Za-z][A-Za-z0-9-]*/g) || [];
  for (const w of words) { const m = findMaterial(w); if (m && m.key !== skip) return m.key; }
  return null;
}
// ---------- 掺杂 / 元素替换 ----------
const CN_EL2 = { ...CN_EL, 氮: 'N', 碳: 'C', 硫: 'S', 磷: 'P', 硼: 'B', 硒: 'Se', 硅: 'Si', 氢: 'H', 氧: 'O', 碲: 'Te', 锗: 'Ge', 铌: 'Nb', 钽: 'Ta' };
// 元素：符号（前后不能紧挨字母数字，避免把 TiO2 的 Ti、Co3O4 的 O 当成元素）或单个中文元素名
const ELT = `(?<![A-Za-z0-9])([A-Z][a-z]?(?![A-Za-z0-9])|[${Object.keys(CN_EL2).join('')}])`;
const elOf = (tok) => { const e = CN_EL2[tok] || normalizeSymbol(tok || ''); return Z(e) ? e : null; };
const cnt = (v) => (v ? CNUM[v] || +v || 1 : 1);
// “掺杂一个金属原子（Cu）”“掺入 2 个 Ni”“Cu 掺杂的 Co3O4”“把一个 Pt 换成 Ni”“用 N 取代 O”；“吸附在 Cu 上”表示吸附在掺杂原子上。
// 返回 { dopant: { element, host, count }, onDopant, text: 去掉这些说法后的描述 } 或 null
export function parseDoping(text) {
  let t = String(text || '');
  const N = '(\\d+|十二|[一二两三四五六七八九十])\\s*个';
  const pats = [
    [new RegExp(`(?:把|将)?\\s*(?:${N})?\\s*${ELT}\\s*(?:原子)?\\s*(?:替换|换|取代)(?:成|为)\\s*${ELT}`), (m) => ({ count: cnt(m[1]), host: elOf(m[2]), element: elOf(m[3]) })],
    [new RegExp(`用\\s*${ELT}\\s*(?:原子)?\\s*(?:替换|取代|置换)(?:掉)?([^，,。；;]{0,24}?)(?:${N})?\\s*${ELT}(?:原子)?(?=[\\s，,。；;]|$)`), (m) => ({ element: elOf(m[1]), keep: m[2], count: cnt(m[3]), host: elOf(m[4]) })],
    [new RegExp(`掺(?:杂|入)(?:了|上)?\\s*(?:${N})?[^，,。；;（(]{0,12}?[（(]\\s*${ELT}\\s*[)）]`), (m) => ({ count: cnt(m[1]), element: elOf(m[2]) })],
    [new RegExp(`${ELT}\\s*(?:原子)?\\s*掺杂`), (m) => ({ element: elOf(m[1]) })],
    [new RegExp(`掺(?:杂|入)(?:了|上)?\\s*(?:${N})?\\s*${ELT}(?:原子)?`), (m) => ({ count: cnt(m[1]), element: elOf(m[2]) })],
  ];
  let d = null;
  for (const [re, f] of pats) { const m = t.match(re); if (!m) continue; const v = f(m); if (v.element && (!v.host || v.host !== v.element)) { d = { host: v.host || null, count: v.count || 1, element: v.element }; t = t.replace(m[0], ' ' + (v.keep || '') + ' '); break; } }
  if (!d) return null;
  // 吸附在掺杂原子上：“吸附在 Cu 上 / Cu 位点 / 掺杂原子上 / 掺杂位”
  const names = [d.element, ...Object.keys(CN_EL2).filter(k => CN_EL2[k] === d.element)].map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const on = new RegExp(`(?:吸附|位于|放|放置)(?:在|于|到)\\s*(?:掺杂的?\\s*)?(?:(?:${names})(?![A-Za-z0-9])\\s*(?:原子)?\\s*(?:上方|上面|上|位点|位|顶位|正上方)?|掺杂(?:原子|位点?)(?:上方|上)?)`);
  const mo = t.match(on);
  if (mo) t = t.replace(on, ' 吸附于， ');
  return { dopant: d, onDopant: !!mo, text: t };
}
export function parseStructureIntent(text) {
  const t0 = normalizeSup(String(text || '').trim());
  const notes = [];
  const dp = parseDoping(t0);
  const t = dp ? dp.text : t0;
  const mil4 = t.match(/\(\s*(-?\d)\s*,?\s*(-?\d)\s*,?\s*(-?\d)\s*,?\s*(-?\d)\s*\)/) || t.match(/(?:^|[^\d.-])(-?\d)(-?\d)(-?\d)(-?\d)\s*(?:晶面|面|表面|surface|slab)/i);
  const mil = mil4 ? [mil4[0], ...[mil4[1], mil4[2], mil4[4]]] : t.match(/\(\s*(-?\d)\s*,?\s*(-?\d)\s*,?\s*(-?\d)\s*\)/) || t.match(/(?:^|[^\d.])(\d)(\d)(\d)\s*(?:晶面|面|表面|surface|slab)/i) || t.match(/(?:晶面|面|facet|surface)\s*[（(]?\s*(\d)(\d)(\d)(?!\d)/i);
  const surf = !!mil || /表面|slab|surface|吸附|adsorb|晶面/i.test(t);
  // 吸附分子：“吸附 CO”“CO 吸附在…”“苯酚自由基吸附在 TiO2…”
  let adsTok = null;
  {
    const m1 = t.match(/吸附(?:一个|了|上)?\s*(?![在于到])([A-Za-z][A-Za-z0-9()[\]=#+-]*|[一-龥]{1,8}?)(?=[，,。\s]|在|于|的|$)/);
    const m2 = t.match(/(?:^|[，,。\s把将让])([一-龥A-Za-z0-9()[\]=#+-]{1,16}?)\s*(?:分子)?\s*吸附(?:在|于|到)/);
    const m3 = t.match(/([A-Z][A-Za-z0-9]*)\s*(?:分子)?\s*吸附/);
    const m4 = t.match(/(?:adsorb(?:ed|ing)?|with)\s+(?:an?\s+)?([A-Za-z][A-Za-z0-9()[\]=#+-]*)/i);
    const pick = [m1, m2, m3, m4].find(m => m && m[1] && !/^(在|于|位|顶|桥|分子)$/.test(m[1]));
    if (pick) adsTok = pick[1].replace(/^(?:我想要?|我要|帮我|请|给我|做|构建|搭建|建立?|生成|一个|把|将|让)+/, '').replace(/分子$/, '') || null;
  }
  const skip = dp?.dopant.element || null;
  const mat = materialIn(adsTok ? t.replace(adsTok, ' ') : t.replace(/吸附.*$/, '').replace(/adsorb.*$/i, ''), skip) || materialIn(t.replace(/吸附.*$/, ''), skip) || (dp ? materialIn(t, skip) : null);
  if (surf && mat) {
    const proto = findMaterial(mat)?.proto;
    const twoD = ['graphene', 'mx2', 'mx2_1t', 'mxene2', 'mxene3'].includes(proto);
    const a = { material: mat, miller: mil4 ? `${mil4[1]}${mil4[2]}${mil4[3]}${mil4[4]}` : mil ? `${mil[1]}${mil[2]}${mil[3]}` : twoD ? '001' : ['hcp', 'wurtzite', 'corundum', 'nias', 'cdi2', 'mx2_bulk', 'graphite', 'hbn_bulk'].includes(proto) ? '0001' : '111' };
    if (mil4 && +mil4[3] !== -(+mil4[1] + +mil4[2])) notes.push(`四指数 (${mil4.slice(1).join(' ')}) 的 i 应为 −(h+k)，已按 (${mil4[1]} ${mil4[2]} ${mil4[4]}) 理解`);
    if (!mil && !twoD) notes.push(`没写晶面，默认 (${a.miller})`);
    if (twoD) notes.push('二维单层材料：直接取一整片');
    if (/对称|symmetric|表面能/i.test(t)) a.termination = 'symmetric';
    // 尺寸：带单位（Å、埃、A、angstrom）或数值较大的 a×b(×c) 视为目标尺寸；小整数视为扩胞倍数
    const dim = t.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)(?:\s*[x×*]\s*(\d+(?:\.\d+)?))?\s*(Å|埃米|埃|A(?![a-z])|ang(?:strom)?)?/i);
    if (dim) {
      const v = [+dim[1], +dim[2], dim[3] != null ? +dim[3] : null];
      const isLen = !!dim[4] || v[0] >= 8 || v[1] >= 8;
      if (isLen) { a.targetSize = [v[0], v[1]]; if (v[2]) a.targetC = v[2]; notes.push(`按尺寸 ${v[0]}×${v[1]}${v[2] ? '×' + v[2] : ''} Å 自动选择扩胞${v[2] ? '与真空层' : ''}`); }
      else { a.size = `${v[0]}x${v[1]}`; if (v[2] && v[2] > 1) notes.push('表面模型只在面内扩胞，第三个数字已忽略'); }
    }
    const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    const ly = t.match(/([一二两三四五六七八九十]|\d+)\s*(?:个)?\s*(?:原子)?层(?!数)|(\d+)\s*layers?/i); if (ly && !/固定/.test(t.slice(Math.max(0, ly.index - 4), ly.index))) a.layers = CN[ly[1]] || +(ly[1] || ly[2]);
    const vac = t.match(/真空(?:层)?\s*(?:为|是)?\s*(\d+(?:\.\d+)?)|vacuum\s*(\d+(?:\.\d+)?)/i); if (vac) { a.vacuum = +(vac[1] || vac[2]); delete a.targetC; }
    const fx = t.match(/固定(?:底部|底下|最下面)?\s*(\d+)\s*层|fix\s*(\d+)/i); if (fx) a.fixLayers = +(fx[1] || fx[2]);
    if (adsTok) a.ads = adsTok;
    for (const [re, v] of SITE) if (re.test(t)) { a.site = v; break; }
    if (dp) {
      const { element, host, count } = dp.dopant;
      a.dopant = { element, host, count };
      if (dp.onDopant && adsTok) a.site = 'dopant';
      notes.push(`掺杂：${count} 个 ${element} 替换顶层${host ? ' ' + host : '同类原子'}（离中心最近${count > 1 ? '、彼此分散' : ''}）${a.site === 'dopant' ? `；${adsTok}吸附在 ${element} 正上方` : ''}`);
      if (!a.size && !a.targetSize) { a.size = '2x2'; notes.push('掺杂体系默认面内 2×2 扩胞，可在表单里修改'); }
    }
    const hg = t.match(/高度\s*(\d+(?:\.\d+)?)|height\s*(\d+(?:\.\d+)?)/i); if (hg) a.height = +(hg[1] || hg[2]);
    if (/平躺|平行|flat|parallel/i.test(t)) a.orient = 'flat'; else if (/竖直|垂直|upright|vertical/i.test(t)) a.orient = 'upright';
    if (mat === 'TiO2' && !/金红石|rutile/i.test(t)) notes.push('“TiO2”默认金红石相；要锐钛矿请写“锐钛矿 TiO2”或 anatase');
    return { kind: 'surface', args: a, notes };
  }
  if (surf && !mat) return { kind: 'surface', args: {}, notes: ['材料库里没有找到描述中的材料：请在“表面”页选择项目中的体相结构文件（POSCAR / cif），或让 AI 处理'] };
  if (mat && (/体相|晶体|bulk|晶胞|crystal|超胞|原胞/i.test(t) || MATERIALS[t.trim()])) {
    const a = { material: mat };
    const sc = t.match(/(\d)\s*[x×*]\s*(\d)\s*[x×*]\s*(\d)/); if (sc) a.sc = [+sc[1], +sc[2], +sc[3]];
    if (/原胞|primitive/i.test(t)) a.primitive = true;
    return { kind: 'crystal', args: a, notes };
  }
  // 多组分（反应物对、金属离子 + 配体、水合离子）；明确写了 SMILES 的不算
  const cx = /smiles/i.test(t) ? null : parseComplexIntent(t);
  if (cx) return cx;
  // 单个离子
  const ion1 = parseIon(t.replace(/^(请|帮我|给我)?\s*(建|构建|生成)?\s*(一个)?/, '').replace(/(离子)?(的)?(结构|模型)?$/, '').trim());
  if (ion1 && t.length < 24) return { kind: 'complex', args: { components: [{ ion: ion1, count: 1 }], mode: 'complex' }, notes };
  // 分子：去掉“帮我建一个…分子”之类的词，剩下的当名称或 SMILES
  const sm = t.match(/smiles\s*[:：=]?\s*(\S+)/i);
  if (sm) return { kind: 'molecule', args: { mode: 'smiles', input: sm[1] }, notes };
  let name = t.replace(/^(请|帮我|给我|我需要|我想要|我要|需要|想要)?\s*(建|构建|搭建|生成|画|做)?\s*(一个|一下|个)?/, '').replace(/(的)?(三维|3D|3d)?\s*(分子)?\s*(结构|模型|构型)?\s*[。.!！]*$/, '').replace(/^(build|make|create)\s+(an?\s+)?/i, '').replace(/\s+(molecule|structure)$/i, '').trim();
  if (!name) return { kind: null, args: {}, notes: ['没有识别出要建的结构'] };
  const smilesLike = /[=#()[\]@]|^[CNOSPcnos][A-Za-z0-9@+\-[\]()=#/\\%.]*$/.test(name) && !/[一-龥]/.test(name) && /[a-z]|[=#()]/.test(name) && name.length > 1 && !findMaterial(name);
  return { kind: 'molecule', args: { mode: smilesLike && /[=#()[\]]/.test(name) ? 'smiles' : 'name', input: name }, notes };
}
