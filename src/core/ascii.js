// 提交前检查：上传到超算的文件名与内容只用 ASCII；作业脚本的调度指令、危险命令、核数与内存一致性
// 只做文本检查，不执行任何命令。

const NON_ASCII = /[^\x00-\x7F]/;

// 常见中文/符号到 ASCII 的替换（其余非 ASCII 字符直接删除）
const MAP = [
  [/Å/g, 'A'], [/[ΓΓ]/g, 'G'], [/α/g, 'alpha'], [/β/g, 'beta'], [/γ/g, 'gamma'], [/Δ/g, 'd'], [/°/g, 'deg'], [/[×✕]/g, 'x'],
  [/[–—]/g, '-'], [/[“”]/g, '"'], [/[‘’]/g, "'"], [/[，、]/g, ','], [/：/g, ':'], [/；/g, ';'], [/（/g, '('], [/）/g, ')'], [/·/g, '-'],
  [/⁻¹/g, '^-1'], [/²/g, '2'], [/³/g, '3'], [/[ 　]/g, ' '],
];
export function toAscii(s, fallback = '') {
  let t = String(s ?? '');
  for (const [re, r] of MAP) t = t.replace(re, r);
  t = t.replace(/[^\x00-\x7F]+/g, ' ').replace(/[ \t]{2,}/g, ' ').replace(/\(\s*\)/g, '').trim();
  return t || fallback;
}
export const isAscii = (s) => !NON_ASCII.test(String(s ?? ''));

// 文件名/目录名：只允许字母数字 . _ -（超算上的作业名、目录名同样适用）
export const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
export function safeFileName(s, fallback = 'job') {
  const t = toAscii(s).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_.]+|_+$/g, '').slice(0, 60);
  return t || fallback;
}

// 找出文本中所有非 ASCII 字符所在的行
export function nonAsciiLines(text, max = 20) {
  const out = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (NON_ASCII.test(lines[i])) out.push({ line: i + 1, text: lines[i].slice(0, 120), chars: [...new Set(lines[i].match(/[^\x00-\x7F]/g))].join('') });
  }
  return out;
}

// 只清理“注释/标题”位置的非 ASCII（这些位置不影响计算）；返回 { text, changed, remaining }
export function cleanComments(name, text) {
  const n = String(name).toLowerCase();
  const L = String(text).split('\n');
  const fix = (s) => toAscii(s);
  if (/\.(gjf|com)$/.test(n)) {
    // ! 注释行；标题段（路由行之后的第一段）
    let i = 0; while (i < L.length && (/^\s*%/.test(L[i]) || /^\s*!/.test(L[i]))) { if (/^\s*!/.test(L[i])) L[i] = fix(L[i]) || '!'; i++; }
    while (i < L.length && !L[i].trim()) i++;
    while (i < L.length && L[i].trim()) i++;          // 路由段
    i++;
    while (i < L.length && L[i].trim()) { L[i] = fix(L[i]) || 'PEScape job'; i++; } // 标题段
    for (let k = 0; k < L.length; k++) if (/^\s*!/.test(L[k])) L[k] = fix(L[k]) || '!';
  } else if (/\.(xyz)$/.test(n)) {
    if (L.length > 1) L[1] = fix(L[1]);
  } else if (/^(poscar|contcar)/.test(n) || /\.vasp$/.test(n)) {
    L[0] = fix(L[0]) || 'structure';
  } else if (n === 'kpoints') {
    L[0] = fix(L[0]) || 'KPOINTS';
    for (let k = 1; k < L.length; k++) L[k] = L[k].replace(/([!#].*)$/, (m) => fix(m));
  } else if (n === 'incar') {
    for (let k = 0; k < L.length; k++) L[k] = L[k].replace(/([!#].*)$/, (m) => fix(m) || '#');
  } else if (/\.(sh|lsf|slurm|pbs|bash)$/.test(n)) {
    for (let k = 0; k < L.length; k++) {
      if (/^\s*#(SBATCH|PBS|BSUB|!)/.test(L[k])) continue;
      if (/^\s*#/.test(L[k])) L[k] = fix(L[k]) || '#';
      else if (/\s#\s/.test(L[k])) L[k] = L[k].replace(/(\s#\s.*)$/, (m) => ' ' + fix(m));
      else if (/^\s*echo\s/.test(L[k])) L[k] = fix(L[k]);
    }
  } else if (/\.(txt|inp|xcontrol)$/.test(n)) {
    for (let k = 0; k < L.length; k++) L[k] = L[k].replace(/([!#].*)$/, (m) => fix(m));
  }
  const out = L.join('\n');
  return { text: out, changed: out !== text, remaining: nonAsciiLines(out) };
}

// 作业脚本检查：调度指令与当前集群一致、无危险命令、资源前后一致
const DIRECTIVE = { slurm: /^#SBATCH\b/m, pbs: /^#PBS\b/m, lsf: /^#BSUB\b/m };
const SUBMIT = { slurm: 'sbatch', pbs: 'qsub', lsf: 'bsub', none: 'bash' };
// 主目录 / 根目录 / 上级目录 / 全部文件：允许带引号、花括号与末尾斜杠
const HOME = String.raw`["']?(?:~\w*|\$\{?HOME\}?|\/|\.\.|\*|\.\/?\*)["']?\/?\*?["']?(?=\s|$|;|&|\||\))`;
// 只能发现常见写法，是提醒而不是防护（界面上也这样写明）；提交前仍要自己看一遍脚本
const DANGER = [
  [new RegExp(String.raw`\brm\s+(?=[^\n;&|]*-\w*[rRf]|[^\n;&|]*--(?:recursive|force))(?:[^\n;&|]*\s)?` + HOME), '删除根目录、主目录或上级目录（rm -rf / ~ .. *）'],
  [new RegExp(String.raw`\bfind\s+["']?(?:~|\$\{?HOME\}?|\/)["']?\/?\s[^\n]*(?:-delete|-exec\s+rm)`), '在主目录或根目录里批量删除（find … -delete）'],
  [/\bsudo\b|\bsu\s+-?\s*\w*\s*$/m, '使用 sudo / su 提权'],
  [/\b(curl|wget)\b[^\n]*\|\s*(?:\w+\s+)*?(ba|z|k|da)?sh\b/, '从网络下载脚本并直接执行'],
  [/\b(?:wget|curl)\b[^\n]*?(?:-O|-o|--output(?:-document)?)[ =]?\s*(\S+)[\s\S]*?\b(?:ba|z|k|da)?sh\s+(?:\.\/)?\1(?=\s|$|;|&)/, '从网络下载脚本并直接执行'],
  [/\bbase64\s+(?:-d|-D|--decode)\b[^\n]*\|\s*(ba|z|k|da)?sh\b|\beval\s+["']?\$\((?:curl|wget|base64)/, '执行编码隐藏或从网络取得的命令'],
  [/(?:~|\$\{?HOME\}?|\/home\/\w+)\/\.(?:ssh\/(?!known_hosts)|aws\/|netrc|git-credentials)[^\n]*\|\s*(?:curl|wget|nc|ncat|mail|ssh)\b|\b(?:curl|wget|nc|scp|rsync)\b[^\n]*(?:~|\$\{?HOME\}?)\/\.ssh\//, '把 SSH 私钥或登录凭据发往别处'],
  [/\bcrontab\s+(?!-l\b)\S|\|\s*crontab\b/, '修改定时任务（crontab）'],
  [/\bmkfs\b|\bdd\s+if=.*of=\/dev\//, '格式化或写入磁盘设备'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork 炸弹'],
  [/\bchmod\s+-R\s+\S*[2367]{1}\s+["']?(~|\$\{?HOME\}?|\/)["']?(?=\s|\/?$)/m, '把主目录或根目录设为所有人可写'],
  [/(scp|rsync|curl|wget)\b[^\n]*POTCAR/i, '把 POTCAR 传到别处（违反 VASP 许可）'],
  [/\bcat\s+POTCAR\b(?!\s*>)|\b(less|more|head|tail)\s+[^\n]*POTCAR/i, '显示 POTCAR 内容（受许可保护）'],
  [/(?:>\s*|\btee\s+(?:-a\s+)?)["']?(?:~|\$\{?HOME\}?)\/\.(bashrc|bash_profile|profile|ssh\/authorized_keys)/, '改写登录配置或 SSH 授权文件'],
];
// 返回脚本里发现的危险操作说明（不检查注释行）
export const dangersIn = (script) => { const s = String(script || '').replace(/^\s*#.*$/gm, ''); return DANGER.filter(([re]) => re.test(s)).map(([, what]) => what); };
export function checkScript(script, { scheduler = 'slurm', coresPerNode = null, memPerNodeGB = null, gjf = null } = {}) {
  const out = [];
  const push = (level, msg, fix = null) => out.push({ level, msg, fix, file: 'job.sh' });
  const s = String(script || '');
  if (!s.trim()) { push('error', '作业脚本是空的'); return out; }
  if (!/^#!/.test(s)) push('warning', '脚本第一行没有 #!/bin/bash', '在第一行加 #!/bin/bash');
  if (scheduler !== 'none') {
    const want = DIRECTIVE[scheduler];
    const others = Object.entries(DIRECTIVE).filter(([k, re]) => k !== scheduler && re.test(s)).map(([k]) => k);
    if (want && !want.test(s)) push('error', `当前集群使用 ${scheduler.toUpperCase()}（${SUBMIT[scheduler]}），但脚本里没有 ${{ slurm: '#SBATCH', pbs: '#PBS', lsf: '#BSUB' }[scheduler]} 指令`, '在“设置 → 超算服务器 → 调度系统”确认后，用向导重新生成脚本，或点“按集群重写资源指令”');
    if (others.length) push('error', `脚本里有 ${others.map(k => ({ slurm: '#SBATCH', pbs: '#PBS', lsf: '#BSUB' }[k])).join('、')} 指令，与当前集群的 ${scheduler.toUpperCase()} 不一致，这些行会被忽略`);
  }
  for (const what of dangersIn(s)) push('error', `脚本包含危险操作：${what}`, '删除这一行后再提交');
  const nonA = nonAsciiLines(s);
  if (nonA.length) push('warning', `脚本第 ${nonA.map(x => x.line).join('、')} 行含中文或全角字符`, '点“清理注释中的中文”');
  // 资源
  const r = parseResources(s, scheduler);
  if (coresPerNode && r.coresPerNode && r.coresPerNode > coresPerNode) push('error', `脚本申请每节点 ${r.coresPerNode} 核，超过集群每节点 ${coresPerNode} 核`, `改为 ${coresPerNode}`);
  if (memPerNodeGB && r.memGB && r.memGB > memPerNodeGB) push('warning', `脚本申请内存 ${r.memGB} GB，超过每节点 ${memPerNodeGB} GB`);
  if (gjf) {
    const np = +(gjf.match(/^\s*%nproc(?:shared)?\s*=\s*(\d+)/im)?.[1] || 0);
    const cores = r.cpusPerTask || r.coresPerNode || r.total;
    if (np && cores && np > cores) push('error', `输入文件 %nprocshared=${np}，但脚本只申请了 ${cores} 个核，Gaussian 会超额使用 CPU`, `把 %nprocshared 改为 ${cores}，或在脚本里多申请核`);
    const mm = gjf.match(/^\s*%mem\s*=\s*([\d.]+)\s*(gb|mb|gw|mw)?/im);
    if (mm && r.memGB) {
      let gb = +mm[1]; const u = (mm[2] || 'mw').toLowerCase(); if (u === 'mb') gb /= 1024; if (u === 'mw') gb = gb * 8 / 1024; if (u === 'gw') gb *= 8;
      if (gb > r.memGB) push('error', `输入文件 %mem=${mm[1]}${mm[2] || ''} 大于脚本申请的 ${r.memGB} GB，作业会因内存不足被杀`, `%mem 设为脚本内存的 85% 左右（${Math.floor(r.memGB * 0.85)}GB）`);
    }
  }
  return out;
}

// 从作业脚本读出申请的资源（三种调度器）
export function parseResources(script, scheduler = null) {
  const s = String(script || '');
  const r = { scheduler: scheduler || (DIRECTIVE.slurm.test(s) ? 'slurm' : DIRECTIVE.lsf.test(s) ? 'lsf' : DIRECTIVE.pbs.test(s) ? 'pbs' : 'none') };
  const g = (re) => s.match(re)?.[1];
  if (r.scheduler === 'slurm') {
    r.name = g(/^#SBATCH\s+(?:-J|--job-name[= ])\s*(\S+)/m);
    r.queue = g(/^#SBATCH\s+(?:-p|--partition[= ])\s*(\S+)/m);
    r.nodes = +(g(/^#SBATCH\s+(?:-N|--nodes[= ])\s*(\d+)/m) || 1);
    r.coresPerNode = +(g(/^#SBATCH\s+--ntasks-per-node[= ](\d+)/m) || 0) || null;
    r.cpusPerTask = +(g(/^#SBATCH\s+(?:-c|--cpus-per-task[= ])\s*(\d+)/m) || 0) || null;
    if (r.cpusPerTask && r.coresPerNode) r.coresPerNode *= r.cpusPerTask;
    else if (r.cpusPerTask) r.coresPerNode = r.cpusPerTask;
    r.walltime = g(/^#SBATCH\s+(?:-t|--time[= ])\s*(\S+)/m);
    const mem = s.match(/^#SBATCH\s+--mem[= ](\d+)([GMK]?)/m); if (mem) r.memGB = mem[2] === 'M' ? +mem[1] / 1024 : mem[2] === 'K' ? +mem[1] / 1048576 : +mem[1];
  } else if (r.scheduler === 'pbs') {
    r.name = g(/^#PBS\s+-N\s+(\S+)/m); r.queue = g(/^#PBS\s+-q\s+(\S+)/m);
    const nl = s.match(/^#PBS\s+-l\s+nodes=(\d+):ppn=(\d+)/m); if (nl) { r.nodes = +nl[1]; r.coresPerNode = +nl[2]; }
    r.walltime = g(/^#PBS\s+-l\s+walltime=(\S+)/m);
    const mem = s.match(/^#PBS\s+-l\s+mem=(\d+)(gb|mb)/im); if (mem) r.memGB = /mb/i.test(mem[2]) ? +mem[1] / 1024 : +mem[1];
  } else if (r.scheduler === 'lsf') {
    r.name = g(/^#BSUB\s+-J\s+(\S+)/m); r.queue = g(/^#BSUB\s+-q\s+(\S+)/m);
    r.total = +(g(/^#BSUB\s+-n\s+(\d+)/m) || 0) || null;
    r.coresPerNode = +(g(/^#BSUB\s+-R\s+"?[^"\n]*span\[ptile=(\d+)\]/m) || 0) || r.total;
    r.nodes = r.total && r.coresPerNode ? Math.max(1, Math.round(r.total / r.coresPerNode)) : 1;
    r.walltime = g(/^#BSUB\s+-W\s+(\S+)/m);
    const mem = s.match(/^#BSUB\s+-M\s+(\d+)([GMK]?B?)?/im); if (mem) r.memGB = /G/i.test(mem[2] || '') ? +mem[1] : +mem[1] / 1024;
  }
  if (r.total == null && r.coresPerNode) r.total = r.coresPerNode * (r.nodes || 1);
  return r;
}

// 提交前的整体检查：files = { name: text }，返回 issues（level/msg/fix/file）
export function preflight(files, { scheduler = 'slurm', coresPerNode = null, memPerNodeGB = null, script = 'job.sh' } = {}) {
  const out = [];
  for (const [name, text] of Object.entries(files)) {
    if (!SAFE_NAME.test(name)) out.push({ level: 'error', file: name, msg: `文件名“${name}”包含中文、空格或特殊字符，超算上的程序可能无法读取`, fix: `改名为 ${safeFileName(name)}` });
    if (text == null) continue;
    if (/^POTCAR/i.test(name)) { out.push({ level: 'error', file: name, msg: 'POTCAR 不经本软件传输，会在超算上拼接' }); continue; }
    const na = nonAsciiLines(text, 5);
    if (na.length && name !== script) out.push({ level: 'warning', file: name, msg: `${name} 第 ${na.map(x => x.line).join('、')} 行含中文或特殊字符（${na[0].chars}）`, fix: '点“清理注释中的中文”，或手动改成英文', lines: na });
  }
  if (files[script] != null) {
    const gjf = Object.entries(files).find(([n]) => /\.(gjf|com)$/i.test(n))?.[1] || null;
    out.push(...checkScript(files[script], { scheduler, coresPerNode, memPerNodeGB, gjf }));
  } else if (scheduler) out.push({ level: 'error', file: script, msg: `缺少作业脚本 ${script}` });
  return out;
}
