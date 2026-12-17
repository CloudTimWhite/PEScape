// 选项目录：新建计算向导、参数面板、AI 共用的完整选项清单（分组 + 中文说明 + 别名）。
// 每项 { v: 写进输入文件的值, d: 说明, a: 搜索用别名 }；分组 { group, items }。
// 只放 Gaussian 16 / VASP / xTB 真正支持的关键词；列表外的写法仍可在下拉框里直接输入。

const G = (group, items) => ({ group, items: items.map(x => (Array.isArray(x) ? { v: x[0], d: x[1] || '', a: x[2] || [] } : { v: x, d: '', a: [] })) });

// ---------- Gaussian 16：方法（泛函 / 波函数 / 复合 / 半经验） ----------
// noBasis：复合方法与半经验方法自带基组，路由行只写方法名；noDisp：不自动加 EmpiricalDispersion（自带色散、Minnesota、非 DFT）
export const GAUSSIAN_METHODS = [
  G('杂化泛函（常用）', [
    ['B3LYP', '最常用的杂化泛函；建议加 D3(BJ) 色散'], ['PBE1PBE', 'PBE0，25% HF 交换；金属配合物常用', ['pbe0']], ['B3PW91', 'B3 交换 + PW91 相关'], ['B3P86', 'B3 交换 + P86 相关'],
    ['X3LYP', '改进的 B3LYP'], ['O3LYP', 'OPTX 交换的三参数杂化'], ['TPSSh', '杂化 meta-GGA，过渡金属自旋态较好'], ['BMK', '动力学（能垒）参数化的杂化 meta-GGA'],
    ['mPW1PW91', 'mPW1PW91（mPW0）'], ['mPW1LYP', ''], ['mPW1PBE', ''], ['mPW3PBE', ''], ['B98', "Becke 98"], ['B971', 'B97-1'], ['B972', 'B97-2'],
    ['B1B95', 'Becke 单参数杂化'], ['BHandHLYP', '50% HF 交换'], ['BHandH', '50% HF + 50% LSDA 交换'], ['APFD', '自带色散的 APF 杂化泛函', ['apf-d']], ['APF', ''],
    ['HSEH1PBE', 'HSE06 屏蔽杂化', ['hse06', 'hse']], ['HSE2PBE', 'HSE03'], ['PBEh1PBE', ''], ['tHCTHhyb', 'τ-HCTH 杂化'],
  ]),
  G('长程校正泛函（电荷转移、激发态）', [
    ['CAM-B3LYP', '长程校正 B3LYP；TD-DFT 电荷转移激发常用', ['camb3lyp']], ['wB97XD', 'ωB97X-D，自带色散，热化学与非共价作用都好', ['ωb97x-d', 'wb97x-d']], ['wB97X', 'ωB97X'], ['wB97', 'ωB97'],
    ['LC-wHPBE', 'LC-ωPBE（ωhPBE）', ['lc-wpbe', 'lcwpbe']], ['LC-BLYP', '长程校正 BLYP'], ['LC-PBEPBE', '长程校正 PBE'], ['HISSbPBE', '中程屏蔽杂化'],
    ['M11', 'Minnesota 长程校正杂化'], ['MN12SX', '屏蔽交换'], ['N12SX', '屏蔽交换'],
  ]),
  G('Minnesota 泛函（主族热化学、能垒、非共价）', [
    ['M062X', 'M06-2X，主族热化学与能垒常用；没有 D3(BJ) 参数，需要色散时选 D3(零阻尼)', ['m06-2x', 'm06 2x']], ['M06', '含过渡金属体系'], ['M06HF', '100% HF 交换'], ['M06L', '纯 meta-GGA，过渡金属', ['m06-l']],
    ['M05', ''], ['M052X', 'M05-2X', ['m05-2x']], ['M08HX', 'M08-HX', ['m08-hx']], ['MN15', '较新的通用泛函'], ['MN15L', 'MN15-L，纯泛函', ['mn15-l']], ['SOGGA11X', 'SOGGA11-X'], ['M11L', 'M11-L', ['m11-l']], ['MN12L', 'MN12-L'],
  ]),
  G('纯泛函（GGA / meta-GGA，快，可用密度拟合）', [
    ['BLYP', ''], ['BP86', '金属配合物几何常用'], ['PBEPBE', 'PBE（GGA）', ['pbe']], ['BPW91', ''], ['PW91PW91', 'PW91'], ['mPWPW91', ''], ['OLYP', ''], ['HCTH407', 'HCTH/407', ['hcth']],
    ['TPSSTPSS', 'TPSS meta-GGA', ['tpss']], ['RevTPSSRevTPSS', 'revTPSS'], ['VSXC', ''], ['tHCTH', 'τ-HCTH'], ['B97D3', 'B97-D3，自带色散', ['b97-d3']], ['B97D', 'B97-D，自带 D2 色散', ['b97-d']],
    ['N12', ''], ['SOGGA11', ''], ['SVWN5', 'LSDA'], ['SVWN', 'LSDA（VWN3）'],
  ]),
  G('双杂化泛函（高精度单点，需要 MP2 式计算）', [
    ['B2PLYP', '需要色散时用 B2PLYPD3'], ['B2PLYPD3', 'B2PLYP-D3，自带色散', ['b2plyp-d3']], ['B2PLYPD', 'B2PLYP-D2'], ['mPW2PLYP', ''], ['mPW2PLYPD', ''], ['DSDPBEP86', '自旋分量缩放双杂化，自带色散'], ['PBE0DH', ''], ['PBEQIDH', ''],
  ]),
  G('波函数方法', [
    ['HF', 'Hartree-Fock'], ['MP2', '二阶微扰，非共价作用常用'], ['MP3', ''], ['MP4', 'MP4(SDTQ)'], ['MP4(SDQ)', ''], ['CCSD', '耦合簇'], ['CCSD(T)', '“金标准”，只适合小分子单点', ['ccsdt']],
    ['QCISD', ''], ['QCISD(T)', ''], ['CISD', ''], ['CID', ''], ['BD', 'Brueckner 双激发'], ['CASSCF(6,6)', '多组态：括号里是活性空间（电子数,轨道数），请按体系修改', ['cas']],
  ]),
  G('复合方法（自带基组，路由行只写方法名）', [
    ['CBS-QB3', '高精度热化学'], ['CBS-APNO', ''], ['G4', 'Gaussian-4 热化学'], ['G4MP2', ''], ['G3', ''], ['G3MP2', ''], ['G3B3', ''], ['G2', ''], ['W1BD', ''], ['W1U', ''], ['ROCBS-QB3', '开壳层 CBS-QB3'],
  ]),
  G('半经验方法（自带基组，很快，适合初筛）', [
    ['PM6', ''], ['PM7', ''], ['PM3', ''], ['AM1', ''], ['PDDG', ''], ['MNDO', ''], ['ZINDO', '激发态（配合 TD 类任务）'],
  ]),
];

// ---------- Gaussian 16：基组 ----------
export const GAUSSIAN_BASIS = [
  G('Karlsruhe def2（推荐，覆盖到 Rn，Rb 之后自带赝势）', [
    ['def2SVP', '双ζ，优化 / 频率常用', ['def2-svp']], ['def2TZVP', '三ζ，单点 / 精细优化', ['def2-tzvp']], ['def2TZVPP', '', ['def2-tzvpp']], ['def2QZVP', '四ζ，计算量大', ['def2-qzvp']], ['def2QZVPP', '', ['def2-qzvpp']],
    ['def2SV', ''], ['def2SVPP', ''], ['def2TZV', ''], ['def2QZV', ''], ['SVP', 'Ahlrichs SVP'], ['TZVP', 'Ahlrichs TZVP'], ['QZVP', ''],
  ]),
  G('Pople（只到 Kr）', [
    ['6-31G(d)', '即 6-31G*', ['6-31g*']], ['6-31G(d,p)', '即 6-31G**', ['6-31g**']], ['6-31+G(d)', ''], ['6-31+G(d,p)', '加弥散函数（阴离子、氢键）'], ['6-31++G(d,p)', ''],
    ['6-311G(d)', ''], ['6-311G(d,p)', ''], ['6-311+G(d)', ''], ['6-311+G(d,p)', ''], ['6-311++G(d,p)', ''], ['6-311+G(2d,p)', ''], ['6-311++G(2d,2p)', ''], ['6-311++G(3df,3pd)', ''],
    ['6-31G', ''], ['6-311G', ''], ['3-21G', '很小，只做初筛'], ['STO-3G', '最小基组'],
  ]),
  G('Dunning 相关一致（cc-pVXZ）', [
    ['cc-pVDZ', ''], ['cc-pVTZ', ''], ['cc-pVQZ', ''], ['cc-pV5Z', ''], ['cc-pV6Z', ''],
    ['aug-cc-pVDZ', '加弥散'], ['aug-cc-pVTZ', '加弥散，非共价作用、阴离子'], ['aug-cc-pVQZ', ''], ['aug-cc-pV5Z', ''], ['jun-cc-pVTZ', '“日历”基组：部分弥散'], ['jul-cc-pVTZ', ''], ['may-cc-pVTZ', ''],
  ]),
  G('含赝势（重元素）', [
    ['LANL2DZ', 'Los Alamos 双ζ + 赝势（不含镧系）'], ['LANL2MB', '最小基 + 赝势'], ['SDD', 'Stuttgart–Dresden（Ar 之后用赝势）'], ['SDDAll', '所有元素都用 Stuttgart 赝势'],
    ['CEP-4G', ''], ['CEP-31G', ''], ['CEP-121G', ''],
  ]),
  G('其他', [
    ['D95V', ''], ['D95', ''], ['SHC', ''], ['MidiX', '小而均衡'], ['EPR-II', 'EPR / 超精细耦合'], ['EPR-III', ''], ['UGBS', '通用高斯基组'], ['DGDZVP', 'DFT 优化的双ζ'], ['DGDZVP2', ''], ['DGTZVP', ''],
  ]),
  G('自定义（在“附加段”写基组 / 赝势）', [
    ['Gen', '每种元素单独指定基组'], ['GenECP', '基组 + 赝势分别指定（重元素常用）'],
  ]),
];

// ---------- Gaussian 16：色散、溶剂模型、溶剂 ----------
export const GAUSSIAN_DISPERSION = [['GD3BJ', 'D3(BJ)'], ['GD3', 'D3(零阻尼)'], ['GD2', 'D2'], ['PFD', 'PFD（配合 APF 泛函）'], ['none', '不加']];
export const GAUSSIAN_SOLVENT_MODELS = [['SMD', 'SMD'], ['PCM', 'IEF-PCM'], ['CPCM', 'C-PCM']];   // 算溶剂化自由能推荐 SMD
// Gaussian 16 SCRF 溶剂表（规则库用它检查溶剂名；“化学式写法”是 Gaussian 也认的别名）
export const GAUSSIAN_SOLVENT_NAMES = ('Water H2O Acetonitrile CH3CN Methanol CH3OH Ethanol CH3CH2OH IsoQuinoline Quinoline Chloroform CHCl3 DiethylEther Dichloromethane CH2Cl2 MethyleneChloride DiChloroEthane ' +
  'CH2ClCH2Cl CarbonTetraChloride CCl4 Benzene C6H6 Toluene C6H5CH3 ChloroBenzene C6H5Cl NitroMethane CH3NO2 Heptane C7H16 CycloHexane C6H12 Aniline C6H5NH2 Acetone CH3COCH3 ' +
  'TetraHydroFuran THF DiMethylSulfoxide DMSO Argon Krypton Xenon n-Octanol 1,1,1-TriChloroEthane 1,1,2-TriChloroEthane 1,2,4-TriMethylBenzene 1,2-DiBromoEthane 1,2-EthaneDiol ' +
  '1,4-Dioxane 1-Bromo-2-MethylPropane 1-BromoOctane 1-BromoPentane 1-BromoPropane 1-Butanol 1-ChloroHexane 1-ChloroPentane 1-ChloroPropane 1-Decanol 1-FluoroOctane 1-Heptanol ' +
  '1-Hexanol 1-Hexene 1-Hexyne 1-IodoButane 1-IodoHexaDecane 1-IodoPentane 1-IodoPropane 1-NitroPropane 1-Nonanol 1-Pentanol 1-Pentene 1-Propanol 2,2,2-TriFluoroEthanol ' +
  '2,2,4-TriMethylPentane 2,4-DiMethylPentane 2,4-DiMethylPyridine 2,6-DiMethylPyridine 2-BromoPropane 2-Butanol 2-ChloroButane 2-Heptanone 2-Hexanone 2-MethoxyEthanol ' +
  '2-Methyl-1-Propanol 2-Methyl-2-Propanol 2-MethylPentane 2-MethylPyridine 2-NitroPropane 2-Octanone 2-Pentanone 2-Propanol 2-Propen-1-ol 3-MethylPyridine 3-Pentanone ' +
  '4-Heptanone 4-Methyl-2-Pentanone 4-MethylPyridine 5-Nonanone AceticAcid AcetoPhenone a-ChloroToluene Anisole Benzaldehyde BenzoNitrile BenzylAlcohol BromoBenzene BromoEthane ' +
  'Bromoform Butanal ButanoicAcid Butanone ButanoNitrile ButylAmine ButylEthanoate CarbonDiSulfide Cis-1,2-DiMethylCycloHexane Cis-Decalin CycloHexanone CycloPentane ' +
  'CycloPentanol CycloPentanone Decalin-mixture DiBromomEthane DiButylEther DiEthylAmine DiEthylSulfide DiIodoMethane DiIsoPropylEther DiMethylDiSulfide DiPhenylEther ' +
  'DiPropylAmine e-1,2-DiChloroEthene e-2-Pentene EthaneThiol EthylBenzene EthylEthanoate EthylMethanoate EthylPhenylEther FluoroBenzene Formamide FormicAcid HexanoicAcid ' +
  'IodoBenzene IodoEthane IodoMethane IsoPropylBenzene m-Cresol Mesitylene MethylBenzoate MethylButanoate MethylCycloHexane MethylEthanoate MethylMethanoate MethylPropanoate ' +
  'm-Xylene n-ButylBenzene n-Decane n-Dodecane n-Hexadecane n-Hexane NitroBenzene NitroEthane n-MethylAniline n-MethylFormamide-mixture n,n-DiMethylAcetamide ' +
  'n,n-DiMethylFormamide DMF n-Nonane n-Octane n-Pentadecane n-Pentane n-Undecane o-ChloroToluene o-Cresol o-DiChloroBenzene o-NitroToluene o-Xylene Pentanal PentanoicAcid ' +
  'PentylAmine PentylEthanoate PerFluoroBenzene p-IsoPropylToluene Propanal PropanoicAcid PropanoNitrile PropylAmine PropylEthanoate p-Xylene Pyridine sec-ButylBenzene ' +
  'tert-ButylBenzene TetraChloroEthene TetraHydroThiophene-s,s-dioxide Tetralin Thiophene Thiophenol trans-Decalin TriButylPhosphate TriChloroEthene TriEthylAmine Xylene-mixture ' +
  'z-1,2-DiChloroEthene').split(/\s+/);
const SOLV_CN = { Water: '水', Methanol: '甲醇', Ethanol: '乙醇', Acetonitrile: '乙腈', DiMethylSulfoxide: '二甲亚砜 DMSO', Dichloromethane: '二氯甲烷', Chloroform: '氯仿', Toluene: '甲苯',
  TetraHydroFuran: '四氢呋喃 THF', Acetone: '丙酮', 'n,n-DiMethylFormamide': 'N,N-二甲基甲酰胺 DMF', Benzene: '苯', 'n-Hexane': '正己烷', DiethylEther: '乙醚', '1,4-Dioxane': '1,4-二氧六环',
  Pyridine: '吡啶', '2-Propanol': '异丙醇', '1-Propanol': '正丙醇', '1-Butanol': '正丁醇', EthylEthanoate: '乙酸乙酯', AceticAcid: '乙酸', CarbonTetraChloride: '四氯化碳', ChloroBenzene: '氯苯',
  CycloHexane: '环己烷', Heptane: '正庚烷', NitroMethane: '硝基甲烷', Aniline: '苯胺', FormicAcid: '甲酸', Formamide: '甲酰胺', '1,2-EthaneDiol': '乙二醇', 'n-Octanol': '正辛醇', DiChloroEthane: '1,2-二氯乙烷',
  'n,n-DiMethylAcetamide': 'N,N-二甲基乙酰胺 DMAc', Anisole: '苯甲醚', BenzoNitrile: '苯甲腈', '2,2,2-TriFluoroEthanol': '三氟乙醇 TFE', TriEthylAmine: '三乙胺', 'o-Xylene': '邻二甲苯', NitroBenzene: '硝基苯' };
const FORMULA_ALIAS = new Set(['H2O', 'CH3CN', 'CH3OH', 'CH3CH2OH', 'CHCl3', 'CH2Cl2', 'MethyleneChloride', 'CH2ClCH2Cl', 'CCl4', 'C6H6', 'C6H5CH3', 'C6H5Cl', 'CH3NO2', 'C7H16', 'C6H12', 'C6H5NH2', 'CH3COCH3', 'THF', 'DMSO', 'DMF']);
export const GAUSSIAN_SOLVENTS = [
  { group: '常用溶剂', items: Object.keys(SOLV_CN).map(v => ({ v, d: SOLV_CN[v], a: [] })) },
  { group: 'Gaussian 溶剂表（全部）', items: GAUSSIAN_SOLVENT_NAMES.filter(v => !SOLV_CN[v] && !FORMULA_ALIAS.has(v)).sort((p, q) => p.localeCompare(q)).map(v => ({ v, d: '', a: [] })) },
];

// Gaussian 16 内置了哪些方法的 D3 参数（gaussian.com/dft）：其余方法写 EmpiricalDispersion 会报错或没有依据
const GD3BJ_OK = new Set(['b3lyp', 'blyp', 'pbe1pbe', 'tpsstpss', 'pbepbe', 'bp86', 'b3pw91', 'bmk', 'cam-b3lyp', 'lc-whpbe']);
const GD3_ONLY = new Set(['m05', 'm052x', 'm06', 'm062x', 'm06l', 'm06hf']);
// 方法的特点：noBasis（路由行不写基组）、noDisp（不自动加经验色散）
const flat = (groups) => groups.flatMap(g => g.items.map(x => ({ ...x, group: g.group })));
const lcSet = (pred) => new Set(flat(GAUSSIAN_METHODS.filter(g => pred(g.group))).map(x => x.v.toLowerCase()));
const KNOWN = lcSet(() => true), NO_BASIS = lcSet(g => /复合|半经验/.test(g)), COMPOSITE = lcSet(g => /复合/.test(g)), WAVEFUNCTION = lcSet(g => /波函数/.test(g));
// 去掉开壳层前缀（UB3LYP、ROHF、UCCSD(T)…）；本身就在列表里的（如 ROCBS-QB3、RevTPSSRevTPSS）不拆
const baseMethod = (m) => { if (KNOWN.has(m)) return m; for (const p of ['ro', 'u', 'r']) if (m.startsWith(p) && KNOWN.has(m.slice(p.length))) return m.slice(p.length); return m; };
export function methodInfo(method) {
  const raw = String(method || '').trim(), key = baseMethod(raw.toLowerCase());
  const noBasis = NO_BASIS.has(key);
  const wave = WAVEFUNCTION.has(key) && key !== 'hf' || /^cas/.test(key);
  const builtinDisp = /^(wb97xd|b97d3?|b2plypd3?|mpw2plypd|apfd|dsdpbep86)$/.test(key);
  const bj = GD3BJ_OK.has(key), zero = bj || GD3_ONLY.has(key);      // 有 D3(BJ) / D3(零阻尼) 参数
  // composite：复合方法本身包含优化与频率，路由行不再加任务关键词
  return { method: raw, known: KNOWN.has(key), noBasis, wave, composite: COMPOSITE.has(key), bj, zero, noDisp: !zero, builtinDisp };
}
// 想加的色散 → 实际能加的：没有参数的方法返回 'none'。GD2、PFD 等其他写法按用户填的保留
export function dispersionFor(method, want) {
  const w = String(want || 'none'), i = methodInfo(method);
  if (w === 'none' || i.noBasis || i.wave || i.builtinDisp) return 'none';
  if (w === 'GD3BJ') return i.bj ? w : 'none';
  if (w === 'GD3') return i.zero ? w : 'none';
  return w;
}
// 为什么没有加（界面提示用）；加了返回 null
export function dispersionNote(method, want) {
  if (!want || want === 'none' || dispersionFor(method, want) !== 'none') return null;
  const i = methodInfo(method);
  return i.noBasis || i.wave ? '不是 DFT 泛函' : i.builtinDisp ? '已自带色散' : i.zero ? '没有 D3(BJ) 参数，需要色散时选 D3(零阻尼)' : /^b2plyp$/i.test(i.method) ? 'Gaussian 没有它的 D3 参数，需要色散时改用 B2PLYPD3' : 'Gaussian 没有它的 D3 参数';
}
// 路由行里的“方法/基组”词：不需要基组的方法只写方法名
export function methodBasisToken(method, basis) {
  const m = String(method || '').trim(), b = String(basis || '').trim();
  if (!m) return b ? `/${b}` : '';
  return methodInfo(m).noBasis || !b ? m : `${m}/${b}`;
}
// 路由行的某个词是不是“不需要基组的方法”（PM6、CBS-QB3…）
export const isNoBasisMethodToken = (tok) => methodInfo(String(tok || '').replace(/^#[pnt]?/i, '')).noBasis;

// ---------- VASP ----------
// 泛函 → INCAR 标签（null 表示删除该标签）；note 会写进 INCAR 注释
// d3：VASP 内置了 D3 阻尼参数（vasp.at/wiki/DFT-D3）；scf：势不能只由电荷密度重建，DOS / 能带要自洽计算，不能用 ICHARG = 11
export const VASP_FUNCTIONALS = {
  PE: { label: 'PBE', group: 'GGA', d: '最常用', d3: true, tags: { GGA: 'PE' } },
  PS: { label: 'PBEsol', group: 'GGA', d: '固体晶格常数更准', d3: true, tags: { GGA: 'PS' } },
  RP: { label: 'RPBE', group: 'GGA', d: '表面吸附能常用', d3: true, tags: { GGA: 'RP' } },
  RE: { label: 'revPBE', group: 'GGA', d: '', d3: true, tags: { GGA: 'RE' } },
  PW91: { label: 'PW91', group: 'GGA', d: '', tags: { GGA: '91' } },     // 键不用 '91'：数字键会被 JS 排到最前
  AM: { label: 'AM05', group: 'GGA', d: '', tags: { GGA: 'AM' } },
  SCAN: { label: 'SCAN', group: 'meta-GGA', d3: true, scf: true, d: 'VASP ≥ 5.4.4；POTCAR 需含动能密度（PBE.54 等）', tags: { GGA: null, METAGGA: 'SCAN', LASPH: '.TRUE.' }, note: 'SCAN: VASP >= 5.4.4, start from a PBE WAVECAR if SCF is slow' },
  R2SCAN: { label: 'r2SCAN', group: 'meta-GGA', scf: true, d: 'VASP ≥ 6.2；比 SCAN 更稳定', tags: { GGA: null, METAGGA: 'R2SCAN', LASPH: '.TRUE.' }, note: 'r2SCAN: VASP >= 6.2' },
  SCANRVV10: { label: 'SCAN+rVV10', group: 'meta-GGA + 非局域 vdW', scf: true, d: 'SCAN 加 rVV10 色散（不要再加 IVDW）', tags: { GGA: null, METAGGA: 'SCAN', LASPH: '.TRUE.', LUSE_VDW: '.TRUE.', BPARAM: 15.7 }, vdw: true, note: 'SCAN+rVV10: needs vdw_kernel.bindat for VASP 5' },
  HSE06: { label: 'HSE06', group: '杂化', scf: true, d: '带隙较准；计算量约为 PBE 的数十倍，建议先用 PBE 的 WAVECAR', tags: { GGA: 'PE', LHFCALC: '.TRUE.', HFSCREEN: 0.2, ALGO: 'Damped', TIME: 0.4 }, hybrid: true, note: 'HSE06 hybrid: expensive; restart from a converged PBE WAVECAR' },
  PBE0: { label: 'PBE0', group: '杂化', d3: true, scf: true, d: '25% HF 交换，计算量大', tags: { GGA: 'PE', LHFCALC: '.TRUE.', HFSCREEN: null, ALGO: 'Damped', TIME: 0.4 }, hybrid: true, note: 'PBE0 hybrid: expensive; restart from a converged PBE WAVECAR' },
  OPTB86B: { label: 'optB86b-vdW', group: '非局域 vdW 泛函', d: '层状材料、吸附常用（不要再加 IVDW）', tags: { GGA: 'MK', PARAM1: 0.1234, PARAM2: 1.0, LUSE_VDW: '.TRUE.', AGGAC: 0.0, LASPH: '.TRUE.' }, vdw: true, note: 'optB86b-vdW: needs vdw_kernel.bindat for VASP 5' },
  OPTB88: { label: 'optB88-vdW', group: '非局域 vdW 泛函', d: '（不要再加 IVDW）', tags: { GGA: 'BO', PARAM1: 0.1833333333, PARAM2: 0.22, LUSE_VDW: '.TRUE.', AGGAC: 0.0, LASPH: '.TRUE.' }, vdw: true, note: 'optB88-vdW: needs vdw_kernel.bindat for VASP 5' },
  VDWDF2: { label: 'vdW-DF2', group: '非局域 vdW 泛函', d: '（不要再加 IVDW）', tags: { GGA: 'ML', LUSE_VDW: '.TRUE.', ZAB_VDW: -1.8867, AGGAC: 0.0, LASPH: '.TRUE.' }, vdw: true, note: 'vdW-DF2: needs vdw_kernel.bindat for VASP 5' },
};
// 所有泛函可能写到的标签：换泛函时先清掉，避免残留（如从 HSE06 换回 PBE 时去掉 LHFCALC）
export const VASP_FUNCTIONAL_TAGS = [...new Set(Object.values(VASP_FUNCTIONALS).flatMap(f => Object.keys(f.tags)))].filter(k => k !== 'ALGO' && k !== 'LASPH');
export const vaspFunctionalOptions = () => Object.entries(VASP_FUNCTIONALS).map(([k, f]) => [k, `${f.label}（${f.group}${f.d ? '，' + f.d : ''}）`]);
// 从 INCAR 标签认出泛函（参数面板显示用）；认不出的组合返回 null，只有 GGA 时返回其值
export function vaspFunctionalOf(tags = {}) {
  const norm = (v) => { const t = String(v ?? '').trim().toUpperCase(); const b = t.match(/^\.?(TRUE|FALSE|T|F)\.?$/); return b ? (b[1][0] === 'T' ? '.TRUE.' : '.FALSE.') : t; };
  const same = (a, b) => { const x = norm(a), y = norm(b); return x === y || (x !== '' && y !== '' && !isNaN(+x) && !isNaN(+y) && Math.abs(+x - +y) < 1e-4); };
  const has = (k) => norm(tags[k]) !== '';
  const special = has('LHFCALC') || has('METAGGA') || has('LUSE_VDW');
  // 先比标签多的（杂化、非局域 vdW、meta-GGA），再比只有 GGA 的
  const order = Object.entries(VASP_FUNCTIONALS).sort((a, b) => Object.keys(b[1].tags).length - Object.keys(a[1].tags).length);
  for (const [k, f] of order) {
    const ok = Object.entries(f.tags).every(([tk, tv]) => ['ALGO', 'TIME', 'LASPH'].includes(tk) || (tv == null ? !has(tk) : same(tags[tk], tv)));
    if (ok && (Object.keys(f.tags).length > 1 || !special)) return k;
  }
  return special ? null : has('GGA') ? norm(tags.GGA) : 'PE';
}
// AI 工具说明用：键（写进 gga 参数的值）与名称
export const VASP_FUNCTIONAL_HELP = () => Object.entries(VASP_FUNCTIONALS).map(([k, f]) => `${k}(${f.label})`).join(' / ');
export const VASP_IVDW = [[0, '不加'], [1, 'DFT-D2'], [11, 'DFT-D3(零阻尼)'], [12, 'DFT-D3(BJ)'], [13, 'DFT-D4（VASP ≥ 6.2）'], [20, 'TS'], [21, 'TS + 迭代 Hirshfeld'], [202, 'MBD（多体色散）'], [4, 'dDsC']];
export const VASP_IVDW_LABEL = Object.fromEntries(VASP_IVDW.map(([k, l]) => [k, l]));

// ---------- xTB / CREST：ALPB / GBSA 隐式溶剂（xtb 关键词） ----------
export const XTB_SOLVENTS = [
  ['water', '水'], ['methanol', '甲醇'], ['acetonitrile', '乙腈'], ['dmso', '二甲亚砜'], ['dmf', 'N,N-二甲基甲酰胺'], ['thf', '四氢呋喃'], ['ch2cl2', '二氯甲烷'], ['chcl3', '氯仿'],
  ['acetone', '丙酮'], ['toluene', '甲苯'], ['benzene', '苯'], ['ether', '乙醚'], ['ethylacetate', '乙酸乙酯'], ['dioxane', '1,4-二氧六环'], ['hexane', '正己烷'], ['hexadecane', '正十六烷'],
  ['octanol', '正辛醇'], ['woctanol', '湿正辛醇'], ['aniline', '苯胺'], ['benzaldehyde', '苯甲醛'], ['cs2', '二硫化碳'], ['furane', '呋喃'], ['nitromethane', '硝基甲烷'], ['phenol', '苯酚'],
];
