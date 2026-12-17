// 作业调度：Slurm / PBS / LSF 作业脚本生成与状态解析；各软件运行命令
import { shFile, JOB_ID } from './shell.js';

export const DEFAULT_PROFILE = {
  name: '默认集群', scheduler: 'slurm', partition: '', account: '', qos: '', nodes: 1, coresPerNode: 32, memPerNodeGB: 128,
  walltime: '24:00:00', extraDirectives: '', modules: { gaussian: 'module load gaussian/g16', vasp: 'module load vasp/6.4',
    xtb: 'module load xtb', crest: 'module load crest', multiwfn: 'module load multiwfn' },
  exe: { gaussian: 'g16', vasp_std: 'vasp_std', vasp_gam: 'vasp_gam', mpirun: 'mpirun', xtb: 'xtb', crest: 'crest', multiwfn: 'Multiwfn', formchk: 'formchk' },
  gaussScratch: '/tmp/$USER/g16', potcarRoot: '$HOME/potpaw_PBE', remoteRoot: '', setupLines: '',
};

// LSF 的 -W 只接受 [时:]分；Slurm 的 "1-12:00:00" 也要换算
export function toHM(wt) {
  const m = String(wt || '').match(/^(?:(\d+)-)?(\d+):(\d+)(?::\d+)?$/);
  if (!m) return String(wt || '24:00');
  return `${(+(m[1] || 0)) * 24 + +m[2]}:${m[3]}`;
}
// 只生成调度指令行（不含 #!/bin/bash 与环境初始化），向导与“按集群重写资源指令”共用
export function directives(profile, { name = 'qf', nodes, ntasks, cpus = 1, walltime, memGB, queue } = {}) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  const N = nodes ?? p.nodes;
  const wt = walltime || p.walltime;
  const safe = String(name).replace(/[^\w.-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'qf';
  const q = queue ?? p.partition;
  const per = (ntasks ?? p.coresPerNode) * cpus;
  const L = [];
  if (p.scheduler === 'slurm') {
    L.push(`#SBATCH -J ${safe}`);
    if (q) L.push(`#SBATCH -p ${q}`);
    if (p.account) L.push(`#SBATCH -A ${p.account}`);
    if (p.qos) L.push(`#SBATCH --qos=${p.qos}`);
    L.push(`#SBATCH -N ${N}`);
    L.push(`#SBATCH --ntasks-per-node=${ntasks ?? p.coresPerNode}`);
    if (cpus > 1) L.push(`#SBATCH --cpus-per-task=${cpus}`);
    L.push(`#SBATCH -t ${wt}`);
    if (memGB) L.push(`#SBATCH --mem=${Math.ceil(memGB)}G`);
    L.push(`#SBATCH -o %x-%j.out`, `#SBATCH -e %x-%j.err`);
  } else if (p.scheduler === 'pbs') {
    L.push(`#PBS -N ${safe}`);
    if (q) L.push(`#PBS -q ${q}`);
    if (p.account) L.push(`#PBS -A ${p.account}`);
    L.push(`#PBS -l nodes=${N}:ppn=${per}`);
    L.push(`#PBS -l walltime=${wt}`);
    if (memGB) L.push(`#PBS -l mem=${Math.ceil(memGB)}gb`);
    L.push('#PBS -j oe');
  } else if (p.scheduler === 'lsf') {
    L.push(`#BSUB -J ${safe}`);
    if (q) L.push(`#BSUB -q ${q}`);
    if (p.account) L.push(`#BSUB -P ${p.account}`);
    L.push(`#BSUB -n ${N * per}`);
    L.push(`#BSUB -R "span[ptile=${per}]"`);
    L.push(`#BSUB -W ${toHM(wt)}`);
    L.push(`#BSUB -o ${safe}-%J.out`, `#BSUB -e ${safe}-%J.err`);
  } else if (p.scheduler === 'none') {
    L.push('# run directly (no batch scheduler)');
  }
  if (p.extraDirectives) L.push(...p.extraDirectives.split('\n').map(x => x.trimEnd()).filter(Boolean));
  return L;
}
export function header(profile, opts = {}) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  const L = ['#!/bin/bash', ...directives(p, opts), ''];
  if (p.setupLines) L.push(p.setupLines);
  return L.join('\n');
}

export const workdir = (sched) => ({ slurm: 'cd "${SLURM_SUBMIT_DIR:-$PWD}"', pbs: 'cd "${PBS_O_WORKDIR:-$PWD}"', lsf: 'cd "${LS_SUBCWD:-$PWD}"', none: 'cd "$(dirname "$0")"' }[sched] || 'cd "$PWD"');

// 每个作业用自己的临时目录：同时跑几个作业互不影响，正常结束后删除；失败时保留并写出位置，便于查看或续算
const JOBID = { slurm: '${SLURM_JOB_ID:-$$}', pbs: '${PBS_JOBID:-$$}', lsf: '${LSB_JOBID:-$$}' };
export function scratchLines(p) {
  const own = /JOB_?ID|\$\$/i.test(p.gaussScratch) ? '' : `/${JOBID[p.scheduler] || '$$'}`;
  return { setup: [`export GAUSS_SCRDIR="${String(p.gaussScratch).replace(/\/+$/, '').replace(/^~(?=\/|$)/, '$HOME')}${own}"`, 'mkdir -p "$GAUSS_SCRDIR"'],
    done: 'if [ "$code" -eq 0 ] && [ -n "$GAUSS_SCRDIR" ]; then rm -rf -- "$GAUSS_SCRDIR"; else echo "Scratch files kept in $(hostname):$GAUSS_SCRDIR"; fi' };
}
export function gaussianScript(profile, { input = 'job.gjf', name, nproc, memGB, walltime } = {}) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  const base = input.replace(/\.(gjf|com)$/i, '');
  const scr = scratchLines(p);
  return [header(p, { name: name || base, nodes: 1, ntasks: 1, cpus: nproc || p.coresPerNode, walltime, memGB: memGB ? Math.ceil(memGB * 1.15) : null }),
    workdir(p.scheduler), p.modules.gaussian || '', ...scr.setup,
    `${p.exe.gaussian} < ${input} > ${base}.log`, 'code=$?', `[ -f ${base}.chk ] && ${p.exe.formchk} ${base}.chk ${base}.fchk`, scr.done,
    'echo "QF_DONE $code"', ''].join('\n');
}
export function vaspScript(profile, { name = 'vasp', nodes, exe = 'vasp_std', walltime, potcarCmd = '' } = {}) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  const N = nodes || p.nodes;
  const np = N * p.coresPerNode;
  const launcher = p.scheduler === 'slurm' && /srun/.test(p.exe.mpirun) ? `${p.exe.mpirun}` : `${p.exe.mpirun} -np ${np}`;
  return [header(p, { name, nodes: N, ntasks: p.coresPerNode, walltime }), workdir(p.scheduler), p.modules.vasp || '',
    // 每个 MPI 进程只用 1 个线程（VASP 6 混合并行版默认会多开，互相抢核）；放开栈空间，避免段错误
    'export OMP_NUM_THREADS=1', 'ulimit -s unlimited 2>/dev/null || true',
    potcarCmd ? `[ -s POTCAR ] || ${potcarCmd}` : '', `${launcher} ${p.exe[exe] || exe} > vasp.out 2>&1`, 'echo "QF_DONE $?"', ''].filter(l => l !== null).join('\n');
}
export function xtbScript(profile, { name = 'xtb', command, env = '', nproc, walltime, crest = false } = {}) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  let cmd = command;
  if (crest && p.exe.crest !== 'crest') cmd = cmd.replace(/^crest\b/, p.exe.crest);
  if (!crest && p.exe.xtb !== 'xtb') cmd = cmd.replace(/^xtb\b/, p.exe.xtb);
  return [header(p, { name, nodes: 1, ntasks: 1, cpus: nproc || p.coresPerNode, walltime }), workdir(p.scheduler),
    (crest ? p.modules.crest : p.modules.xtb) || '', env, cmd, 'echo "QF_DONE $?"', ''].join('\n');
}
export function multiwfnScript(profile, { name = 'mwfn', command, pre = [], nproc, walltime } = {}) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  let cmd = command.replace(/^Multiwfn\b/, p.exe.multiwfn || 'Multiwfn');
  return [header(p, { name, nodes: 1, ntasks: 1, cpus: nproc || Math.min(p.coresPerNode, 16), walltime }), workdir(p.scheduler),
    p.modules.multiwfn || '', p.modules.gaussian && pre.length ? p.modules.gaussian : '', ...pre.map(c => c.replace(/^formchk\b/, p.exe.formchk)),
    cmd, 'echo "QF_DONE $?"', ''].join('\n');
}

export function submitCommand(sched, name) {
  const script = shFile(name);
  return { slurm: `sbatch ${script}`, pbs: `qsub ${script}`, lsf: `bsub < ${script}`, none: `nohup bash ${script} > ${script}.log 2>&1 & echo $!` }[sched];
}
export function parseSubmitOutput(sched, text) {
  const t = String(text);
  let m;
  if (sched === 'slurm' && (m = t.match(/Submitted batch job\s+(\d+)/))) return m[1];
  if (sched === 'pbs' && (m = t.match(/^\s*(\d+(?:\.[\w.-]+)?)/m))) return m[1];
  if (sched === 'lsf' && (m = t.match(/Job <(\d+)>/))) return m[1];
  if (sched === 'none' && (m = t.match(/(\d+)/))) return m[1];
  return null;
}
export function statusCommand(sched, user = '$USER') {
  return {
    slurm: `squeue -u ${user} -h -o "%i|%j|%T|%M|%D|%C|%P|%R"`,
    pbs: `qstat -u ${user}`,
    lsf: `bjobs -u ${user} -w -noheader -o "jobid stat queue job_name run_time delimiter='|'" 2>/dev/null || bjobs -u ${user} -w`,
    none: 'ps -eo pid,etime,args | grep -E "g16|vasp|xtb|crest|Multiwfn" | grep -v grep',
  }[sched];
}
// 作业号来自项目里的记录文件，可能不是本机写的：只把合法的作业号拼进命令
export function historyCommand(sched, all = []) {
  const ids = all.map(String).filter(x => JOB_ID.test(x));
  if (sched === 'slurm' && ids.length) return `sacct -j ${ids.join(',')} -n -P -X -o JobID,JobName,State,Elapsed,ExitCode`;
  if (sched === 'pbs' && ids.length) return `qstat -x ${ids.join(' ')} 2>/dev/null || true`;
  if (sched === 'lsf' && ids.length) return `bjobs -a -noheader -o "jobid stat queue job_name run_time delimiter='|'" ${ids.join(' ')} 2>/dev/null || bjobs -a ${ids.join(' ')}`;
  return null;
}
export function cancelCommand(sched, id) { if (!JOB_ID.test(String(id))) throw new Error('作业号不合法：' + String(id).slice(0, 40)); return { slurm: `scancel ${id}`, pbs: `qdel ${id}`, lsf: `bkill ${id}`, none: `kill ${id}` }[sched]; }

const STATE_MAP = {
  PENDING: 'queued', PD: 'queued', CONFIGURING: 'queued', RUNNING: 'running', R: 'running', COMPLETING: 'running', CG: 'running',
  COMPLETED: 'done', CD: 'done', FAILED: 'failed', F: 'failed', CANCELLED: 'cancelled', CA: 'cancelled', TIMEOUT: 'failed', TO: 'failed',
  NODE_FAIL: 'failed', OUT_OF_MEMORY: 'failed', OOM: 'failed', PREEMPTED: 'failed',
  Q: 'queued', H: 'queued', E: 'running', C: 'done', W: 'queued', S: 'queued', X: 'done',
  PEND: 'queued', RUN: 'running', DONE: 'done', EXIT: 'failed', PSUSP: 'queued', USUSP: 'queued', SSUSP: 'queued',
};
export function normalizeState(s) { const k = String(s || '').toUpperCase().split(/[\s+]/)[0]; return STATE_MAP[k] || 'unknown'; }

export function parseStatus(sched, text) {
  const jobs = [];
  const lines = String(text).split(/\r?\n/).filter(l => l.trim());
  if (sched === 'slurm') {
    for (const l of lines) {
      const p = l.split('|');
      if (p.length >= 4 && /^\d/.test(p[0])) jobs.push({ id: p[0].trim(), name: p[1], rawState: p[2], state: normalizeState(p[2]), elapsed: p[3], nodes: p[4], cpus: p[5], partition: p[6], reason: p[7] });
    }
  } else if (sched === 'pbs') {
    for (const l of lines) {
      const p = l.trim().split(/\s+/);
      if (/^\d+(\.\S+)?$/.test(p[0]) && p.length >= 10) jobs.push({ id: p[0].split('.')[0], name: p[3], rawState: p[9], state: normalizeState(p[9]), elapsed: p[10] || '', queue: p[2] });
      else if (/^\d+\.\S+\s+\S+\s+\S+\s+[\d:]+\s+[A-Z]\s+\S+/.test(l)) { const q = l.trim().split(/\s+/); jobs.push({ id: q[0].split('.')[0], name: q[1], rawState: q[4], state: normalizeState(q[4]), elapsed: q[3], queue: q[5] }); }
    }
  } else if (sched === 'lsf') {
    for (const l of lines) {
      if (l.includes('|')) {
        // bjobs -o "jobid stat queue job_name run_time delimiter='|'"
        const p = l.split('|').map(x => x.trim());
        if (/^\d+$/.test(p[0])) jobs.push({ id: p[0], name: p[3], rawState: p[1], state: normalizeState(p[1]), queue: p[2], elapsed: (p[4] || '').replace(/\s*second\(s\)/, ' s') });
        continue;
      }
      // 旧版 bjobs -w：JOBID USER STAT QUEUE FROM_HOST [EXEC_HOST] JOB_NAME SUBMIT_TIME(3 列)
      const p = l.trim().split(/\s+/);
      if (/^\d+$/.test(p[0]) && p.length >= 8) jobs.push({ id: p[0], name: p[p.length >= 10 ? 6 : 5], rawState: p[2], state: normalizeState(p[2]), queue: p[3] });
    }
  }
  return jobs;
}
export function parseHistory(sched, text) {
  const jobs = [];
  if (sched === 'slurm') {
    for (const l of String(text).split(/\r?\n/)) {
      const p = l.split('|');
      if (p.length >= 4 && /^\d+$/.test(p[0])) jobs.push({ id: p[0], name: p[1], rawState: p[2], state: normalizeState(p[2]), elapsed: p[3], exitCode: p[4] });
    }
  } else return parseStatus(sched, text);
  return jobs;
}

// ---------- 修改已有作业脚本 ----------
const PREFIX = { slurm: '#SBATCH', pbs: '#PBS', lsf: '#BSUB' };
const hms = (wt) => { const t = String(wt || '').trim(); return /^\d+:\d+$/.test(t) ? t + ':00' : t; };
// 读出脚本的资源设置（表单用）
export function readJobScript(script) {
  const s = String(script || '');
  const sched = /^#SBATCH\b/m.test(s) ? 'slurm' : /^#BSUB\b/m.test(s) ? 'lsf' : /^#PBS\b/m.test(s) ? 'pbs' : 'none';
  const g = (re) => s.match(re)?.[1];
  const r = { scheduler: sched, name: '', queue: '', nodes: 1, cores: null, walltime: '', memGB: '' };
  if (sched === 'slurm') {
    r.name = g(/^#SBATCH\s+(?:-J\s*|--job-name[= ])(\S+)/m) || '';
    r.queue = g(/^#SBATCH\s+(?:-p\s*|--partition[= ])(\S+)/m) || '';
    r.nodes = +(g(/^#SBATCH\s+(?:-N\s*|--nodes[= ])(\d+)/m) || 1);
    const cpt = +(g(/^#SBATCH\s+(?:-c\s*|--cpus-per-task[= ])(\d+)/m) || 0);
    const tpn = +(g(/^#SBATCH\s+--ntasks-per-node[= ](\d+)/m) || 0);
    r.cores = cpt ? cpt * (tpn || 1) : tpn || null; r.threaded = !!cpt;
    r.walltime = g(/^#SBATCH\s+(?:-t\s*|--time[= ])(\S+)/m) || '';
    const m = s.match(/^#SBATCH\s+--mem[= ](\d+)([GMK]?)/m); if (m) r.memGB = m[2] === 'M' ? Math.round(+m[1] / 1024) : +m[1];
  } else if (sched === 'pbs') {
    r.name = g(/^#PBS\s+-N\s+(\S+)/m) || ''; r.queue = g(/^#PBS\s+-q\s+(\S+)/m) || '';
    const n = s.match(/^#PBS\s+-l\s+nodes=(\d+):ppn=(\d+)/m); if (n) { r.nodes = +n[1]; r.cores = +n[2]; }
    r.walltime = g(/^#PBS\s+-l\s+walltime=(\S+)/m) || '';
    const m = s.match(/^#PBS\s+-l\s+mem=(\d+)(gb|mb)/im); if (m) r.memGB = /mb/i.test(m[2]) ? Math.round(+m[1] / 1024) : +m[1];
  } else if (sched === 'lsf') {
    r.name = g(/^#BSUB\s+-J\s+(\S+)/m) || ''; r.queue = g(/^#BSUB\s+-q\s+(\S+)/m) || '';
    const tot = +(g(/^#BSUB\s+-n\s+(\d+)/m) || 0);
    const pt = +(g(/^#BSUB\s+-R\s+"?[^"\n]*span\[ptile=(\d+)\]/m) || 0);
    r.cores = pt || tot || null; r.nodes = tot && pt ? Math.max(1, Math.round(tot / pt)) : 1;
    r.walltime = g(/^#BSUB\s+-W\s+(\S+)/m) || '';
  }
  return r;
}
// 按表单修改脚本里的资源指令：只改对应的行，其余内容原样保留
export function patchJobScript(script, ch = {}) {
  const cur = readJobScript(script);
  const sched = cur.scheduler;
  const pre = PREFIX[sched];
  if (!pre) return script;
  const L = String(script).replace(/\r/g, '').split('\n');
  const lastDir = () => { let k = -1; L.forEach((l, i) => { if (l.startsWith(pre)) k = i; }); return k; };
  const set = (re, line) => {
    const i = L.findIndex(l => re.test(l));
    if (line == null) { if (i >= 0) L.splice(i, 1); return; }
    if (i >= 0) L[i] = line; else L.splice(lastDir() + 1 || 1, 0, line);
  };
  const v = { ...cur, ...Object.fromEntries(Object.entries(ch).filter(([, x]) => x !== undefined)) };
  const name = String(v.name || 'qf').replace(/[^\w.-]/g, '_');
  const nodes = Math.max(1, +v.nodes || 1), cores = Math.max(1, +v.cores || 1);
  if (sched === 'slurm') {
    if ('name' in ch) set(/^#SBATCH\s+(-J\b|--job-name)/, `#SBATCH -J ${name}`);
    if ('queue' in ch) set(/^#SBATCH\s+(-p\b|--partition)/, v.queue ? `#SBATCH -p ${v.queue}` : null);
    if ('nodes' in ch) set(/^#SBATCH\s+(-N\b|--nodes)/, `#SBATCH -N ${nodes}`);
    if ('cores' in ch) {
      if (cur.threaded) { set(/^#SBATCH\s+--ntasks-per-node/, '#SBATCH --ntasks-per-node=1'); set(/^#SBATCH\s+(-c\b|--cpus-per-task)/, `#SBATCH --cpus-per-task=${cores}`); }
      else set(/^#SBATCH\s+--ntasks-per-node/, `#SBATCH --ntasks-per-node=${cores}`);
    }
    if ('walltime' in ch) set(/^#SBATCH\s+(-t\b|--time)/, `#SBATCH -t ${hms(v.walltime)}`);
    if ('memGB' in ch) set(/^#SBATCH\s+--mem[= ]/, v.memGB ? `#SBATCH --mem=${Math.ceil(+v.memGB)}G` : null);
  } else if (sched === 'pbs') {
    if ('name' in ch) set(/^#PBS\s+-N\b/, `#PBS -N ${name}`);
    if ('queue' in ch) set(/^#PBS\s+-q\b/, v.queue ? `#PBS -q ${v.queue}` : null);
    if ('nodes' in ch || 'cores' in ch) set(/^#PBS\s+-l\s+nodes=/, `#PBS -l nodes=${nodes}:ppn=${cores}`);
    if ('walltime' in ch) set(/^#PBS\s+-l\s+walltime=/, `#PBS -l walltime=${hms(v.walltime)}`);
    if ('memGB' in ch) set(/^#PBS\s+-l\s+mem=/, v.memGB ? `#PBS -l mem=${Math.ceil(+v.memGB)}gb` : null);
  } else if (sched === 'lsf') {
    if ('name' in ch) set(/^#BSUB\s+-J\b/, `#BSUB -J ${name}`);
    if ('queue' in ch) set(/^#BSUB\s+-q\b/, v.queue ? `#BSUB -q ${v.queue}` : null);
    if ('nodes' in ch || 'cores' in ch) { set(/^#BSUB\s+-n\b/, `#BSUB -n ${nodes * cores}`); set(/^#BSUB\s+-R\s+"?[^"\n]*span\[ptile=/, `#BSUB -R "span[ptile=${cores}]"`); }
    if ('walltime' in ch) set(/^#BSUB\s+-W\b/, `#BSUB -W ${toHM(v.walltime)}`);
  }
  return L.join('\n');
}
// 把脚本改写成当前集群的调度系统（例如脚本是 Slurm 的，而集群用 LSF）
export function retargetScript(script, profile) {
  const p = { ...DEFAULT_PROFILE, ...profile };
  const cur = readJobScript(script);
  const keepExtra = (p.extraDirectives || '').split('\n').filter(l => l.trim() && (!/^#(SBATCH|PBS|BSUB)\b/.test(l) || l.startsWith(PREFIX[p.scheduler] || '#?')));
  const body = [];
  for (const l of String(script).replace(/\r/g, '').split('\n')) {
    if (/^#!/.test(l) && !body.length) continue;
    if (/^#(SBATCH|PBS|BSUB)\b/.test(l) || /^# run directly \(no batch scheduler\)$/.test(l)) continue;
    if (/^cd "\$\{(SLURM_SUBMIT_DIR|PBS_O_WORKDIR|LS_SUBCWD):-\$PWD\}"$|^cd "\$\(dirname "\$0"\)"$|^cd \$PBS_O_WORKDIR$/.test(l.trim())) { body.push(workdir(p.scheduler)); continue; }
    body.push(l);
  }
  while (body.length && !body[0].trim()) body.shift();
  const threaded = cur.scheduler === 'slurm' && cur.threaded;
  const cores = cur.cores || p.coresPerNode;
  const dirs = directives({ ...p, extraDirectives: keepExtra.join('\n') }, { name: cur.name || 'qf', nodes: cur.nodes || 1, ntasks: threaded ? 1 : cores, cpus: threaded ? cores : 1,
    walltime: cur.walltime ? hms(cur.walltime) : p.walltime, memGB: cur.memGB || null, queue: cur.queue || p.partition });
  if (!body.some(l => /^cd "\$/.test(l.trim()))) body.unshift(workdir(p.scheduler));
  return ['#!/bin/bash', ...dirs, '', ...body].join('\n');
}
