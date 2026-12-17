// 元素数据：符号、原子序数、原子量、共价半径（Cordero 2008，Å）、VASP 推荐 POTCAR、默认初始磁矩
export const SYMBOLS = ('X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr ' +
  'Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu ' +
  'Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr ' +
  'Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og').split(' ');

const MASS = [0, 1.008, 4.0026, 6.94, 9.0122, 10.81, 12.011, 14.007, 15.999, 18.998, 20.180, 22.990, 24.305, 26.982,
  28.085, 30.974, 32.06, 35.45, 39.948, 39.098, 40.078, 44.956, 47.867, 50.942, 51.996, 54.938, 55.845, 58.933, 58.693,
  63.546, 65.38, 69.723, 72.630, 74.922, 78.971, 79.904, 83.798, 85.468, 87.62, 88.906, 91.224, 92.906, 95.95, 98,
  101.07, 102.91, 106.42, 107.87, 112.41, 114.82, 118.71, 121.76, 127.60, 126.90, 131.29, 132.91, 137.33, 138.91,
  140.12, 140.91, 144.24, 145, 150.36, 151.96, 157.25, 158.93, 162.50, 164.93, 167.26, 168.93, 173.05, 174.97, 178.49,
  180.95, 183.84, 186.21, 190.23, 192.22, 195.08, 196.97, 200.59, 204.38, 207.2, 208.98, 209, 210, 222, 223, 226, 227,
  232.04, 231.04, 238.03, 237, 244, 243, 247, 247, 251, 252, 257, 258, 259, 266, 267, 268, 269, 270, 269, 278, 281, 282,
  285, 286, 289, 290, 293, 294, 294];

const RCOV = [0, 0.31, 0.28, 1.28, 0.96, 0.84, 0.76, 0.71, 0.66, 0.57, 0.58, 1.66, 1.41, 1.21, 1.11, 1.07, 1.05, 1.02,
  1.06, 2.03, 1.76, 1.70, 1.60, 1.53, 1.39, 1.50, 1.42, 1.38, 1.24, 1.32, 1.22, 1.22, 1.20, 1.19, 1.20, 1.20, 1.16,
  2.20, 1.95, 1.90, 1.75, 1.64, 1.54, 1.47, 1.46, 1.42, 1.39, 1.45, 1.44, 1.42, 1.39, 1.39, 1.38, 1.39, 1.40, 2.44,
  2.15, 2.07, 2.04, 2.03, 2.01, 1.99, 1.98, 1.98, 1.96, 1.94, 1.92, 1.92, 1.89, 1.90, 1.87, 1.87, 1.75, 1.70, 1.62,
  1.51, 1.44, 1.41, 1.36, 1.36, 1.32, 1.45, 1.46, 1.48, 1.40, 1.50, 1.50, 2.60, 2.21, 2.15, 2.06, 2.00, 1.96, 1.90,
  1.87, 1.80, 1.69];

// VASP 官方推荐 PAW 势名称（仅为名称，不含任何 POTCAR 内容）；可在设置中逐个覆盖
export const VASP_RECOMMENDED_POTCAR = {
  H: 'H', He: 'He', Li: 'Li_sv', Be: 'Be', B: 'B', C: 'C', N: 'N', O: 'O', F: 'F', Ne: 'Ne', Na: 'Na_pv', Mg: 'Mg',
  Al: 'Al', Si: 'Si', P: 'P', S: 'S', Cl: 'Cl', Ar: 'Ar', K: 'K_sv', Ca: 'Ca_sv', Sc: 'Sc_sv', Ti: 'Ti_sv', V: 'V_sv',
  Cr: 'Cr_pv', Mn: 'Mn_pv', Fe: 'Fe', Co: 'Co', Ni: 'Ni', Cu: 'Cu', Zn: 'Zn', Ga: 'Ga_d', Ge: 'Ge_d', As: 'As',
  Se: 'Se', Br: 'Br', Kr: 'Kr', Rb: 'Rb_sv', Sr: 'Sr_sv', Y: 'Y_sv', Zr: 'Zr_sv', Nb: 'Nb_sv', Mo: 'Mo_sv',
  Tc: 'Tc_pv', Ru: 'Ru_pv', Rh: 'Rh_pv', Pd: 'Pd', Ag: 'Ag', Cd: 'Cd', In: 'In_d', Sn: 'Sn_d', Sb: 'Sb', Te: 'Te',
  I: 'I', Xe: 'Xe', Cs: 'Cs_sv', Ba: 'Ba_sv', La: 'La', Ce: 'Ce', Pr: 'Pr_3', Nd: 'Nd_3', Pm: 'Pm_3', Sm: 'Sm_3',
  Eu: 'Eu_2', Gd: 'Gd_3', Tb: 'Tb_3', Dy: 'Dy_3', Ho: 'Ho_3', Er: 'Er_3', Tm: 'Tm_3', Yb: 'Yb_2', Lu: 'Lu_3',
  Hf: 'Hf_pv', Ta: 'Ta_pv', W: 'W_sv', Re: 'Re', Os: 'Os', Ir: 'Ir', Pt: 'Pt', Au: 'Au', Hg: 'Hg', Tl: 'Tl_d',
  Pb: 'Pb_d', Bi: 'Bi_d', Po: 'Po_d', At: 'At_d', Rn: 'Rn', Fr: 'Fr_sv', Ra: 'Ra_sv', Ac: 'Ac', Th: 'Th', Pa: 'Pa',
  U: 'U', Np: 'Np', Pu: 'Pu', Am: 'Am', Cm: 'Cm',
};

// 可选的赝势推荐表（只列与上表不同的元素）。中途换赝势会让总能量不能比较，所以只提供选择、不自动切换
export const POTCAR_SETS = {
  2026: { Be: 'Be_sv', Mg: 'Mg_pv', Fe: 'Fe_pv', Co: 'Co_pv', Ni: 'Ni_pv', Cu: 'Cu_pv', Re: 'Re_pv', Os: 'Os_pv', Eu: 'Eu_3', Yb: 'Yb_3', At: 'At' },   // vasp.at/wiki/Choosing_pseudopotentials，2026-10
};

const MAGMOM_INIT = { Sc: 1, Ti: 2, V: 3, Cr: 4, Mn: 5, Fe: 4, Co: 3, Ni: 2, Cu: 1, Zn: 0 };

export function Z(sym) {
  const s = normalizeSymbol(sym);
  const i = SYMBOLS.indexOf(s);
  return i > 0 ? i : 0;
}
export function normalizeSymbol(sym) {
  if (sym == null) return '';
  let s = String(sym).trim();
  if (/^\d+$/.test(s)) return SYMBOLS[+s] || '';
  s = s.replace(/[^A-Za-z]/g, '');
  if (!s) return '';
  // 处理 "Fe1"、"FE"、"fe" 等写法
  const two = s.slice(0, 2), one = s.slice(0, 1);
  const cand2 = two.charAt(0).toUpperCase() + two.slice(1).toLowerCase();
  if (two.length === 2 && SYMBOLS.includes(cand2)) return cand2;
  const cand1 = one.toUpperCase();
  return SYMBOLS.includes(cand1) ? cand1 : cand2;
}
export const mass = (sym) => MASS[Z(sym)] || 0;
export const rcov = (sym) => RCOV[Z(sym)] || 1.6;
export const isTransitionMetal = (sym) => { const z = Z(sym); return (z >= 21 && z <= 30) || (z >= 39 && z <= 48) || (z >= 72 && z <= 80); };
export const isLanthanide = (sym) => { const z = Z(sym); return z >= 57 && z <= 71; };
export const isActinide = (sym) => { const z = Z(sym); return z >= 89 && z <= 103; };
export const isMetal = (sym) => {
  const z = Z(sym);
  const nonMetals = [1, 2, 5, 6, 7, 8, 9, 10, 14, 15, 16, 17, 18, 33, 34, 35, 36, 52, 53, 54, 85, 86];
  return z > 0 && !nonMetals.includes(z);
};
export function defaultMagmom(sym) {
  if (sym in MAGMOM_INIT) return MAGMOM_INIT[sym];
  const z = Z(sym);
  if (isLanthanide(sym)) return 7;
  if ((z >= 39 && z <= 48) || (z >= 72 && z <= 80)) return 1;
  return 0.6;
}
