// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');
// Multiwfn：分析配方（命令序列）、作业生成、结果解析
// Multiwfn 是交互式菜单程序，这里用"输入重定向"批量运行。菜单编号随版本可能变化：
// verified=true 的配方是社区最常用的写法；其他配方请先在终端里交互运行一次核对编号，再保存为自定义配方。
export const RECIPES = {
  hirshfeld: { label: 'Hirshfeld 电荷', input: 'fchk', seq: ['7', '1', '1', 'n', '0', 'q'], verified: true, parse: 'charges' },
  adch: { label: 'ADCH 电荷（推荐）', input: 'fchk', seq: ['7', '11', '1', 'n', '0', 'q'], verified: true, parse: 'charges' },
  cm5: { label: 'CM5 电荷', input: 'fchk', seq: ['7', '16', '1', 'n', '0', 'q'], verified: true, parse: 'charges' },
  chelpg: { label: 'CHELPG 静电势拟合电荷', input: 'fchk', seq: ['7', '12', '1', 'n', '0', 'q'], verified: true, parse: 'charges' },
  mk: { label: 'Merz-Kollman 静电势拟合电荷', input: 'fchk', seq: ['7', '13', '1', 'n', '0', 'q'], verified: true, parse: 'charges' },
  mayer: { label: 'Mayer 键级', input: 'fchk', seq: ['9', '1', 'n', '0', 'q'], verified: true, parse: 'bondorder' },
  homo_cube: { label: 'HOMO 轨道 cube 文件', input: 'fchk', seq: ['5', '4', 'h', '2', '2', '0', 'q'], verified: false, parse: 'files', outputs: ['MOvalue.cub'] },
  lumo_cube: { label: 'LUMO 轨道 cube 文件', input: 'fchk', seq: ['5', '4', 'l', '2', '2', '0', 'q'], verified: false, parse: 'files', outputs: ['MOvalue.cub'] },
  elf_cube: { label: 'ELF 格点（cube）', input: 'fchk', seq: ['5', '9', '2', '2', '0', 'q'], verified: false, parse: 'files', outputs: ['ELF.cub'] },
  esp_surface: { label: '分子表面静电势定量分析', input: 'fchk', seq: ['12', '0', '-1', '-1', 'q'], verified: false, parse: 'surface' },
  uvvis: { label: 'UV-Vis 光谱（读 TD 日志）', input: 'log', seq: ['11', '3', '2', '0', '0', 'q'], verified: false, parse: 'files', outputs: ['spectrum_curve.txt', 'spectrum_line.txt'] },
  custom: { label: '自定义命令序列', input: 'fchk', seq: [], verified: false, parse: 'raw' },
};

export function buildMultiwfnJob({ recipe = 'adch', wavefunction = 'job.fchk', customSeq = null, nthreads = 8, fromChk = null } = {}) {
  const r = RECIPES[recipe] || RECIPES.custom;
  const seq = customSeq && customSeq.length ? customSeq : r.seq;
  if (!seq.length) throw new Error('自定义配方需要提供命令序列');
  const cmdFile = 'mwfn_cmds.txt';
  const files = { [cmdFile]: seq.join('\n') + '\n' };
  const pre = [];
  if (fromChk) pre.push(`formchk ${fromChk} ${wavefunction}`);
  const command = `Multiwfn ${wavefunction} -nt ${nthreads} < ${cmdFile} > multiwfn.out 2>&1`;
  const notes = [];
  if (!r.verified) notes.push('该配方的菜单编号未在所有 Multiwfn 版本上核对，首次使用请先在终端交互运行一次确认。');
  if (r.input === 'log') notes.push('该分析读取 Gaussian 日志（.log/.out），请把 wavefunction 设为日志文件名。');
  return { files, command, pre, log: 'multiwfn.out', recipe: r, notes };
}

export function parseMultiwfnOutput(text) {
  text = toLF(text);
  const r = { charges: [], bondOrders: [], errors: [], warnings: [], surface: {}, normal: true };
  // 通用电荷行：" Atom    1(C )   Hirshfeld charge:   -0.123456" / " Atom    1(C ):   -0.1234" / "Corrected charge"
  const byAtom = new Map();
  for (const m of text.matchAll(/Atom\s+(\d+)\s*\(\s*([A-Za-z]{1,2})\s*\)[^:\n]*:\s*(-?\d+\.\d+)/g)) byAtom.set(+m[1], { idx: +m[1], el: m[2], q: +m[3] });
  r.charges = [...byAtom.values()].sort((a, b) => a.idx - b.idx);
  for (const m of text.matchAll(/#\s*\d+\s*:\s*(\d+)\s*\(\s*([A-Za-z]{1,2})\s*\)\s+(\d+)\s*\(\s*([A-Za-z]{1,2})\s*\)\s+(-?\d+\.\d+)/g))
    r.bondOrders.push({ i: +m[1], ei: m[2], j: +m[3], ej: m[4], bo: +m[5] });
  const sm = (re) => { const m = text.match(re); return m ? +m[1] : null; };
  r.surface = {
    minESP: sm(/Minimal value:\s*(-?[\d.]+)\s*kcal\/mol/), maxESP: sm(/Maximal value:\s*(-?[\d.]+)\s*kcal\/mol/),
    area: sm(/Overall surface area:\s*[\d.]+\s*Bohr\^2\s*\(\s*([\d.]+)\s*Angstrom\^2/), volume: sm(/Volume:\s*[\d.]+\s*Bohr\^3\s*\(\s*([\d.]+)\s*Angstrom\^3/),
  };
  for (const m of text.matchAll(/(Error|ERROR)[:!]?\s*(.*)/g)) r.errors.push(m[2].trim());
  for (const m of text.matchAll(/Warning[:!]?\s*(.*)/gi)) r.warnings.push(m[1].trim());
  if (/forrtl: severe|Segmentation fault|Program received signal/i.test(text)) { r.normal = false; r.errors.push('Multiwfn 异常退出（可能是菜单编号与版本不符导致读入错误）'); }
  if (/Input file .*not found|cannot find|Unable to open/i.test(text)) { r.normal = false; r.errors.push('找不到波函数文件'); }
  return r;
}
export function summarizeMultiwfn(text) {
  const p = parseMultiwfnOutput(text);
  const L = [];
  if (p.charges.length) {
    L.push(`原子电荷（${p.charges.length} 个原子）：`);
    for (const c of p.charges.slice(0, 30)) L.push(`  ${String(c.idx).padStart(3)} ${c.el.padEnd(2)} ${c.q >= 0 ? ' ' : ''}${c.q.toFixed(4)}`);
    if (p.charges.length > 30) L.push('  …');
    L.push(`电荷总和：${p.charges.reduce((s, c) => s + c.q, 0).toFixed(4)}`);
  }
  if (p.bondOrders.length) {
    L.push(`键级（> 0.1，前 20 条）：`);
    for (const b of p.bondOrders.filter(x => x.bo > 0.1).slice(0, 20)) L.push(`  ${b.i}${b.ei}–${b.j}${b.ej}  ${b.bo.toFixed(3)}`);
  }
  if (p.surface.minESP != null) L.push(`表面静电势：最小 ${p.surface.minESP} / 最大 ${p.surface.maxESP} kcal/mol`);
  for (const e of p.errors.slice(0, 5)) L.push('✕ ' + e);
  if (!L.length) L.push(p.normal ? '已运行，没有找到可识别的数值结果，请直接查看 multiwfn.out' : 'Multiwfn 没有正常运行');
  return { text: L.join('\n'), parsed: p };
}
