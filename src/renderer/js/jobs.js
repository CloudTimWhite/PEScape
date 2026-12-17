// 作业：提交（上传 → POTCAR 远端拼接 + ENMAX 检查 → sbatch）、状态跟踪、结果下载、取消
import { h, $, icon, basename, dirname, joinPath, relPath, fmtTime, safeSegment, fileBadge, fmtSize, debounce } from './dom.js';
import { checkFiles, gateFiles, checkable } from './gate.js';
import { applyEdit } from '../../core/rules/engine.js';
import { applyGenEcpToGjf } from '../../core/basis.js';
export { safeSegment };
import { state, api, emit, on, server, profileOf, log } from './state.js';
import { modal, toast, confirmDialog } from './ui.js';
import { ensureConnected, isConnected, upload, uploadBatch, download, go as remoteGo } from './remote.js';
import { openFile } from './editor.js';
import { listProjectFiles } from './explorer.js';
import { mergeProfile, inferSoftware, SOFTWARE } from './calc.js';
import { submitCommand, parseSubmitOutput, statusCommand, historyCommand, parseStatus, parseHistory, cancelCommand, gaussianScript, vaspScript, retargetScript, readJobScript } from '../../core/scheduler.js';
import { preflight, cleanComments, checkScript, isAscii, parseResources } from '../../core/ascii.js';
import { parseEnmaxGrep, validateVaspInputs, potcarPlan, potcarMismatch, totalElectrons, parseINCAR } from '../../core/vasp.js';
import { cleanMeta, cleanJobs } from '../../core/calcmeta.js';
import { shFile } from '../../core/shell.js';
import { potcarMap } from './state.js';
import { missingPotcarFiles, retargetPotcar } from '../../core/potcar.js';
import { isCoreLimitError, explainSubmitError, setScriptCores, capGaussianNproc } from '../../core/limits.js';
import { runChecks, applyPatch, failureProbeCommand, diagnoseFailure } from '../../core/runcheck.js';
import { injectEnv } from '../../core/tools.js';
import { parsePOSCAR, poscarSpecies } from '../../core/structure.js';
import { analyzeFile } from '../../core/analyze.js';
import { initPatrol, patrolCell, patrolBar, patrolStatusText } from './patrol.js';
import { multiwfnLocal, runMultiwfnLocal } from './localrun.js';

let timer = null;
const ACTIVE = new Set(['queued', 'running', 'unknown', 'submitted']);
const STATE_LABEL = { queued: '排队', running: '运行中', done: '完成', failed: '失败', cancelled: '已取消', unknown: '未知', submitted: '已提交' };

export function initJobs() {
  on('project', async (root) => { state.jobs = cleanJobs(await api.jobs.load(root).catch(() => [])); render(); });
  on('conn', ({ connected }) => { if (connected) refreshJobs({ quiet: true }); });
  on('submit-dir', (d) => submitDir(d));
  timer = setInterval(() => { if (state.jobs.some(j => ACTIVE.has(j.state) && isConnected(j.server))) refreshJobs({ quiet: true }); }, 60000);
  initPatrol({ render, save, cancel: (j) => cancelJob(j) });
  on('jobs-render', () => render());
  render();
}
const save = () => (state.root ? api.jobs.save(state.root, state.jobs) : null);

// ---------- 提交 ----------
async function readMeta(dir) {
  try { return cleanMeta(JSON.parse((await api.fs.read(joinPath(dir, 'qf_calc.json'))).text)); } catch { return null; }
}
// 按当前的 POSCAR 决定要拼哪些 POTCAR：POSCAR 可能在新建计算之后改过元素，不能用当时记下的顺序
async function currentPotcar(dir, profile) {
  const species = poscarSpecies((await api.fs.read(joinPath(dir, 'POSCAR'))).text);
  return { species, plan: potcarPlan(species, { root: profile.potcarRoot, map: potcarMap() }) };
}
const potcarMeta = ({ species, plan }) => ({ order: species, names: plan.names });
async function inferMeta(dir, profile) {
  const { entries } = await api.fs.list(dir);
  const names = entries.filter(e => e.type === 'file').map(e => e.name);
  const sw = inferSoftware(names);
  if (sw === 'gaussian') {
    const input = names.find(n => /\.(gjf|com)$/i.test(n));
    const base = input.replace(/\.(gjf|com)$/i, '');
    const text = (await api.fs.read(joinPath(dir, input))).text;
    const np = +(text.match(/%nproc(?:shared)?=(\d+)/i)?.[1] || profile.coresPerNode);
    const mem = text.match(/%mem=([\d.]+)\s*(GB|MB)/i);
    return { meta: { software: 'gaussian', name: base, input, mainLog: base + '.log', outputs: [base + '.log', base + '.fchk'], script: 'job.sh' },
      script: names.includes('job.sh') ? null : gaussianScript(profile, { input, name: base, nproc: np, memGB: mem ? (/MB/i.test(mem[2]) ? +mem[1] / 1024 : +mem[1]) : null }) };
  }
  if (sw === 'vasp') {
    const pot = await currentPotcar(dir, profile);
    const name = basename(dir);
    return { meta: { software: 'vasp', name, mainLog: 'OUTCAR', outputs: ['OUTCAR', 'OSZICAR', 'CONTCAR', 'vasp.out', 'vasprun.xml', 'DOSCAR'], script: 'job.sh', potcar: potcarMeta(pot) },
      script: names.includes('job.sh') ? null : vaspScript(profile, { name, potcarCmd: pot.plan.command }) };
  }
  return null;
}
// 找不到 POTCAR 时的说明（自动提交或用户取消时显示）
// 提交没有拿到作业号：常见原因翻译成中文说明与处理办法，并附上超算的原始输出
export function submitHelp(sched, out) {
  const raw = String(out || '').trim().slice(0, 400) || '（无输出）';
  const ex = explainSubmitError(sched, raw);
  return ex ? `超算拒绝了这个作业：${ex.msg}\n${ex.fix}\n超算返回：${raw}` : `提交命令没有返回作业号：${raw}`;
}
function potcarHelp(root, names) {
  return `超算上找不到 POTCAR：${names.join('、')}（当前 POTCAR 库路径：${root || '未填写'}）。\n`
    + '请到“设置 → 超算服务器 → 集群配置 → POTCAR 库路径”填写正确的目录（该目录下应有 C/POTCAR、H/POTCAR 这样的子文件夹），或点旁边的“查找…”自动查找。';
}
export function currentCalcDir() {
  const t = state.tabs.find(x => x.id === state.active);
  if (t && !t.remote && !t.untitled && state.root && t.path.startsWith(state.root)) return dirname(t.path);
  if (state.selectedLocal && state.root) return state.selectedLocal;
  return null;
}
// 默认提交根目录：集群配置里的“远程工作目录” > 站点的“登录后进入的目录” > 登录后的主目录
export function submitRoot(profile, sid = state.serverId) {
  const r = String(profile?.remoteRoot || '').trim() || String(server(sid)?.startDir || '').trim() || state.connected?.[sid]?.home || '~';
  return r.length > 1 ? r.replace(/\/+$/, '') : r;
}
export function remoteDirFor(localDir, profile, sid = state.serverId) {
  const root = submitRoot(profile, sid);
  const proj = safeSegment(basename(state.root));
  const rel = relPath(state.root, localDir);
  return rel && rel !== localDir ? `${root}/${proj}/${rel.split('/').map(safeSegment).join('/')}` : `${root}/${proj}`;
}

// ---------- 提交：本地计算目录 → 超算 ----------
// 逻辑（对话框里也逐步列出）：
//   ① 连接超算 ② 在远程工作目录下建同名文件夹，只上传勾选的输入文件（不上传 POTCAR / 本地记录）
//   ③ VASP：在超算上用 POTCAR 库拼接 POTCAR ④ cd 到该目录执行 sbatch / bsub < / qsub ⑤ 记录作业号，定时查询状态
// opts.auto=true（AI 工具，已单独确认）时不弹对话框，但同样执行提交前检查，有阻止项就不提交
const INPUT_RE = { gaussian: /\.(gjf|com)$/i, vasp: /^(INCAR|KPOINTS|POSCAR)$/, xtb: /\.(xyz|inp)$|^\.(xcontrol|CHRG|UHF)$/i, multiwfn: /^mwfn_cmds\.txt$|\.(fchk|fch|wfn|wfx|molden)$/i };
const RESULT_RE = /\.(log|out|err|fchk|chk|rwf|cub|cube)$|^(OUTCAR|OSZICAR|CONTCAR|XDATCAR|DOSCAR|EIGENVAL|PROCAR|vasprun\.xml|WAVECAR|CHGCAR|CHG|IBZKPT|PCDAT|REPORT|xtbopt\.xyz|crest_.*|charges|wbo|hessian)$/i;
const LOCAL_ONLY = /^(qf_calc\.json|\.qforge|\.DS_Store|Thumbs\.db)$|^POTCAR/i;
async function planFiles(localDir, meta, scriptName) {
  const { entries } = await api.fs.list(localDir);
  const out = [];
  for (const e of entries) {
    if (e.type !== 'file' || e.name.startsWith('.') && !/^\.(xcontrol|CHRG|UHF)$/.test(e.name)) continue;
    const f = { name: e.name, size: e.size || 0, path: joinPath(localDir, e.name) };
    if (LOCAL_ONLY.test(e.name)) { f.locked = true; f.note = /^POTCAR/i.test(e.name) ? 'POTCAR 不传输，在超算上拼接' : '本地记录，不上传'; }
    else if (e.name === scriptName || (INPUT_RE[meta.software] || /$^/).test(e.name) || (meta.needs || []).includes(e.name)) f.checked = true;
    else if (RESULT_RE.test(e.name)) f.note = '结果文件';
    out.push(f);
  }
  return out;
}
async function readTexts(files) {
  const t = {};
  for (const f of files) if (f.checked && f.size < 4 * 1048576) { try { const r = await api.fs.read(f.path); if (!r.binary) t[f.name] = r.text; else t[f.name] = null; } catch { t[f.name] = null; } }
  return t;
}
export async function submitDir(localDir, { auto = false, by = 'user' } = {}) {
  if (!state.root) { toast('请先打开项目文件夹', 'warn'); return null; }
  if (!localDir) { toast('请先在资源管理器中选中一个计算目录，或打开其中的输入文件', 'warn'); return null; }
  try { const st = await api.fs.stat(localDir); if (st && !st.isDir) localDir = dirname(localDir); } catch { /* */ }
  // Multiwfn 默认在本机运行（设置 → 本机程序），不需要超算
  { const m0 = await readMeta(localDir); if (m0?.software === 'multiwfn' && multiwfnLocal()) return runMultiwfnLocal(localDir, m0, { auto, by }); }
  if (!state.serverId) { toast('请先在“设置 → 超算服务器”中添加服务器', 'warn'); emit('open-settings', 'servers'); return null; }
  const srv = server(); const profile = mergeProfile(profileOf());
  let meta = await readMeta(localDir), scriptText = null;
  if (!meta) {
    const inf = await inferMeta(localDir, profile).catch(() => null);
    if (!inf) { toast('这个目录里没有识别到 Gaussian / VASP 输入，也没有 qf_calc.json。请用“新建计算”向导生成。', 'warn', 7000); return null; }
    meta = inf.meta; if (inf.script) scriptText = inf.script;
  }
  const scriptName = meta.script || 'job.sh';
  if (!scriptText) { try { scriptText = (await api.fs.read(joinPath(localDir, scriptName))).text; } catch { toast('缺少作业脚本 ' + scriptName, 'error'); return null; } }
  if (meta.software === 'vasp') {
    let pot; try { pot = await currentPotcar(localDir, profile); } catch (e) { toast(e.message, 'error', 10000); if (auto) throw e; return null; }
    const was = (meta.potcar?.order || []).join(' '), now = pot.species.join(' ');
    if (was && was !== now) log(`POSCAR 的元素由 ${was} 变为 ${now}，POTCAR 会按现在的 POSCAR 重新拼接：${pot.plan.names.join(' + ')}`, 'warn');
    meta = { ...meta, potcar: potcarMeta(pot) };
    scriptText = retargetPotcar(scriptText, pot.plan.command);
  }
  let files = await planFiles(localDir, meta, scriptName);
  if (!files.some(f => f.name === scriptName)) files.push({ name: scriptName, size: scriptText.length, path: joinPath(localDir, scriptName), checked: true, generated: true });
  let remoteDir = meta.remoteDir && meta.server === state.serverId ? meta.remoteDir : remoteDirFor(localDir, profile);
  let mode = 'submit';
  if (!auto) {
    const r = await submitDialog({ srv, profile, meta, localDir, remoteDir, scriptText, files, scriptName });
    if (!r) return null;
    ({ script: scriptText, remoteDir, files, mode } = r);
  } else {
    const texts = await readTexts(files); texts[scriptName] = scriptText;
    const block = [...preflight(texts, { scheduler: profile.scheduler, coresPerNode: profile.coresPerNode, memPerNodeGB: profile.memPerNodeGB, script: scriptName }), ...checkFiles(texts),
      ...runChecks(texts, { script: scriptName, res: parseResources(scriptText, profile.scheduler), exeNames: profile.exe })].filter(i => i.level === 'error');
    if (block.length) throw new Error('提交前检查未通过：' + block.map(i => i.msg).join('；'));
  }
  await api.fs.write(joinPath(localDir, scriptName), scriptText);
  if (!(await ensureConnected())) return null;
  // xTB / CREST：超算上没有时提示一键安装（每台服务器只提示一次）
  if (meta.software === 'xtb' && !auto) {
    const { precheckXtb } = await import('./clustertools.js');
    const pre = await precheckXtb(state.serverId, { crest: /crest/i.test(meta.mode || '') || /\bcrest\b/.test(scriptText) });
    if (!pre) return null;
    // 刚把超算上已安装的 xTB / CREST 写进集群配置：已生成的作业脚本里补上这行环境设置
    if (typeof pre === 'string' && injectEnv(scriptText, pre) !== scriptText) {
      scriptText = injectEnv(scriptText, pre);
      await api.fs.write(joinPath(localDir, scriptName), scriptText);
      log(`${scriptName} 已补上 xTB / CREST 环境设置：${pre}`, 'ok');
    }
  }
  const sid = state.serverId, sched = profile.scheduler;
  // 先在超算上按作业脚本加载环境，确认要运行的程序（vasp_std、g16 …）存在：找不到时让用户从实际可用的程序里选
  if (meta.software === 'vasp' || meta.software === 'gaussian') {
    const { checkProgram } = await import('./exefix.js');
    const pc = await checkProgram({ serverId: sid, software: meta.software, script: scriptText, profile, auto });
    if (!pc) return null;
    if (pc.script !== scriptText) {
      scriptText = pc.script;
      await api.fs.write(joinPath(localDir, scriptName), scriptText);
      if (pc.saved) profile.exe = { ...(profile.exe || {}), [pc.key]: pc.picked };
      log(`超算上没有 ${pc.from}，作业脚本已改用 ${pc.picked}${pc.saved ? `（已保存到集群配置的 ${pc.key}）` : ''}`, 'ok');
    }
  }
  const up = files.filter(f => f.checked && !f.locked);
  log(`准备提交 ${meta.name}（${SOFTWARE[meta.software]?.label || meta.software}）到 ${srv.name || srv.host}:${remoteDir}，上传 ${up.length} 个文件`);
  try {
    // 远程目录已有结果时提醒
    const exist = await api.ssh.stat(sid, remoteDir).catch(() => null);
    if (exist?.isDir && !auto && mode === 'submit') {
      const { entries } = await api.ssh.list(sid, remoteDir);
      const outs = entries.filter(e => (meta.outputs || []).includes(e.name) || /^(OUTCAR|OSZICAR)$/.test(e.name) || /\.log$/.test(e.name));
      if (outs.length && !(await confirmDialog('远程目录已有结果', `${remoteDir} 中已有 ${outs.map(o => o.name).slice(0, 6).join('、')}，继续会覆盖输入文件并重新计算，旧结果可能被覆盖。`, { ok: '继续提交', danger: true }))) return null;
    }
    const res = await uploadBatch(up.map(f => ({ path: f.path, name: f.name })), remoteDir);
    const realDir = res.path;
    log(`已上传 ${res.count} 个文件（${up.map(f => f.name).join('、')}）到 ${realDir}`, 'ok');
    // 记住本地目录 ⇄ 远程目录的对应关系（下次提交、下载结果都用它）
    meta = { ...meta, remoteDir: realDir, server: sid };
    await api.fs.write(joinPath(localDir, 'qf_calc.json'), JSON.stringify(meta, null, 2) + '\n');
    if (meta.software === 'vasp') {
      const map = potcarMap(), species = meta.potcar.order;
      // 每次提交都按当前设置重新拼接（先写临时文件，成功才替换），避免沿用上次失败留下的空的或缺元素的 POTCAR
      const concat = async (plan) => {
        const r = await api.ssh.exec(sid, `${plan.command}; echo "##QFRC $?"; ${plan.checkCommand}`, { cwd: realDir });
        return { ok: /##QFRC 0\b/.test(r.stdout), r, g: parseEnmaxGrep(r.stdout) };
      };
      let plan = potcarPlan(species, { root: profile.potcarRoot, map });
      let res = await concat(plan);
      if (!res.ok) {
        const missing = missingPotcarFiles(res.r.stderr);
        if (res.g.titles.length && !potcarMismatch(res.g.titles, species)) {
          log(`按当前 POTCAR 库路径（${profile.potcarRoot}）拼接失败，沿用远程目录里已有的 POTCAR（元素与 POSCAR 一致：${species.join(' ')}）`, 'warn');
        } else {
          log(`超算上找不到 POTCAR：${(missing.length ? missing.map(x => x.file) : plan.names).join('、')}`, 'warn');
          const { resolvePotcar } = await import('./potcarfix.js');
          const root = auto ? null : await resolvePotcar({ serverId: sid, currentRoot: profile.potcarRoot, names: plan.names, missing });
          if (!root) throw new Error(potcarHelp(profile.potcarRoot, missing.length ? missing.map(x => x.name) : plan.names));
          log(`POTCAR 库路径已改为 ${root}（已保存到集群配置）`, 'ok');
          profile.potcarRoot = root;
          plan = potcarPlan(species, { root, map });
          res = await concat(plan);
          if (!res.ok) throw new Error(`用 ${root} 拼接 POTCAR 仍然失败：${(res.r.stderr || '').trim().split('\n').slice(-2).join(' ')}`);
          // 本地作业脚本里的拼接行也改成新路径，并重新上传
          scriptText = retargetPotcar(scriptText, plan.command);
          await api.fs.write(joinPath(localDir, scriptName), scriptText);
          await uploadBatch([{ path: joinPath(localDir, scriptName), name: scriptName }], realDir);
        }
      }
      const g = res.g;
      // 逐段核对 TITEL：VASP 遇到元素不一致只警告一句、照样算完，结果全错，所以这里直接停下
      const wrong = potcarMismatch(g.titles, species);
      if (wrong) throw new Error(`${wrong}：两者必须逐段一致，已停止提交。请检查“设置 → VASP POTCAR”里的对照表和 POTCAR 库`);
      log(`POTCAR 已在超算上生成，元素与 POSCAR 一致（${plan.names.join(' + ')}，ENMAX 最大 ${g.max} eV）——内容未传回本机`, 'ok');
      await applyCharge({ charge: meta.charge, localDir, realDir, zval: g.zval });
      const vf = {};
      for (const n of ['INCAR', 'KPOINTS', 'POSCAR']) { try { vf[n] = (await api.fs.read(joinPath(localDir, n))).text; } catch { /* */ } }
      const issues = validateVaspInputs(vf, { enmaxMax: g.max, potcarNames: plan.names }).filter(i => /ENCUT|ENMAX|冻结在芯里/.test(i.msg));
      const bad = issues.filter(i => i.level === 'error');
      if (bad.length && !(await confirmDialog('ENCUT 与赝势检查', bad.map(i => i.msg + (i.fix ? `（建议：${i.fix}）` : '')).join('\n'), { ok: '仍然提交', danger: true }))) return null;
      issues.filter(i => i.level !== 'error').forEach(i => log(i.msg, 'warn'));
    }
    const cmd = submitCommand(sched, scriptName);
    if (mode === 'upload') {
      emit('terminal', { cwd: realDir, input: cmd });
      toast(`已上传到 ${realDir}。终端里已输入提交命令，确认后按回车`, 'ok', 7000);
      log(`已上传，等待在终端手动提交：cd ${realDir} && ${cmd}`, 'ok');
      return null;
    }
    const runSubmit = async () => {
      const r = await api.ssh.exec(sid, `chmod +x ${shFile(scriptName)} 2>/dev/null; ${cmd}`, { cwd: realDir });
      const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
      return { out, jobId: parseSubmitOutput(sched, out) };
    };
    let sub = await runSubmit();
    // 核数超过队列 / 节点上限：在超算上查询限制，让用户确认核数，改写作业脚本后重新提交
    for (let k = 0; !sub.jobId && !auto && isCoreLimitError(sub.out) && k < 3; k++) {
      log(`超算拒绝了作业（申请的核数超过上限）：${sub.out.split('\n').pop()}`, 'warn');
      const cur = readJobScript(scriptText);
      const { resolveCores, saveProfilePatch } = await import('./coresfix.js');
      const fix = await resolveCores({ serverId: sid, sched, output: sub.out, nodes: cur.nodes || 1, cores: cur.cores || profile.coresPerNode, queue: cur.queue || profile.partition || '' });
      if (!fix) break;
      scriptText = setScriptCores(scriptText, fix);
      await api.fs.write(joinPath(localDir, scriptName), scriptText);
      const again = [{ path: joinPath(localDir, scriptName), name: scriptName }];
      // Gaussian：%nprocshared 不能超过新的核数
      if (meta.software === 'gaussian' && meta.input) {
        try {
          const ip = joinPath(localDir, meta.input); const t = (await api.fs.read(ip)).text; const t2 = capGaussianNproc(t, fix.cores);
          if (t2 !== t) { await api.fs.write(ip, t2); again.push({ path: ip, name: meta.input }); log(`${meta.input} 的 %nprocshared 已改为 ${fix.cores}`, 'ok'); }
        } catch { /* */ }
      }
      await uploadBatch(again, realDir);
      if (fix.save) {
        const patch = { nodes: fix.nodes, coresPerNode: fix.cores, ...(fix.queue ? { partition: fix.queue } : {}) };
        await saveProfilePatch(sid, patch); Object.assign(profile, patch);
      }
      log(`作业脚本已改为 ${fix.nodes} 个节点 × ${fix.cores} 核${fix.queue ? `（队列 ${fix.queue}）` : ''}${fix.save ? '，并保存为集群默认设置' : ''}，重新提交`, 'ok');
      sub = await runSubmit();
    }
    if (!sub.jobId) throw new Error(submitHelp(sched, sub.out));
    const jobId = sub.jobId;
    const job = { id: jobId, server: sid, serverName: srv.name || srv.host, scheduler: sched, name: meta.name, software: meta.software, label: meta.label || '',
      localDir, remoteDir: realDir, mainLog: meta.mainLog, outputs: meta.outputs || [], state: 'queued', submitted: Date.now(), updated: Date.now(), by,
      script: scriptName, walltime: readJobScript(scriptText).walltime || '' };
    state.jobs.unshift(job); await save(); render();
    await api.provenance.append(state.root, { action: 'submit', by, jobId, server: srv.host, remoteDir: realDir, software: meta.software, localDir: relPath(state.root, localDir), command: cmd });
    log(`已提交作业 ${jobId}（${meta.name}）：cd ${realDir} && ${cmd}`, 'ok');
    toast(`已提交作业 ${jobId}`, 'ok');
    emit('panel', 'jobs');
    setTimeout(() => refreshJobs({ quiet: true }), 3000);
    return job;
  } catch (e) {
    log('提交失败：' + e.message, 'error'); toast('提交失败：' + (e.message.length > 600 ? e.message.slice(0, 600) + '…（完整内容见“日志”）' : e.message), 'error', 12000);
    throw e;
  }
}

// 带电体系：VASP 默认按中性计算，需要按 POTCAR 的价电子数写出 NELECT。INCAR 里已经写了就不改，只核对
async function applyCharge({ charge: fallback, localDir, realDir, zval }) {
  const pos = parsePOSCAR((await api.fs.read(joinPath(localDir, 'POSCAR'))).text), charge = pos.charge || fallback || 0;
  if (!charge) return;
  const p = joinPath(localDir, 'INCAR'), text = (await api.fs.read(p)).text, { tags } = parseINCAR(text);
  if (zval.length !== pos.counts.length) { log(`没能读出 POTCAR 的价电子数，带电体系（${charge}）的 NELECT 需要手动设置`, 'warn'); return; }
  const want = totalElectrons(pos.counts, zval, charge);
  if ('NELECT' in tags) { if (Math.abs(parseFloat(tags.NELECT) - want) > 1e-3) log(`INCAR 里 NELECT = ${tags.NELECT}，按电荷 ${charge} 计算应为 ${want}，保留你写的值`, 'warn'); return; }
  await api.fs.write(p, applyPatch(text, { kind: 'incar', set: { NELECT: want } }));
  await uploadBatch([{ path: p, name: 'INCAR' }], realDir);
  emit('fs-changed');
  log(`体系电荷 ${charge > 0 ? '+' : ''}${charge}：INCAR 已写入 NELECT = ${want}（POTCAR 价电子数 − 电荷）`, 'ok');
}

// 同一项目里其他计算的 ENCUT：截断能不同的总能量不能相减
async function encutNote(localDir) {
  const enc = async (p) => { const v = parseFloat(parseINCAR((await api.fs.read(p)).text).tags.ENCUT); return Number.isFinite(v) ? v : null; };
  try {
    const mine = await enc(joinPath(localDir, 'INCAR')); if (mine == null) return null;
    const others = (await listProjectFiles({ filter: (n) => n === 'INCAR', max: 60 })).filter(f => dirname(f.path) !== localDir);
    const vals = (await Promise.all(others.map(f => enc(f.path).catch(() => null)))).filter(v => v != null && v !== mine);
    return vals.length ? { level: 'info', file: 'INCAR', msg: `这个计算的 ENCUT 是 ${mine}，本项目另有 ${vals.length} 个计算用了 ${[...new Set(vals)].sort((a, b) => a - b).join('、')}：截断能不同的总能量不能相减`, fix: '要一起比较能量的计算请统一 ENCUT' } : null;
  } catch { return null; }
}

// 提交确认：左边是“会发生什么”（连接、上传哪些文件到哪里、执行什么命令）和提交前检查，右边是可编辑的作业脚本
function submitDialog({ srv, profile, meta, localDir, remoteDir, scriptText, files, scriptName }) {
  return new Promise((resolve) => {
    const sched = profile.scheduler;
    const SCHED = { slurm: 'Slurm（sbatch）', pbs: 'PBS（qsub）', lsf: 'LSF（bsub）', none: '无调度器（后台运行）' };
    const ta = h('textarea', { class: 'sub-script', spellcheck: false }, scriptText);
    const rIn = h('input', { type: 'text', class: 'mono', value: remoteDir, spellcheck: false });
    const cmdBox = h('code', { class: 'mono sub-cmd' });
    const checks = h('div', { class: 'sub-checks' });
    const fileBox = h('div', { class: 'sub-files' });
    const btnUp = h('button', { class: 'btn', onclick: () => go('upload') }, icon('upload'), '只上传，到终端手动提交');
    const btnGo = h('button', { class: 'btn primary', onclick: () => go('submit') }, icon('play'), '上传并提交');
    let issues = [], done = false;
    const peers = meta.software === 'vasp' ? encutNote(localDir) : null;      // 打开对话框时查一次
    const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const renderFiles = () => {
      fileBox.innerHTML = '';
      for (const f of files) {
        const cb = h('input', { type: 'checkbox', checked: !!f.checked, disabled: !!f.locked || f.name === scriptName });
        cb.onchange = () => { f.checked = cb.checked; recheck(); };
        fileBox.append(h('label', { class: 'sub-file' + (f.locked ? ' locked' : ''), title: f.path }, cb, fileBadge(f.name), h('span', { class: 'mono n' }, f.name), h('span', { class: 'dim' }, f.generated ? '新生成' : fmtSize(f.size)), f.note ? h('span', { class: 'dim' }, f.note) : null));
      }
    };
    const recheck = debounce(async () => {
      const rd = rIn.value.trim().replace(/\/+$/, '');
      cmdBox.textContent = `cd ${rd} && ${submitCommand(sched, scriptName)}`;
      const texts = await readTexts(files.filter(f => f.name !== scriptName)); texts[scriptName] = ta.value;
      issues = preflight(texts, { scheduler: sched, coresPerNode: profile.coresPerNode, memPerNodeGB: profile.memPerNodeGB, script: scriptName });
      // 输入文件本身（规则库）：中文字符已由上面的检查覆盖
      issues.push(...checkFiles(texts).filter(i => i.level !== 'info' && i.rule !== 'G-NONASCII'));
      // 能不能跑起来：mpirun -np 与申请核数、NCORE / NPAR / KPAR、k 点与程序版本、分子体系的 ISPIN（带一键修复）
      issues.push(...runChecks(texts, { script: scriptName, res: parseResources(ta.value, sched), exeNames: profile.exe }));
      if (issues.some(i => i.patch?.file === 'KPOINTS')) issues = issues.filter(i => !/方向是真空，k 点应为 1/.test(i.msg));      // 孤立分子那条带一键修复，不重复提示
      const pn = await peers; if (pn) issues.push(pn);
      if (!isAscii(rd)) issues.unshift({ level: 'error', msg: `远程目录“${rd}”包含中文或全角字符`, fix: '只用英文、数字、下划线' });
      if (!rd) issues.unshift({ level: 'error', msg: '请填写远程目录' });
      const block = issues.some(i => i.level === 'error' && /危险/.test(i.msg));
      const errs = issues.filter(i => i.level === 'error').length;
      checks.innerHTML = '';
      if (!issues.length) checks.append(h('div', { class: 'issue ok' }, h('div', {}, '检查通过：文件名与内容均为英文，脚本含 ' + ({ slurm: '#SBATCH', pbs: '#PBS', lsf: '#BSUB' }[sched] || '') + ' 指令，资源与输入文件一致')));
      for (const i of issues) {
        const acts = [];
        if (/含中文|全角/.test(i.msg) && i.file) acts.push(h('button', { class: 'btn sm', onclick: () => cleanFile(i.file) }, '清理注释中的中文'));
        if (/没有 #(SBATCH|PBS|BSUB)|不一致/.test(i.msg)) acts.push(h('button', { class: 'btn sm', onclick: () => { ta.value = retargetScript(ta.value, profile); recheck(); } }, `按 ${sched.toUpperCase()} 重写资源指令`));
        if (i.patch) acts.push(h('button', { class: 'btn sm', 'data-k': 'sub-patch', 'data-kind': i.patch.kind, onclick: () => { if (i.patch.file === scriptName) { ta.value = applyPatch(ta.value, i.patch); recheck(); } else fixInput(i.patch.file, (t) => applyPatch(t, i.patch)); } }, i.patch.label));
        if (/脚本申请每节点 \d+ 核，超过集群每节点/.test(i.msg)) acts.push(h('button', { class: 'btn sm', 'data-k': 'sub-cores', onclick: () => { ta.value = setScriptCores(ta.value, { cores: profile.coresPerNode }); recheck(); } }, `改为每节点 ${profile.coresPerNode} 核`));
        if (/文件名/.test(i.msg)) acts.push(h('span', { class: 'dim' }, '在左侧资源管理器里重命名后重新打开此对话框'));
        if (i.edit && i.file) acts.push(h('button', { class: 'btn sm', 'data-k': 'sub-fix', onclick: () => fixInput(i.file, (t) => applyEdit(t, i.edit)) }, i.edit.label || '一键修复'));
        if (i.genecp && i.file) acts.push(h('button', { class: 'btn sm', onclick: async () => { const { genEcpDialog } = await import('./basisdlg.js'); const g = await genEcpDialog(i.genecp); if (g) fixInput(i.file, (t) => applyGenEcpToGjf(t, g)); } }, '改为 GenECP…'));
        checks.append(h('div', { class: 'issue ' + i.level }, h('div', {}, h('div', {}, (i.file ? `[${i.file}] ` : '') + i.msg), i.fix ? h('div', { class: 'fix' }, '建议：' + i.fix) : null, acts.length ? h('div', { class: 'acts' }, ...acts) : null)));
      }
      btnGo.disabled = btnUp.disabled = block;
      btnGo.textContent = ''; btnGo.append(icon('play'), errs && !block ? `仍要上传并提交（${errs} 个错误）` : '上传并提交');
      btnGo.classList.toggle('danger', !!errs && !block); btnGo.classList.toggle('primary', !errs);
    }, 250);
    async function cleanFile(name) {
      if (name === scriptName) { ta.value = cleanComments(name, ta.value).text; recheck(); return; }
      const f = files.find(x => x.name === name); if (!f) return;
      const t = (await api.fs.read(f.path)).text;
      const r = cleanComments(name, t);
      if (r.changed) { await api.fs.write(f.path, r.text); emit('fs-changed'); toast(`已清理 ${name} 注释与标题中的中文${r.remaining.length ? `，第 ${r.remaining.map(x => x.line).join('、')} 行仍需手动修改` : ''}`, r.remaining.length ? 'warn' : 'ok'); }
      else toast(`${name} 中的中文不在注释或标题里，请手动修改第 ${r.remaining.map(x => x.line).join('、')} 行`, 'warn');
      recheck();
    }
    async function fixInput(name, fn) {
      const f = files.find(x => x.name === name); if (!f) return;
      const t = (await api.fs.read(f.path)).text; const n = fn(t);
      if (n !== t) { await api.fs.write(f.path, n); emit('fs-changed'); toast(`已修改 ${name}`, 'ok'); }
      recheck();
    }
    async function go(mode) {
      // 输入文件的错误：必须修好（一键修复 / 全部自动修复），确认误报才能继续
      if (issues.some(i => i.level === 'error' && i.rule)) {
        const ins = files.filter(f => f.checked && checkable(f.name));
        const texts = await readTexts(ins);
        const g = await gateFiles(texts, { action: mode === 'upload' ? '上传' : '提交' });
        if (!g.ok) return;
        for (const n of g.changed) await api.fs.write(ins.find(f => f.name === n).path, g.files[n]);
        if (g.changed.length) emit('fs-changed');
      }
      const errs = issues.filter(i => i.level === 'error' && !i.rule);
      if (errs.length && !(await confirmDialog('提交前检查有错误', errs.map(e => '• ' + e.msg).join('\n') + '\n\n确定仍要继续吗？', { ok: '仍然继续', danger: true }))) return;
      fin({ script: ta.value, remoteDir: rIn.value.trim().replace(/\/+$/, ''), files, mode });
    }
    ta.oninput = recheck; rIn.oninput = recheck;
    const useCur = h('button', { class: 'btn sm', title: '把计算放到左下角远程面板当前所在的目录里', onclick: () => {
      const cur = state.remotePath[state.serverId];
      if (!cur || !isConnected()) return toast('先连接超算，并在左下角远程面板里进入目标目录', 'warn');
      rIn.value = `${cur.replace(/\/+$/, '')}/${safeSegment(basename(localDir))}`; recheck();
    } }, '放到远程面板当前目录');
    const browse = h('button', { class: 'btn sm primary', 'data-k': 'sub-browse', title: '在超算上浏览并选择父目录（会在其中建同名文件夹，也可以直接用选中的目录）', onclick: async () => {
      const { pickRemoteDir } = await import('./picker.js');
      const curv = rIn.value.trim().replace(/\/+$/, '');
      const r = await pickRemoteDir({ start: curv.includes('/') ? curv.replace(/\/[^/]+$/, '') : null, subName: safeSegment(basename(localDir)), title: '计算放到超算上的哪个目录' });
      if (r) { rIn.value = r.path; recheck(); }
    } }, icon('server'), '浏览超算…');
    const step = (n, title, ...body) => h('div', { class: 'sub-step' }, h('div', { class: 'num' }, String(n)), h('div', { class: 'grow' }, h('div', { class: 'st' }, title), ...body));
    // 本次提交的名称一目了然（作业名、输入、脚本、主要输出）
    const chip = (l, v, title = '') => (v ? h('div', { class: 'sub-id-it', title }, h('span', { class: 'dim' }, l), h('b', { class: 'mono' }, v)) : null);
    const ident = h('div', { class: 'sub-id' }, chip('作业名', meta.name), chip('输入', meta.input || (meta.software === 'vasp' ? 'INCAR · KPOINTS · POSCAR' : meta.software === 'multiwfn' ? 'mwfn_cmds.txt' : null)), chip('脚本', scriptName), chip('主要输出', meta.mainLog),
      meta.software === 'multiwfn' && meta.wavefunction ? chip('波函数', meta.wavefunction) : null,
      h('div', { class: 'dim small', style: { gridColumn: '1 / -1' } }, '名称不对？取消后在资源管理器里重命名，或在“新建计算”里改“计算名称 / 输入文件名 / 作业脚本名”。'));
    const left = h('div', { class: 'sub-left' }, ident,
      step(1, '连接超算', h('div', { class: 'muted' }, `${srv.username}@${srv.host}:${srv.port || 22}${srv.jump?.host ? `（经跳板机 ${srv.jump.host}）` : ''} · ${SCHED[sched] || sched}${profile.partition ? ' · 队列 ' + profile.partition : ''}`)),
      step(2, '在超算上建文件夹并上传勾选的文件', h('div', { class: 'sub-map' }, h('span', { class: 'dim' }, '本地'), h('span', { class: 'mono ell', title: localDir }, localDir)),
        h('div', { class: 'sub-map' }, h('span', { class: 'dim' }, '远程'), rIn, browse, useCur), fileBox,
        h('div', { class: 'dim small' }, '本地文件夹与远程文件夹的对应关系会记在 qf_calc.json 里，下次提交和下载结果都用同一个位置。')),
      meta.software === 'vasp' ? step(3, '在超算上拼接 POTCAR（内容不传回本机）', h('code', { class: 'mono sub-cmd' }, potcarPlan(meta.potcar.order, { root: profile.potcarRoot, map: potcarMap() }).command)) : null,
      step(meta.software === 'vasp' ? 4 : 3, '进入该目录并提交', cmdBox, h('div', { class: 'dim small' }, '选“只上传”则会在底部终端里 cd 到该目录并输入这条命令，由你确认后回车。')),
      step(meta.software === 'vasp' ? 5 : 4, '跟踪', h('div', { class: 'muted' }, `作业号记录在“作业”面板，连接时每 60 秒查询一次${sched === 'lsf' ? '（bjobs）' : sched === 'pbs' ? '（qstat）' : sched === 'slurm' ? '（squeue / sacct）' : ''}；结束后可一键下载结果。`)));
    const right = h('div', { class: 'sub-right' }, h('div', { class: 'sub-head' }, `作业脚本 ${scriptName}`, h('span', { class: 'dim' }, '（可直接修改，提交时保存到本地）')), ta,
      h('div', { class: 'sub-head' }, '提交前检查'), checks);
    const m = modal({ title: `提交到超算 · ${meta.name}（${SOFTWARE[meta.software]?.label || meta.software}${meta.label ? ' · ' + meta.label : ''}）`, width: 1080, className: 'submit-modal', onClose: () => fin(null),
      body: h('div', { class: 'sub-grid' }, left, right),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), h('span', { class: 'grow' }), btnUp, btnGo] });
    renderFiles(); recheck();
  });
}

// 远程面板里直接提交某个脚本（文件已经在超算上）：cd 到脚本所在目录执行提交命令
export async function submitRemoteScript(remotePath, { sid = state.serverId } = {}) {
  const profile = mergeProfile(profileOf(sid)); const srv = server(sid);
  const dir = remotePath.replace(/\/[^/]+$/, '') || '/'; const name = basename(remotePath);
  const cmd = submitCommand(profile.scheduler, name);
  if (!(await ensureConnected(sid))) return null;
  let text = ''; try { text = (await api.ssh.read(sid, remotePath, { maxBytes: 200000 })).text; } catch { /* */ }
  const iss = checkScript(text, { scheduler: profile.scheduler, coresPerNode: profile.coresPerNode, memPerNodeGB: profile.memPerNodeGB });
  const block = iss.some(i => i.level === 'error' && /危险/.test(i.msg));
  if (block) { toast('脚本包含危险命令，已阻止提交：' + iss.find(i => /危险/.test(i.msg)).msg, 'error', 8000); return null; }
  const ok = await confirmDialog('提交远程脚本', `将在 ${srv?.name || srv?.host} 上执行：\n\ncd ${dir} && ${cmd}${iss.length ? '\n\n检查提示：\n' + iss.map(i => '• ' + i.msg).join('\n') : ''}`, { ok: '提交', danger: iss.some(i => i.level === 'error') });
  if (!ok) return null;
  const r = await api.ssh.exec(sid, `chmod +x ${shFile(name)} 2>/dev/null; ${cmd}`, { cwd: dir });
  const jobId = parseSubmitOutput(profile.scheduler, r.stdout + '\n' + r.stderr);
  if (!jobId) { const msg = submitHelp(profile.scheduler, `${r.stdout || ''}\n${r.stderr || ''}`.trim()); log('提交失败：' + msg, 'error'); toast(msg, 'error', 12000); return null; }
  let sw = 'unknown', mainLog = 'job.log';
  try {
    const { entries } = await api.ssh.list(sid, dir); const names = entries.map(e => e.name);
    sw = inferSoftware(names) || 'unknown';
    const gjf = names.find(n => /\.(gjf|com)$/i.test(n));
    mainLog = sw === 'gaussian' && gjf ? gjf.replace(/\.(gjf|com)$/i, '.log') : sw === 'vasp' ? 'OUTCAR' : sw === 'xtb' ? (/crest/.test(text) ? 'crest.out' : 'xtb.out') : sw === 'multiwfn' ? 'multiwfn.out' : `${name}.log`;
  } catch { /* */ }
  const job = { id: jobId, server: sid, serverName: srv?.name || srv?.host, scheduler: profile.scheduler, name: readJobScript(text).name || basename(dir), software: sw, label: '',
    localDir: null, remoteDir: dir, mainLog, outputs: [], state: 'queued', submitted: Date.now(), updated: Date.now(), by: 'user', script: name, walltime: readJobScript(text).walltime || '' };
  state.jobs.unshift(job); await save(); render();
  if (state.root) await api.provenance.append(state.root, { action: 'submit-remote', jobId, server: srv?.host, remoteDir: dir, command: cmd });
  log(`已提交作业 ${jobId}：cd ${dir} && ${cmd}`, 'ok'); toast(`已提交作业 ${jobId}`, 'ok'); emit('panel', 'jobs');
  setTimeout(() => refreshJobs({ quiet: true }), 3000);
  return job;
}

// ---------- 状态 ----------
let refreshing = null;
export function refreshJobs(opts = {}) {
  if (refreshing) return refreshing;
  refreshing = doRefresh(opts).finally(() => { refreshing = null; });
  return refreshing;
}
async function doRefresh({ quiet = false } = {}) {
  const byServer = {};
  for (const j of state.jobs) if (ACTIVE.has(j.state)) (byServer[j.server] ||= []).push(j);
  for (const [sid, jobs] of Object.entries(byServer)) {
    if (!isConnected(sid)) { if (!quiet) toast(`服务器 ${jobs[0].serverName} 未连接，无法刷新作业状态`, 'warn'); continue; }
    const sched = jobs[0].scheduler || mergeProfile(profileOf(sid)).scheduler;
    try {
      const r = await api.ssh.exec(sid, statusCommand(sched), { timeout: 30000 });
      const q = new Map(parseStatus(sched, r.stdout).map(x => [String(x.id).split('.')[0], x]));
      const gone = [];
      for (const j of jobs) {
        const s = q.get(String(j.id));
        if (s) { j.state = s.state; j.elapsed = s.elapsed; j.reason = s.reason; j.updated = Date.now(); } else gone.push(j);
      }
      if (gone.length) {
        const hc = historyCommand(sched, gone.map(j => j.id));
        let hist = new Map();
        if (hc) { const hr = await api.ssh.exec(sid, hc, { timeout: 30000 }); hist = new Map(parseHistory(sched, hr.stdout).map(x => [String(x.id).split('.')[0], x])); }
        for (const j of gone) {
          const s = hist.get(String(j.id));
          j.state = s && s.state !== 'unknown' ? s.state : 'done'; if (s?.elapsed) j.elapsed = s.elapsed; j.updated = Date.now();
          await inspectFinished(j);
        }
      }
    } catch (e) { if (!quiet) toast('刷新作业状态失败：' + e.message, 'error'); log('刷新作业状态失败：' + e.message, 'error'); }
  }
  await save(); render();
  if (!quiet) toast('作业状态已刷新', 'ok', 1500);
}
// 作业离开队列后读取主日志末尾判断计算本身是否成功
async function inspectFinished(j) {
  let hasLog = false;
  try {
    const r = await api.ssh.read(j.server, `${j.remoteDir}/${j.mainLog}`, { maxBytes: 400000, tail: true });
    hasLog = true;
    const a = analyzeFile(j.mainLog, r.text, {});
    const err = (a.issues || []).find(i => i.level === 'error');
    j.result = (a.summary || '').split('\n').slice(0, 2).join(' · ').slice(0, 160);
    if (err && j.state === 'done') { j.state = 'failed'; j.result = '计算出错：' + err.title; }
  } catch { if (j.state === 'done') j.state = 'failed'; }
  // 没有主日志或程序以非零退出码结束：读调度系统输出和 vasp.out 末尾，说清楚真正的原因（而不只是“找不到 OUTCAR”）
  j.diagnosis = null;
  try {
    const pr = await api.ssh.exec(j.server, failureProbeCommand(j), { timeout: 30000 });
    const d = diagnoseFailure(pr.stdout);
    if (d && (!hasLog || (d.exit != null && d.exit !== 0))) {
      j.diagnosis = { title: d.title, fix: d.fix, exit: d.exit, count: d.count };
      if (j.state === 'done') j.state = 'failed';   // 用户取消、超时等状态保留，只补充原因
      j.result = `${hasLog ? '' : `没有生成 ${j.mainLog}：`}${d.title}${d.count > 1 ? `（${d.count} 个进程都报了这个错）` : ''}${d.exit != null ? `，退出码 ${d.exit}` : ''}`;
    }
  } catch { /* 诊断失败不影响状态 */ }
  if (!hasLog && !j.diagnosis) j.result = j.result || `没有生成主日志 ${j.mainLog}（看调度系统输出文件 *-${j.id}.out 了解原因）`;
  const ok = j.state === 'done';
  toast(`作业 ${j.id}（${j.name}）${ok ? '已完成' : STATE_LABEL[j.state] || j.state}${j.result ? '：' + j.result.slice(0, 80) : ''}${j.diagnosis ? '\n怎么办：' + j.diagnosis.fix : ''}`, ok ? 'ok' : 'error', j.diagnosis ? 15000 : 8000);
  log(`作业 ${j.id} ${STATE_LABEL[j.state]}：${j.result || ''}${j.diagnosis ? `。怎么办：${j.diagnosis.fix}` : ''}`, ok ? 'ok' : 'error');
  try { if (document.hidden) new Notification('化境 PEScape', { body: `作业 ${j.id} ${STATE_LABEL[j.state]}：${j.name}` }); } catch { /* */ }
}
function globRe(p) { return new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$'); }
export async function downloadResults(j) {
  if (!(await ensureConnected(j.server))) return;
  const { entries } = await api.ssh.list(j.server, j.remoteDir);
  const pats = [...(j.outputs || []), j.mainLog, 'CONTCAR', 'XDATCAR', '*.fchk', '*.out', '*.err', 'xtbopt.xyz', 'crest_*.xyz', 'crest.energies', '*.cub', '*.cube', 'spectrum_*.txt', 'charges', 'wbo',
    ...(j.software === 'multiwfn' ? ['*.txt', '*.pdb', '*.png', '*.ps', '*.wfn', '*.molden', '*.mwfn', '*.pqr'] : [])].filter(Boolean).map(globRe);
  const pick = entries.filter(e => e.type === 'file' && pats.some(r => r.test(e.name)) && !/^POTCAR/i.test(e.name) && e.size < 2 * 1024 ** 3);
  // 输出在子目录里的（CREST QCG 的 grow/、ensemble/）：整个子目录一起下载
  const subDirs = [...new Set((j.outputs || []).filter(o => o.includes('/')).map(o => o.split('/')[0]))];
  pick.push(...entries.filter(e => e.type === 'dir' && subDirs.includes(e.name)));
  if (!pick.length) { toast('远程目录中没有找到结果文件', 'warn'); return; }
  // 从远程面板直接提交的作业没有对应的本地目录：放到项目里同名文件夹
  const target = j.localDir || (state.root ? joinPath(state.root, safeSegment(basename(j.remoteDir))) : await api.dialog.openFolder());
  if (!target) return;
  const prev = state.serverId; state.serverId = j.server;
  try { await download(pick.map(e => ({ path: `${j.remoteDir}/${e.name}`, name: e.name, type: e.type === 'dir' ? 'dir' : 'file' })), target, { quiet: true }); }
  finally { state.serverId = prev; }
  if (!j.localDir) { j.localDir = target; await save(); }
  log(`已下载 ${pick.length} 个结果文件到 ${relPath(state.root, target) || target}：${pick.map(e => e.name).slice(0, 12).join('、')}${pick.length > 12 ? ' …' : ''}`, 'ok'); toast(`已下载 ${pick.length} 个结果文件到 ${relPath(state.root, target) || target}`, 'ok', 6000);
  emit('fs-changed');
}
export async function cancelJob(j) {
  // 只有用户点击才会取消（巡检从不自动取消或重新提交）
  if (!(await confirmDialog('取消作业', `确定取消作业 ${j.id}（${j.name}）吗？`, { ok: '取消作业', danger: true }))) return;
  if (!(await ensureConnected(j.server))) return;
  const r = await api.ssh.exec(j.server, cancelCommand(j.scheduler, j.id));
  if (r.code === 0) { j.state = 'cancelled'; j.updated = Date.now(); await save(); render(); toast(`已取消 ${j.id}`, 'ok'); }
  else toast('取消失败：' + (r.stderr || r.stdout), 'error');
}

// ---------- 面板 ----------
export function render() {
  const v = $('#jobs-view'); if (!v) return;
  v.innerHTML = '';
  const bar = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', padding: '6px 10px', borderBottom: '1px solid var(--border)', position: 'sticky', top: 0, left: 0, background: 'var(--panel)', zIndex: 1 } },
    h('b', {}, '作业'), h('span', { class: 'muted' }, state.root ? `${state.jobs.length} 条记录 · 状态每 60 秒刷新（连接时）` : '打开项目后显示作业记录'),
    h('span', { style: { flex: 1 } }), patrolBar(),
    h('button', { class: 'btn sm', onclick: () => refreshJobs() }, icon('refresh'), '刷新 (F5)'),
    h('button', { class: 'btn sm primary', onclick: () => submitDir(currentCalcDir()) }, icon('play'), '提交当前目录'));
  v.append(bar);
  if (!state.jobs.length) { v.append(h('div', { class: 'empty' }, '还没有提交过作业。用“新建计算”生成输入后点“提交作业”，或在资源管理器里右键计算目录 → 提交。')); return; }
  const t = h('table', { class: 'list' }, h('thead', {}, h('tr', {}, ...['作业号', '计算', '状态', '进度 / 巡检', '用时', '提交', '结果', '操作'].map(x => h('th', {}, x)))));
  const tb = h('tbody');
  for (const j of state.jobs) {
    const A = (label, fn, title) => h('button', { class: 'btn sm ghost', title: title || label, onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    const when = new Date(j.submitted); const pad = (n) => String(n).padStart(2, '0');
    tb.append(h('tr', { title: `${j.serverName || j.server}:${j.remoteDir}` },
      h('td', { class: 'mono' }, j.id), h('td', { style: { maxWidth: '220px' } }, h('div', {}, j.name), h('div', { class: 'dim', style: { fontSize: '11px' } }, `${SOFTWARE[j.software]?.label || j.software} · ${j.serverName || j.server}`)),
      h('td', {}, h('span', { class: 'state ' + j.state }, STATE_LABEL[j.state] || j.state), j.reason && j.state === 'queued' ? h('span', { class: 'muted' }, ' ' + j.reason) : null),
      patrolCell(j),
      h('td', { class: 'num' }, j.elapsed || ''), h('td', { class: 'num' }, `${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`), h('td', { class: 'job-result', style: { maxWidth: '260px', whiteSpace: 'normal', fontSize: '12px' }, title: (j.result || '') + (j.diagnosis ? '\n怎么办：' + j.diagnosis.fix : '') }, (j.result || '').slice(0, 90), j.diagnosis ? h('div', { class: 'dim', style: { marginTop: '2px' } }, '怎么办：' + j.diagnosis.fix.slice(0, 70) + (j.diagnosis.fix.length > 70 ? '…' : '')) : null),
      h('td', { class: 'acts' }, A('日志', () => openFile(`${j.remoteDir}/${j.mainLog}`, { remote: j.server, as: 'text', tail: true })),
        A('分析', () => openFile(`${j.remoteDir}/${j.mainLog}`, { remote: j.server, as: 'result' })),
        A('目录', async () => { state.serverId = j.server; if (await ensureConnected(j.server)) remoteGo(j.remoteDir); }),
        A('下载', () => downloadResults(j), '下载结果文件到本地计算目录（跳过 WAVECAR/CHGCAR/chk）'),
        A('AI', () => emit('ask-ai', { text: `作业 ${j.id}（${j.name}，${SOFTWARE[j.software]?.label}）当前状态：${STATE_LABEL[j.state]}。${patrolStatusText(j)}请读取 @remote:${j.remoteDir}/${j.mainLog} 诊断计算情况，并给出下一步建议。` }), '让 AI 诊断'),
        ACTIVE.has(j.state) ? A('取消', () => cancelJob(j)) : A('删除', async () => { state.jobs = state.jobs.filter(x => x !== j); await save(); render(); }, '删除这条记录（不影响服务器上的文件）')),
    ));
  }
  t.append(tb); v.append(t);
  emit('jobs-changed', state.jobs);
}
export const jobsSummary = () => {
  const c = { queued: 0, running: 0 };
  for (const j of state.jobs) if (c[j.state] != null) c[j.state]++;
  return c;
};
void on;
