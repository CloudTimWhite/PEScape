// 计算准备：把“结构 + 参数 + 集群配置”变成一个完整的计算文件夹（输入文件 + 作业脚本 + qf_calc.json）
// 向导与 AI 工具共用同一套逻辑，保证两条路径生成的文件一致、都经过校验。
import { buildGaussianInput, validateGaussianInput, JOB_TYPES } from '../../core/gaussian.js';
import { buildVaspInputs, validateVaspInputs, TASKS } from '../../core/vasp.js';
import { spinIssue } from '../../core/spin.js';
import { shellPath } from '../../core/shell.js';
import { potcarMap } from './state.js';
import { buildXtbJob, validateXtbOptions, XTB_MODES } from '../../core/xtb.js';
import { buildMultiwfnJob, RECIPES } from '../../core/multiwfn.js';
import { DEFAULT_PROFILE, gaussianScript, vaspScript, xtbScript, multiwfnScript } from '../../core/scheduler.js';
import { toAscii, safeFileName } from '../../core/ascii.js';
import { formula, cloneStructure, supercell, setVacuum, fixBottom, boxMolecule, placeAdsorbate } from '../../core/structure.js';

export const SOFTWARE = {
  gaussian: { label: 'Gaussian 16', desc: '分子体系：优化、频率、过渡态、激发态、NMR' },
  vasp: { label: 'VASP', desc: '周期性体系：表面、吸附、DOS/能带、AIMD' },
  xtb: { label: 'xTB / CREST', desc: '构象搜索、半经验预优化、快速 MD' },
  multiwfn: { label: 'Multiwfn', desc: '波函数分析：电荷、键级、轨道、静电势' },
};
// 旧版本默认的远程工作目录 ~/qforge 视为“未设置”：现在默认提交到站点的“登录后进入的目录”
export const mergeProfile = (p = {}) => { const m = { ...DEFAULT_PROFILE, ...p, modules: { ...DEFAULT_PROFILE.modules, ...(p.modules || {}) }, exe: { ...DEFAULT_PROFILE.exe, ...(p.exe || {}) } }; if (/^~\/qforge\/?$/.test(String(m.remoteRoot || '').trim())) m.remoteRoot = ''; return m; };
const safeName = (s) => safeFileName(s, 'job').slice(0, 40);
const memGBOf = (mem) => { const m = String(mem || '').match(/([\d.]+)\s*(GB|MB|GW|MW)?/i); if (!m) return null; const v = +m[1]; const u = (m[2] || 'GB').toUpperCase(); return u === 'MB' ? v / 1024 : u === 'GW' ? v * 8 : u === 'MW' ? v * 8 / 1024 : v; };

const fixedNote = (want, f) => `固定底部 ${f.fixedLayers} 层（${f.nFixed} 个原子）${f.fixedLayers > want ? `：填的是 ${want} 层，为了不把结构单元从中间切开，已补全到第 ${f.fixedLayers} 层` : ''}`;
// 从前一步的目录取文件（DOS / 能带要 CHGCAR，杂化泛函续算用 WAVECAR）：插在拼接 POTCAR 的那一行前面
export function copyFromStep(script, dir, files) {
  const d = shellPath(dir, '前一步目录');
  return script.replace(/^(\[ -s POTCAR \])/m, () => files.map(f => `[ -s ${f} ] || cp ${d}/${f} .`).join('\n') + '\n[ -s POTCAR ]');
}
// 结构里读到的无序 / 不完整提示：生成输入时一并列出，避免带着错误的结构提交
const structureIssues = (s) => (s?.disorder ? [{ level: 'error', msg: s.disorder, fix: '先按实际组成确定每个位点的元素（如用 VESTA 建有序超胞），再导入' }] : (s?.warnings || []).map(w => ({ level: 'warning', msg: w })));

// 结构预处理（向导“结构工具”与 AI 工具 transform_structure 共用）
export function transformStructure(s, ops = {}) {
  let r = cloneStructure(s); const notes = [];
  if (ops.box) { r = boxMolecule(r, +ops.box || 15); notes.push(`放入 ${+ops.box || 15} Å 立方盒子`); }
  if (ops.supercell) { const [a, b, c] = ops.supercell.map(Number); if (a * b * c > 1) { r = supercell(r, a, b, c); notes.push(`扩胞 ${a}×${b}×${c}`); } }
  if (ops.vacuum != null && ops.vacuum !== '' && r.lattice) { r = setVacuum(r, +ops.vacuum); notes.push(`真空层设为 ${ops.vacuum} Å`); }
  if (ops.adsorbate) { const pa = placeAdsorbate(r, ops.adsorbate, { atomIndex: ops.siteAtom ?? null, height: +ops.height || 2.0 }); r = pa.structure; notes.push(`放置吸附物 ${formula(ops.adsorbate)}（高度 ${ops.height || 2.0} Å）`); }
  if (ops.fixLayers > 0 && r.lattice) { const f = fixBottom(r, { layers: +ops.fixLayers }); r = f.structure; notes.push(fixedNote(+ops.fixLayers, f)); }
  for (const k of ['warnings', 'disorder']) if (s[k]) r[k] = s[k];          // 扩胞、加盒子后仍保留读取结构时的提示
  if (s.charge && !ops.supercell?.some(v => v > 1)) r.charge = s.charge;
  return { structure: r, notes };
}

export function prepareCalc(software, structure, opts = {}, profileIn = {}) {
  const profile = mergeProfile(profileIn);
  const name = safeName(opts.name || (structure ? formula(structure) + '_' + (opts.job || opts.task || opts.mode || opts.recipe || software) : software));
  const ai = !!opts.aiGenerated;
  let files = {}, meta = {}, issues = [];
  if (software === 'gaussian') {
    const base = safeName(opts.base === '@name' ? name : opts.base || 'job');
    const nproc = +opts.nproc || Math.min(profile.coresPerNode, 32);
    const mem = opts.mem || `${Math.max(2, Math.floor(Math.min(profile.memPerNodeGB * 0.75, nproc * 2)))}GB`;
    const text = buildGaussianInput(structure, { ...opts, nproc, mem, chk: base + '.chk', aiGenerated: ai });
    const script = gaussianScript(profile, { input: base + '.gjf', name, nproc, memGB: memGBOf(mem), walltime: opts.walltime });
    files = { [base + '.gjf']: text, 'job.sh': script };
    meta = { software, name, input: base + '.gjf', mainLog: base + '.log', outputs: [base + '.log', base + '.fchk', `${name}-*.out`, `${name}-*.err`], label: JOB_TYPES[opts.job]?.label };
    issues = validateGaussianInput(text, { nodeMemGB: profile.memPerNodeGB, coresPerNode: profile.coresPerNode }).map(i => ({ ...i, file: base + '.gjf' }));
    const si = spinIssue(structure, +opts.charge || 0, { chosen: !!+opts.multiplicity }); if (si) issues.unshift(si);
  } else if (software === 'vasp') {
    let s = structure;
    if (!s.lattice) { const b = transformStructure(s, { box: 15 }); s = b.structure; issues.push({ level: 'info', msg: '分子没有晶胞，已自动放入 15 Å 盒子（Γ 点计算）', file: 'POSCAR' }); }
    const r = buildVaspInputs(s, { ...opts, aiGenerated: ai, potcarRoot: profile.potcarRoot, potcarMap: opts.potcarMap || potcarMap() });
    const nodes = +opts.nodes || profile.nodes;
    let script = vaspScript(profile, { name, nodes, exe: opts.exe || r.executable, walltime: opts.walltime, potcarCmd: r.potcar.command });
    if (opts.chgcarFrom) script = copyFromStep(script, opts.chgcarFrom, [...('ICHARG' in r.incar.tags ? ['CHGCAR'] : []), ...('LHFCALC' in r.incar.tags ? ['WAVECAR'] : [])]);
    files = { ...r.files, 'job.sh': script };
    meta = { software, name, mainLog: 'OUTCAR', outputs: ['OUTCAR', 'OSZICAR', 'CONTCAR', 'vasp.out', 'vasprun.xml', 'DOSCAR', 'EIGENVAL', `${name}-*.out`, `${name}-*.err`],
      potcar: { order: r.order, names: r.potcar.names }, ...(r.charge ? { charge: r.charge } : {}), task: opts.task, label: TASKS[opts.task]?.label, kmesh: r.mesh, kspacing: r.kspacing };
    issues = issues.concat(r.notes.map(n => ({ ...n, prep: true })), validateVaspInputs(r.files, { cores: nodes * profile.coresPerNode, potcarNames: r.potcar.names }).filter(i => !r.notes.some(n => n.msg === i.msg)));
    if (r.fixInfo) issues.push({ level: 'info', msg: fixedNote(opts.fixLayers, r.fixInfo) + '（Selective dynamics）', file: 'POSCAR' });
    issues.push({ level: 'info', msg: `POTCAR 将在超算上拼接：${r.potcar.names.join(' + ')}（不经过本机和 AI）`, file: 'POTCAR' });
  } else if (software === 'xtb') {
    const nproc = +opts.nproc || Math.min(profile.coresPerNode, 16);
    const j = buildXtbJob(structure, { ...opts, nproc, ...(opts.base ? { input: safeName(opts.base === '@name' ? name : opts.base) + '.xyz' } : {}) });
    const crest = String(opts.mode || '').startsWith('crest');
    const script = xtbScript(profile, { name, command: j.command, env: j.env, nproc, walltime: opts.walltime, crest });
    files = { ...j.files, 'job.sh': script };
    if (ai) files[Object.keys(j.files)[0]] = files[Object.keys(j.files)[0]].replace(/^(\d+\n)(.*)$/m, (_m, n, c) => `${n}[AI-generated] ${toAscii(c)}`);
    meta = { software, name, mainLog: j.log, outputs: j.outputs, mode: opts.mode, label: XTB_MODES[opts.mode]?.label, uhf: j.uhf };
    issues = validateXtbOptions(structure, { ...opts, uhf: j.uhf, spinChosen: opts.uhf != null && opts.uhf !== '' });
  } else if (software === 'multiwfn') {
    const nproc = +opts.nproc || Math.min(profile.coresPerNode, 16);
    const j = buildMultiwfnJob({ recipe: opts.recipe || 'adch', wavefunction: opts.wavefunction || 'job.fchk', customSeq: opts.customSeq || null, nthreads: nproc, fromChk: opts.fromChk || null });
    const script = multiwfnScript(profile, { name, command: j.command, pre: j.pre, nproc, walltime: opts.walltime || '02:00:00' });
    files = { ...j.files, 'job.sh': script };
    if (ai) files['job.sh'] = files['job.sh'].replace('#!/bin/bash\n', '#!/bin/bash\n# [AI-generated] please review before submitting\n');
    meta = { software, name, mainLog: j.log, outputs: ['multiwfn.out', ...(j.recipe.outputs || [])], recipe: opts.recipe, label: j.recipe.label, wavefunction: opts.wavefunction || 'job.fchk', needs: [opts.fromChk || opts.wavefunction || 'job.fchk'] };
    issues = j.notes.map(n => ({ level: 'warning', msg: n }));
    if (!opts.wavefunction && !opts.fromChk) issues.push({ level: 'info', msg: '默认读取同目录的 job.fchk；如果放在 Gaussian 计算目录里，可直接接着跑' });
  } else throw new Error('不支持的软件：' + software);
  issues = [...structureIssues(structure), ...issues];
  if (ai) files['job.sh'] = files['job.sh'].includes('[AI-generated]') ? files['job.sh'] : files['job.sh'].replace('#!/bin/bash\n', '#!/bin/bash\n# [AI-generated] please review before submitting\n');
  // 作业脚本名可自定义（默认 job.sh）
  if (opts.scriptName === '@name') opts = { ...opts, scriptName: name + '.sh' };
  const scriptName = opts.scriptName && /^[A-Za-z0-9._-]+$/.test(opts.scriptName) ? (/\.(sh|slurm|pbs|lsf|bash)$/i.test(opts.scriptName) ? opts.scriptName : opts.scriptName + '.sh') : 'job.sh';
  if (scriptName !== 'job.sh') { files[scriptName] = files['job.sh']; delete files['job.sh']; }
  meta = { ...meta, script: scriptName, created: new Date().toISOString(), aiGenerated: ai, profile: profile.name, formula: structure ? formula(structure) : null, options: sanitize(opts) };
  files['qf_calc.json'] = JSON.stringify(meta, null, 2) + '\n';
  return { files, meta, issues, name };
}
function sanitize(o) { const r = {}; for (const [k, v] of Object.entries(o)) if (!['potcarMap', 'adsorbate', 'qcgSolventXyz'].includes(k) && (typeof v !== 'object' || v === null || Array.isArray(v))) r[k] = v; return r; }

// 根据文件夹内容推断软件类型（没有 qf_calc.json 的旧目录）
export function inferSoftware(names) {
  const n = new Set(names.map(x => x.toUpperCase()));
  if (n.has('INCAR') && n.has('POSCAR')) return 'vasp';
  if (names.some(x => /\.(gjf|com)$/i.test(x))) return 'gaussian';
  if (n.has('MWFN_CMDS.TXT')) return 'multiwfn';
  if (names.some(x => /\.xyz$/i.test(x))) return 'xtb';
  return null;
}
export { TASKS, JOB_TYPES, XTB_MODES, RECIPES };
