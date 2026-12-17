// 统一的输出识别与分析入口（结构化摘要 + 可绘图的数据）
import { summarizeGaussianLog, validateGaussianInput } from './gaussian.js';
import { summarizeVasp, parseDOSCAR, validateVaspInputs, parseOSZICAR } from './vasp.js';
import { summarizeXtb } from './xtb.js';
import { summarizeMultiwfn } from './multiwfn.js';
import { parseStructure, detectFormat, formula } from './structure.js';
// Windows 上换行可能是 CRLF（\r\n）：解析前统一成 \n
const toLF = (t) => String(t ?? '').replace(/\r\n?/g, '\n');

export function detectKind(name = '', text = '') {
  text = toLF(text);
  const base = name.split(/[\\/]/).pop();
  const head = text.slice(0, 20000);
  if (/^(INCAR)$/i.test(base)) return 'incar';
  if (/^(KPOINTS)$/i.test(base)) return 'kpoints';
  if (/^(POSCAR|CONTCAR)/i.test(base) || /\.vasp$/i.test(base)) return 'poscar';
  if (/^POTCAR/i.test(base)) return 'potcar';
  if (/^OUTCAR/i.test(base)) return 'outcar';
  if (/^OSZICAR/i.test(base)) return 'oszicar';
  if (/^DOSCAR/i.test(base)) return 'doscar';
  if (/^vasp\.out$/i.test(base)) return 'vasp-stdout';
  if (/\.(gjf|com)$/i.test(base)) return 'gjf';
  if (/\.(xyz)$/i.test(base)) return 'xyz';
  if (/\.cif$/i.test(base)) return 'cif';
  if (/\.(fchk|chk|wfn|wfx|molden|cub|cube)$/i.test(base)) return 'binaryish';
  if (/mwfn_cmds\.txt$/i.test(base)) return 'multiwfn-cmds';
  if (/^crest\.out$/i.test(base)) return 'crest-out';
  if (/^xtb\.out$/i.test(base)) return 'xtb-out';
  if (/^multiwfn\.out$/i.test(base)) return 'multiwfn-out';
  if (/Gaussian, Inc\.|Entering Gaussian System|Entering Link 1/.test(head)) return 'gaussian-log';
  // CREST 的输出头部也会出现 xTB 字样，必须先判断 CREST
  if (/C R E S T|CREST version|crest version|Conformer-Rotamer Ensemble/i.test(head) || /CREST terminated normally|CREST runtime/i.test(text.slice(-4000))) return 'crest-out';
  if (/x T B|xtb version|\|\s+x T B\s+\|/i.test(head)) return 'xtb-out';
  if (/Multiwfn|Multifunctional Wavefunction analyzer/i.test(head)) return 'multiwfn-out';
  if (/vasp\.\d+\.\d+/.test(head) && /POTCAR:/.test(head)) return 'outcar';
  if (/^\s*\d+\s+F=\s*-?[\d.E+-]+\s+E0=/m.test(head) || /^\s*\d+\s+T=\s+[\d.]+\s+E=/m.test(head)) return 'oszicar';
  if (/\.sh$|\.slurm$|\.pbs$|\.lsf$/i.test(base)) return 'script';
  if (/^(slurm-\d+\.out|.*-\d+\.(out|err))$/.test(base)) return 'scheduler-log';
  return detectFormat(name, text) || 'text';
}

export const STRUCTURE_KINDS = new Set(['xyz', 'gjf', 'poscar', 'cif', 'gaussian-log']);

export function analyzeFile(name, text, siblings = {}) {
  text = toLF(text);
  const kind = detectKind(name, text);
  const res = { kind, name, summary: '', issues: [], charts: [], structure: null };
  try {
    switch (kind) {
      case 'gaussian-log': {
        const s = summarizeGaussianLog(text);
        res.summary = s.text; res.issues = s.issues; res.parsed = s.parsed;
        if (s.parsed.scf.length > 1) res.charts.push({ title: 'SCF 能量随优化步变化', xlabel: '步数', ylabel: 'E / Hartree', y: s.parsed.scf });
        if (s.parsed.optSteps.length > 1) res.charts.push({ title: '最大受力', xlabel: '优化步', ylabel: 'Hartree/Bohr', y: s.parsed.optSteps.map(x => x.maxF), log: true });
        if (s.parsed.freqs.length && s.parsed.ir.length === s.parsed.freqs.length) res.charts.push({ title: `IR 光谱（${s.parsed.freqs.length} 个振动模式，高斯展宽）`, xlabel: '波数 / cm⁻¹', ylabel: 'IR 强度 / km·mol⁻¹', sticks: s.parsed.freqs.map((f, i) => [f, s.parsed.ir[i]]) });
        if (s.parsed.excited.length) res.charts.push({ title: '激发态（棒状谱）', xlabel: 'λ / nm', ylabel: '振子强度 f', sticks: s.parsed.excited.map(e => [e.nm, e.f]) });
        try { res.structure = parseStructure(name, text); } catch { /* 无结构 */ }
        break;
      }
      case 'outcar': case 'vasp-stdout': case 'oszicar': {
        const files = { outcar: kind === 'outcar' ? text : siblings.OUTCAR || '', oszicar: kind === 'oszicar' ? text : siblings.OSZICAR || '',
          stdout: kind === 'vasp-stdout' ? text : siblings['vasp.out'] || '', incar: siblings.INCAR || '', poscar: siblings.POSCAR || siblings.CONTCAR || '' };
        const s = summarizeVasp(files);
        res.summary = s.text; res.issues = s.issues; res.vib = s.outcar?.vib || null;
        if (s.oszicar?.steps.length > 1) res.charts.push({ title: '离子步能量 E0', xlabel: '离子步', ylabel: 'E0 / eV', y: s.oszicar.steps.map(x => x.E0) });
        if (s.oszicar?.md.length > 1) {
          res.charts.push({ title: 'AIMD 温度', xlabel: 'MD 步', ylabel: 'T / K', y: s.oszicar.md.map(x => x.T) });
          res.charts.push({ title: 'AIMD 势能 E0', xlabel: 'MD 步', ylabel: 'E0 / eV', y: s.oszicar.md.map(x => x.E0) });
        }
        if (s.outcar?.maxForce.length > 1) res.charts.push({ title: '最大受力', xlabel: '离子步', ylabel: 'eV/Å', y: s.outcar.maxForce, log: true });
        break;
      }
      case 'doscar': {
        const d = parseDOSCAR(text);
        res.summary = `DOSCAR：${d.energy.length} 个能量点，费米能级 ${d.efermi} eV（图中已平移到 0）`;
        res.charts.push({ title: '总态密度（E−E_F）', xlabel: 'E − E_F / eV', ylabel: 'DOS', x: d.energy, y: d.dosUp, y2: d.dosDown });
        break;
      }
      case 'xtb-out': case 'crest-out': {
        const s = summarizeXtb(text, { energies: siblings['crest.energies'] || '', conformers: siblings['crest_conformers.xyz'] || '', crest: kind === 'crest-out' });
        res.summary = s.text; res.issues = s.issues || []; res.parsed = s.parsed;
        if (s.parsed?.best) res.structure = s.parsed.best;
        else if (kind === 'xtb-out' && siblings['xtbopt.xyz']) { try { res.structure = parseStructure('xtbopt.xyz', siblings['xtbopt.xyz']); } catch { /* */ } }
        if (s.parsed?.energies?.length) res.charts.push({ title: 'CREST 构象相对能量', xlabel: '构象序号', ylabel: 'ΔE / kcal·mol⁻¹', y: s.parsed.energies.map(e => e.rel), bars: true });
        if (s.parsed?.groups?.length > 1) res.charts.push({ title: '构象 Boltzmann 占比（' + (s.parsed.temperature || 298.15) + ' K）', xlabel: '构象', ylabel: '占比 / %', y: s.parsed.groups.map(g => +(g.pop * 100).toFixed(2)), bars: true, labels: s.parsed.groups.map(g => '#' + g.conf) });
        if (kind === 'crest-out' && s.parsed?.qcg) { for (const n of ['ensemble/crest_best.xyz', 'grow/cluster.xyz']) if (!res.structure && siblings[n]) { try { res.structure = parseStructure('cluster.xyz', siblings[n]); } catch { /* */ } } }
        if (kind === 'crest-out' && !res.structure && siblings['crest_best.xyz']) { try { res.structure = parseStructure('crest_best.xyz', siblings['crest_best.xyz']); } catch { /* */ } }
        break;
      }
      case 'multiwfn-out': {
        const s = summarizeMultiwfn(text);
        res.summary = s.text; res.parsed = s.parsed;
        if (s.parsed.charges.length) res.charts.push({ title: '原子电荷', xlabel: '原子序号', ylabel: 'q / e', y: s.parsed.charges.map(c => c.q), bars: true,
          labels: s.parsed.charges.map(c => c.idx + c.el) });
        break;
      }
      case 'gjf': {
        res.issues = validateGaussianInput(text).map(i => ({ level: i.level, title: i.msg, fix: i.fix || '' }));
        res.structure = parseStructure(name, text);
        res.summary = `Gaussian 输入：${formula(res.structure)}，${res.structure.atoms.length} 个原子`;
        break;
      }
      case 'incar': case 'kpoints': case 'poscar': {
        const files = { INCAR: siblings.INCAR, KPOINTS: siblings.KPOINTS, POSCAR: siblings.POSCAR };
        files[kind.toUpperCase()] = text;
        res.issues = validateVaspInputs(files).map(i => ({ level: i.level, title: `${i.file ? i.file + '：' : ''}${i.msg}`, fix: i.fix || '' }));
        if (kind === 'poscar') { res.structure = parseStructure(name, text); res.summary = `POSCAR：${formula(res.structure, false)}，${res.structure.atoms.length} 个原子`; }
        else res.summary = `${kind.toUpperCase()} 校验完成（${res.issues.length} 条提示）`;
        break;
      }
      case 'xyz': case 'cif': {
        res.structure = parseStructure(name, text);
        res.summary = `${formula(res.structure)}，${res.structure.atoms.length} 个原子${res.structure.lattice ? '，含晶胞' : ''}`;
        break;
      }
      case 'potcar':
        res.summary = 'POTCAR 受 VASP 许可保护：本软件不读取、不显示、不发送其内容。';
        break;
      case 'scheduler-log': {
        const m = text.match(/QF_DONE\s+(\d+)/);
        res.summary = m ? `作业脚本已执行完毕，退出码 ${m[1]}` : '调度器输出（作业可能仍在运行或异常退出）';
        if (/CANCELLED|DUE TO TIME LIMIT/i.test(text)) res.issues.push({ level: 'error', title: '作业被取消或超时', fix: '增加 walltime，或从中间结果续算' });
        if (/oom-kill|Out Of Memory|exceeded memory/i.test(text)) res.issues.push({ level: 'error', title: '内存超限被杀', fix: '增加内存申请或减小计算规模' });
        if (/command not found/i.test(text)) res.issues.push({ level: 'error', title: '程序找不到（command not found）', fix: '在“设置 → 集群”里检查 module load 与可执行文件名' });
        break;
      }
      default: res.summary = '';
    }
  } catch (e) {
    res.summary = '分析失败：' + e.message;
    res.issues.push({ level: 'error', title: '分析失败', fix: e.message });
  }
  try { Object.assign(res, headline(res, text)); } catch { res.label = res.label || kind; res.metrics = res.metrics || []; }
  return res;
}

// 结果页头部：软件/类型标签、整体状态（ok / warn / error / run）、关键指标卡片
const KIND_LABEL = { 'gaussian-log': 'Gaussian 输出', outcar: 'VASP OUTCAR', oszicar: 'VASP OSZICAR', 'vasp-stdout': 'VASP 标准输出', doscar: 'VASP 态密度',
  'xtb-out': 'xTB 输出', 'crest-out': 'CREST 构象搜索', 'multiwfn-out': 'Multiwfn 波函数分析', gjf: 'Gaussian 输入', incar: 'VASP INCAR', kpoints: 'VASP KPOINTS',
  poscar: 'VASP 结构', xyz: 'XYZ 结构', cif: 'CIF 晶体', potcar: 'POTCAR', 'scheduler-log': '调度器输出' };
const SW_OF = { 'gaussian-log': 'gaussian', gjf: 'gaussian', outcar: 'vasp', oszicar: 'vasp', 'vasp-stdout': 'vasp', doscar: 'vasp', incar: 'vasp', kpoints: 'vasp', poscar: 'vasp',
  'xtb-out': 'xtb', 'crest-out': 'xtb', 'multiwfn-out': 'multiwfn' };
export function headline(res, text = '') {
  const M = [];
  const add = (label, value, unit = '', tone = '') => { if (value != null && value !== '' && !(typeof value === 'number' && !Number.isFinite(value))) M.push({ label, value: String(value), unit, tone }); };
  const errs = (res.issues || []).filter(i => i.level === 'error').length, warns = (res.issues || []).filter(i => i.level === 'warning').length;
  let status = { tone: errs ? 'error' : warns ? 'warn' : 'ok', text: errs ? `${errs} 个错误` : warns ? `${warns} 条提醒` : '未发现问题' };
  const p = res.parsed;
  if (res.kind === 'gaussian-log' && p) {
    status = p.error ? { tone: 'error', text: '出错终止 ' + (p.error.link || '') } : p.normal ? { tone: errs ? 'error' : warns ? 'warn' : 'ok', text: '正常结束' + (p.normal > 1 ? `（${p.normal} 段）` : '') } : { tone: 'run', text: '运行中或被中断' };
    if (p.total) add(p.total.label + ' 总能量', p.total.value.toFixed(6), 'Eh'); else add('最终 SCF 能量', p.scfEnergy?.toFixed(6), 'Eh');
    if (p.optSteps?.length) add('几何优化', `${p.optSteps.length} 步`, p.converged ? '已收敛' : '未收敛', p.converged ? 'ok' : 'warn');
    if (p.freqs?.length) add('虚频', p.nImag, `最低 ${Math.min(...p.freqs).toFixed(0)} cm⁻¹`, p.nImag ? 'warn' : 'ok');
    if (p.thermo?.g != null) add('吉布斯自由能 G', p.thermo.g.toFixed(6), 'Eh');
    if (p.excited?.length) add('第一激发态', p.excited[0].eV.toFixed(2), `eV · ${p.excited[0].nm.toFixed(0)} nm`);
    const r = (p.route || '').match(/^#\w?\s*(.*)$/i); if (r) res.route = p.route;
  } else if (['outcar', 'oszicar', 'vasp-stdout'].includes(res.kind)) {
    const fin = /General timing and accounting|reached required accuracy/.test(text);
    const e = (text.match(/free {2}energy {3}TOTEN\s*=\s*(-?[\d.]+)/g) || []).pop()?.match(/(-?[\d.]+)$/)?.[1] ?? (text.match(/E0=\s*(-?[\d.E+-]+)/g) || []).pop()?.match(/(-?[\d.E+-]+)$/)?.[1];
    const e0 = (text.match(/energy\(sigma->0\)\s*=\s*-?[\d.]+/g) || []).pop()?.match(/(-?[\d.]+)$/)?.[1];
    if (e0 != null) add('能量 E0（σ→0）', (+e0).toFixed(5), 'eV'); else if (e != null) add('最终能量', (+e).toFixed(5), 'eV');
    if (res.vib) { add('虚频', res.vib.nImag, `共 ${res.vib.freqs.length} 个频率`, res.vib.nImag ? 'warn' : 'ok'); add('零点能', res.vib.zpe.toFixed(4), 'eV'); }
    const n = (text.match(/^\s*\d+\s+F=/gm) || []).length; if (n) add('离子步', n);
    if (/reached required accuracy/.test(text)) add('离子弛豫', '已收敛', '', 'ok');
    if (res.kind === 'outcar') status = errs ? { tone: 'error', text: `${errs} 个错误` } : fin ? { tone: warns ? 'warn' : 'ok', text: '已结束' } : { tone: 'run', text: '运行中或被中断' };
  } else if (res.kind === 'xtb-out' || res.kind === 'crest-out') {
    const ok = /normal termination|CREST terminated normally|finished run/i.test(text) || (res.kind === 'crest-out' && p?.normal);
    status = ok ? { tone: errs ? 'error' : 'ok', text: '正常结束' } : { tone: errs ? 'error' : 'run', text: errs ? `${errs} 个错误` : '运行中或未正常结束' };
    const e = (text.match(/TOTAL ENERGY\s+(-?[\d.]+)\s+Eh/g) || []).pop()?.match(/(-?[\d.]+)\s+Eh/)?.[1]; if (e) add('总能量', (+e).toFixed(6), 'Eh');
    const g = (text.match(/HOMO-LUMO GAP\s+(-?[\d.]+)\s+eV/g) || []).pop()?.match(/(-?[\d.]+)\s+eV/)?.[1]; if (g) add('HOMO–LUMO 能隙', (+g).toFixed(3), 'eV');
    if (res.kind === 'crest-out' && p?.qcg) { add('显式溶剂分子', p.qcg.nsolv ?? '—', p.qcg.grown ? '个（已长成团簇）' : '个'); if (p.qcg.taken) add('系综团簇', p.qcg.taken, '个'); }
    if (p?.nConformers != null) add('唯一构象', p.nConformers);
    if (res.kind === 'crest-out' && p) { if (p.eLowest != null) add('最低能量', p.eLowest.toFixed(5), 'Eh'); if (p.popLowest != null) add('最低构象占比', p.popLowest.toFixed(1), '%'); if (p.freeEnergy != null) add('构象自由能 G_conf', p.freeEnergy.toFixed(3), 'kcal/mol'); if (p.runtimeSec != null) add('用时', p.runtimeSec >= 3600 ? (p.runtimeSec / 3600).toFixed(1) : (p.runtimeSec / 60).toFixed(1), p.runtimeSec >= 3600 ? 'h' : 'min'); }
  } else if (res.kind === 'multiwfn-out' && p) {
    status = p.errors?.length ? { tone: 'error', text: '运行出错' } : p.normal ? { tone: 'ok', text: '已完成' } : { tone: 'warn', text: '未识别到正常结束' };
    if (p.charges?.length) { add('原子电荷', p.charges.length, '个原子'); add('电荷总和', p.charges.reduce((s, c) => s + c.q, 0).toFixed(3), 'e'); }
    if (p.bondOrders?.length) add('键级', p.bondOrders.filter(x => x.bo > 0.1).length, '条 > 0.1');
    if (p.surface?.minESP != null) add('ESP 极值', `${p.surface.minESP} / ${p.surface.maxESP}`, 'kcal/mol');
  }
  if (res.structure?.atoms?.length) add('原子数', res.structure.atoms.length, res.structure.lattice ? '周期性' : '分子');
  return { label: res.kind === 'crest-out' && p?.qcg ? 'CREST QCG 显式溶剂团簇' : KIND_LABEL[res.kind] || '文件', software: SW_OF[res.kind] || null, status, metrics: M.slice(0, 6) };
}
export { parseOSZICAR };
