// 提交被调度系统拒绝时的诊断：识别“核数超过上限”等常见错误，查询队列 / 分区的核数限制，给出可用的核数建议，
// 并把作业脚本里的核数（调度指令与 mpirun -np）一起改掉。纯函数，主进程、渲染进程和测试共用。
import { readJobScript, patchJobScript } from './scheduler.js';

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// 申请的核数 / 节点数超过了队列、分区或节点的上限
export const CORE_LIMIT_RE = /Too many (?:tasks|processors|slots|processes) requested|TASKLIMIT|PROCLIMIT|More processors requested than permitted|Requested node configuration is not available|Node count specification invalid|exceeds? (?:the )?(?:queue'?s? )?(?:task|processor|slot|core|cpu|node)s? limit|Job exceeds queue resource limits|Job violates queue and\/or server resource limits/i;
export const isCoreLimitError = (text) => CORE_LIMIT_RE.test(String(text || ''));

// 常见提交错误 → 中文说明与处理办法（找不到对应项时返回 null）
const HINTS = [
  { re: CORE_LIMIT_RE, kind: 'cores', msg: '申请的核数超过了这个队列（分区）或节点允许的上限，作业没有提交。',
    fix: '把核数调小后重新提交：在“设置 → 超算服务器 → 集群配置”把“每节点核数”“节点数”改小，或在提交窗口右侧的脚本里直接改。不确定上限是多少，可以在终端运行 {probe} 查看，或问超算管理员。' },
  { re: /(?:queue|partition)[^\n]*(?:does not exist|not found|unknown)|No such queue|Invalid partition name|Unknown queue|Bad queue name|Unknown queue name/i, kind: 'queue', msg: '队列（分区）名称不对，超算上没有这个队列。',
    fix: '到“设置 → 超算服务器 → 集群配置”改“队列/分区”，或点“自动探测集群环境”重新识别。可以在终端运行 {queues} 查看有哪些队列。' },
  { re: /User cannot use the queue|not (?:authorized|allowed|permitted) to (?:use|submit to)[^\n]*queue|Invalid account|Invalid qos|Unauthorized Request|access to queue[^\n]*denied|not a member of[^\n]*(?:queue|group)/i, kind: 'access', msg: '你的账号没有权限使用这个队列（或计费账户 / QOS 不对）。',
    fix: '问管理员或课题组同学应该用哪个队列和账户，然后到“设置 → 超算服务器 → 集群配置”修改。' },
  { re: /RUNLIMIT|run limit|Requested time limit is invalid|walltime[^\n]*(?:exceed|limit|invalid)|exceeds? [^\n]*(?:time|wall)/i, kind: 'time', msg: '作业时长超过了队列允许的上限。',
    fix: '把作业时长改短：“设置 → 超算服务器 → 集群配置 → 作业时长”，或在提交窗口的脚本里改 -W / -t / walltime。' },
  { re: /MEMLIMIT|memory[^\n]*(?:exceed|limit|too (?:large|much))|Memory specification can not be satisfied|exceeds? [^\n]*mem/i, kind: 'memory', msg: '申请的内存超过了上限。',
    fix: '在提交窗口的脚本里把内存申请（-M / --mem / mem=）调小，或删掉这一行用默认值。' },
];
const PROBE = { lsf: 'bqueues -l 队列名', slurm: 'sinfo -p 分区名 -o "%c %D %l"', pbs: 'qstat -Qf 队列名' };
const QUEUES = { lsf: 'bqueues', slurm: 'sinfo -s', pbs: 'qstat -Q' };
export function explainSubmitError(sched, text) {
  const t = String(text || '');
  const hit = HINTS.find(x => x.re.test(t));
  if (!hit) return null;
  return { kind: hit.kind, msg: hit.msg, fix: hit.fix.replace('{probe}', PROBE[sched] || PROBE.lsf).replace('{queues}', QUEUES[sched] || QUEUES.lsf) };
}

// 在登录节点上查询某个队列 / 分区的核数限制（只读命令）
export function limitsProbeScript(sched, queue = '') {
  const Q = queue ? q(queue) : '';
  if (sched === 'lsf') {
    return [
      // 没指定队列时用集群的默认队列
      `Q=${Q || '"$(bparams 2>/dev/null | awk -F: \'/Default Queues/{print $2}\' | awk \'{print $1}\')"'}; [ -n "$Q" ] || Q=normal`,
      'echo "##QUEUE $Q"',
      'echo "##BQL"; timeout 20 bqueues -l "$Q" 2>&1 | head -120',
      // 队列能用哪些主机：HOSTS 行（主机组以 / 结尾，+N 是优先级，all / others 表示全部）
      'H=$(timeout 20 bqueues -l "$Q" 2>/dev/null | sed -n \'s/^HOSTS: *//p\' | head -1); hs=""; all=0',
      'for t in $H; do t=${t%%+*}; t=${t%/}; case "$t" in all|others) all=1;; ""|~*) ;; *) hs="$hs $t";; esac; done; [ $all = 1 ] && hs=""',
      'echo "##BHOSTS"; timeout 20 bhosts -w $hs 2>/dev/null | head -600',
      'echo "##QUEUES"; timeout 20 bqueues -w 2>/dev/null | tail -n +2 | head -30',
      'true',
    ].join('; ');
  }
  if (sched === 'slurm') {
    return [
      `P=${Q || '"$(sinfo -h -o "%P" 2>/dev/null | grep "\\*$" | tr -d "*" | head -1)"'}`,
      'echo "##QUEUE $P"',
      'echo "##SINFO"; timeout 20 sinfo -h -p "$P" -o "%c|%D|%l|%a" 2>/dev/null | head -20',
      'echo "##SPART"; timeout 20 scontrol show partition "$P" 2>/dev/null | tr " " "\\n" | grep -E "^(MaxNodes|MaxCPUsPerNode|TotalCPUs|TotalNodes|MaxTime)=" ',
      'echo "##QUEUES"; timeout 20 sinfo -h -o "%P|%a" 2>/dev/null | head -30',
      'true',
    ].join('; ');
  }
  if (sched === 'pbs') {
    return [
      `Q=${Q || 'workq'}`,
      'echo "##QUEUE $Q"',
      'echo "##PBSQ"; timeout 20 qstat -Qf "$Q" 2>/dev/null | grep -E "resources_(max|available)\\.(ncpus|nodes|nodect|procs|mppwidth)" | head -20',
      'echo "##QUEUES"; timeout 20 qstat -Q 2>/dev/null | tail -n +3 | head -30',
      'true',
    ].join('; ');
  }
  return 'true';
}

const num = (x) => (/^\d+$/.test(String(x ?? '').trim()) ? +x : null);
const mode = (arr) => { const c = new Map(); let best = null; for (const v of arr) { c.set(v, (c.get(v) || 0) + 1); if (best == null || c.get(v) > c.get(best) || (c.get(v) === c.get(best) && v > best)) best = v; } return best; };
const minOf = (...xs) => { const v = xs.filter(x => Number.isFinite(x) && x > 0); return v.length ? Math.min(...v) : null; };

// 解析 limitsProbeScript 的输出
// 返回 { queue, taskMax（每个作业最多核数）, userMax（每人同时最多）, queueMax（整个队列最多）,
//        hostSlots（最常见的每节点可用核数）, hostSlotsMax, hostCount（可用节点数）, maxNodes, queues: [名称…] }
export function parseLimits(sched, text) {
  const sec = {}; let k = null; let queue = '';
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const m = raw.match(/^##(\w+)(?:\s+(.*))?$/);
    if (m) { k = m[1]; sec[k] = []; if (k === 'QUEUE') queue = (m[2] || '').trim(); continue; }
    if (k) sec[k].push(raw);
  }
  const r = { queue, taskMax: null, userMax: null, queueMax: null, hostSlots: null, hostSlotsMax: null, hostCount: null, maxNodes: null, queues: [] };
  if (sched === 'lsf') {
    const L = sec.BQL || [];
    for (let i = 0; i < L.length; i++) {
      const toks = L[i].trim().split(/\s+/);
      // 统计表：表头含 MAX 和 JL/U，下一行是对应的值
      if (toks.includes('MAX') && toks.includes('JL/U')) {
        const vals = (L.slice(i + 1).find(l => l.trim()) || '').trim().split(/\s+/);
        if (vals.length >= toks.length - 1) {
          const off = vals.length - toks.length;           // STATUS 等列有时会多拆或少拆一项，按右对齐取值
          const at = (name) => vals[toks.indexOf(name) + off];
          r.queueMax = num(at('MAX')); r.userMax = num(at('JL/U'));
        }
      }
      // TASKLIMIT / PROCLIMIT：下一行是 1～3 个数（最小 默认 最大），取最后一个
      if (/^\s*(?:TASKLIMIT|PROCLIMIT)\s*$/.test(L[i])) {
        const vals = (L.slice(i + 1).find(l => l.trim()) || '').trim().split(/\s+/).map(num).filter(x => x != null);
        if (vals.length) r.taskMax = minOf(r.taskMax, vals[vals.length - 1]);
      }
    }
    // bhosts -w：HOST_NAME STATUS JL/U MAX NJOBS …；不可用（unavail / unreach / 管理员关闭）的节点不算
    const hosts = (sec.BHOSTS || []).map(l => l.trim().split(/\s+/)).filter(x => x.length >= 4 && x[0] !== 'HOST_NAME')
      .filter(x => !/unavail|unreach|closed_Adm|closed_Lock|closed_LIM|closed_EGO/i.test(x[1])).map(x => num(x[3])).filter(x => x);
    if (hosts.length) { r.hostSlots = mode(hosts); r.hostSlotsMax = Math.max(...hosts); r.hostCount = hosts.length; }
    r.queues = (sec.QUEUES || []).map(l => l.trim().split(/\s+/)).filter(x => x[0] && /open/i.test(x[2] || 'open')).map(x => x[0]);
  } else if (sched === 'slurm') {
    const rows = (sec.SINFO || []).map(l => l.trim().split('|')).filter(x => x.length >= 2 && num(x[0]));
    if (rows.length) {
      const per = rows.map(x => num(x[0]));
      r.hostSlots = mode(per); r.hostSlotsMax = Math.max(...per);
      r.hostCount = rows.reduce((s, x) => s + (num(x[1]) || 0), 0) || null;
    }
    const kv = Object.fromEntries((sec.SPART || []).map(l => l.trim().split('=')).filter(x => x.length === 2));
    r.maxNodes = num(kv.MaxNodes);
    const mc = num(kv.MaxCPUsPerNode); if (mc) r.hostSlots = minOf(r.hostSlots, mc), r.hostSlotsMax = minOf(r.hostSlotsMax, mc);
    if (r.maxNodes && r.hostSlotsMax) r.taskMax = r.maxNodes * r.hostSlotsMax;
    r.queues = (sec.QUEUES || []).map(l => l.trim().split('|')).filter(x => x[0] && !/down|inact/i.test(x[1] || '')).map(x => x[0].replace('*', ''));
  } else if (sched === 'pbs') {
    for (const l of sec.PBSQ || []) {
      const m = l.match(/resources_max\.(ncpus|procs|mppwidth)\s*=\s*(\d+)/); if (m) r.taskMax = minOf(r.taskMax, +m[2]);
      const n = l.match(/resources_max\.(nodes|nodect)\s*=\s*(\d+)/); if (n) r.maxNodes = +n[2];
    }
    r.queues = (sec.QUEUES || []).map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
  }
  if (r.queue && !r.queues.includes(r.queue)) r.queues.unshift(r.queue);
  return r;
}

// 一个作业最多能用多少核（各种上限里最小的那个；查不到返回 null）
export function totalCap(lim = {}) {
  const hostTotal = lim.hostSlotsMax && lim.hostCount ? lim.hostSlotsMax * lim.hostCount : null;
  return minOf(lim.taskMax, lim.userMax, lim.queueMax, hostTotal);
}

const LADDER = [128, 96, 64, 56, 48, 40, 36, 32, 28, 24, 20, 16, 12, 8, 4, 2, 1];
// 根据查到的上限给出建议：优先单节点、每节点不超过节点实际可用核数、总数不超过队列上限
export function suggestCores(lim = {}, cur = {}) {
  const nodes0 = Math.max(1, +cur.nodes || 1), cores0 = Math.max(1, +cur.cores || 1);
  const known = !!(lim.taskMax || lim.userMax || lim.queueMax || lim.hostSlotsMax);
  let per = cores0;
  if (lim.hostSlotsMax && per > lim.hostSlotsMax) per = lim.hostSlots && lim.hostSlots <= lim.hostSlotsMax ? lim.hostSlots : lim.hostSlotsMax;
  let nodes = nodes0;
  if (lim.maxNodes && nodes > lim.maxNodes) nodes = lim.maxNodes;
  const cap = totalCap(lim);
  if (cap && nodes * per > cap) {
    if (per >= cap) { nodes = 1; per = cap; } else nodes = Math.max(1, Math.floor(cap / per));
  }
  if (!known && nodes === nodes0 && per === cores0) {
    // 什么限制都没查到：多节点先改单节点，否则降到下一档常见核数
    if (nodes0 > 1) nodes = 1; else per = LADDER.find(x => x < cores0) || 1;
  }
  return { nodes, cores: per, total: nodes * per, known };
}

// 把作业脚本里的核数改成 nodes × cores：调度指令（-n / ptile / ntasks / ppn）和 mpirun -np 一起改
export function setScriptCores(script, { nodes, cores, queue } = {}) {
  const cur = readJobScript(script);
  const ch = {};
  if (nodes != null) ch.nodes = Math.max(1, +nodes);
  if (cores != null) ch.cores = Math.max(1, +cores);
  if (queue != null && queue !== cur.queue) ch.queue = queue;
  let s = cur.scheduler === 'none' ? String(script) : patchJobScript(script, ch);
  const total = (ch.nodes ?? (cur.nodes || 1)) * (ch.cores ?? (cur.cores || 1));
  // MPI 启动行：mpirun / mpiexec / mpiexec.hydra 后面的 -np N 或 -n N
  s = s.replace(/^(\s*\S*\b(?:mpirun|mpiexec(?:\.hydra)?)\b[^\n]*?\s-(?:np|n)\s+)\d+/gm, `$1${total}`);
  return s;
}

// Gaussian 输入里的 %nprocshared 不能超过脚本申请的核数（单节点）
export function capGaussianNproc(text, cores) {
  return String(text).replace(/^(\s*%nproc(?:shared)?\s*=\s*)(\d+)/im, (m0, a, n) => (+n > cores ? `${a}${cores}` : m0));
}
