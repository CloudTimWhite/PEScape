// 在本机运行 Multiwfn（超算上一般没有安装）：
//   ① 检查波函数文件，没有时从超算下载（.chk 先在超算上用 formchk 转成 .fchk）或从本机选择
//   ② 显示将要执行的命令并确认 ③ 运行，实时显示输出末尾，可以停止 ④ 写出 multiwfn.out 并打开分析
import { h, icon, basename, dirname, joinPath, relPath, fmtSize } from './dom.js';
import { state, api, emit, server, profileOf, log } from './state.js';
import { modal, toast, confirmDialog, select } from './ui.js';
import { isConnected, ensureConnected, download } from './remote.js';
import { openFile } from './editor.js';
import { mergeProfile } from './calc.js';

export const mwfnSettings = () => ({ mode: 'local', exe: '', threads: 0, ...(state.settings?.local?.multiwfn || {}) });
export const multiwfnLocal = () => mwfnSettings().mode !== 'remote';
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
let seq = 0;

async function exists(p) { try { return await api.fs.exists(p); } catch { return false; } }
// 拼接并消去 . 与 ..（Windows 与 Linux 路径都适用）
export function normJoin(base, rel) {
  const sp = String(base).includes('\\') && !String(base).includes('/') ? '\\' : '/';
  const parts = String(base).split(/[\\/]+/);
  for (const seg of String(rel).split(/[\\/]+/)) { if (!seg || seg === '.') continue; if (seg === '..') { if (parts.length > 1) parts.pop(); } else parts.push(seg); }
  return parts.join(sp) || sp;
}

// from 目录到 to 文件的相对路径（Windows / Linux 路径都适用）
export function relFrom(fromDir, to) {
  const A = String(fromDir).split(/[\\/]+/).filter(Boolean), B = String(to).split(/[\\/]+/).filter(Boolean);
  if (A[0] !== B[0]) return to;
  let i = 0; while (i < A.length && i < B.length - 1 && A[i].toLowerCase() === B[i].toLowerCase()) i++;
  return [...Array(A.length - i).fill('..'), ...B.slice(i)].join('/') || basename(to);
}
export async function runMultiwfnLocal(localDir, meta, { auto = false, by = 'user' } = {}) {
  const S = mwfnSettings();
  if (!S.exe) {
    const go = await confirmDialog('本机运行 Multiwfn', '还没有设置本机 Multiwfn 程序。\n\n请先从 Multiwfn 官网（sobereva.com/multiwfn）下载解压，然后在“设置 → 本机程序”中选择 Multiwfn.exe。\n如果超算上装有 Multiwfn，也可以在那里把运行位置改为“超算”。', { ok: '打开设置' });
    if (go) emit('open-settings', 'local');
    return null;
  }
  // 波函数：计算目录里的文件名、上级目录的 ../xxx.fchk（向导“Gaussian 计算目录”来源）、项目里其他位置，或超算上的完整路径
  const raw = String(meta.wavefunction || 'job.fchk').trim();
  const remoteSrc = /^(\/|~\/)/.test(raw) ? raw : null;
  let wfAbs = remoteSrc ? joinPath(localDir, basename(raw)) : normJoin(localDir, raw);
  let input = '';
  try { input = (await api.fs.read(joinPath(localDir, 'mwfn_cmds.txt'))).text; } catch { toast('计算目录里缺少 mwfn_cmds.txt（命令序列）', 'error'); return null; }
  if (!(await exists(wfAbs))) {
    const got = await fetchWavefunction(localDir, meta, wfAbs, remoteSrc);
    if (!got) return null;
    wfAbs = got;
  }
  // 传给 Multiwfn 的相对路径（计算目录为起点）；位置变了就记进 qf_calc.json，下次直接用
  const wf = relFrom(localDir, wfAbs);
  if (wf !== raw) { try { const mp = joinPath(localDir, 'qf_calc.json'); const mm = JSON.parse((await api.fs.read(mp)).text); mm.wavefunction = wf; await api.fs.write(mp, JSON.stringify(mm, null, 2) + '\n'); meta = { ...meta, wavefunction: wf }; } catch { /* 没有 qf_calc.json */ } }
  const out = 'multiwfn.out';
  if (!auto) {
    const ok = await confirmDialog('在本机运行 Multiwfn', `目录：${relPath(state.root, localDir) || localDir}\n命令：${basename(S.exe)} ${wf} -nt ${S.threads || '自动'} < mwfn_cmds.txt > ${out}\n\n命令序列（${input.trim().split(/\n/).length} 行）：${input.trim().split(/\n/).slice(0, 12).join(' ')}${input.trim().split(/\n/).length > 12 ? ' …' : ''}`, { ok: '开始运行' });
    if (!ok) return null;
  }
  return runWithProgress(localDir, meta, { wf, input, out, by });
}

// 计算目录里没有波函数文件：选择“本机已有的文件”（.chk 需确认 formchk）或“从超算下载”（问清下载到哪个文件夹、叫什么名字）
const WFN = /\.(fchk|fch|wfn|wfx|molden|mwfn|chk)$/i;
async function listDir(d) { try { return (await api.fs.list(d)).entries; } catch { return []; } }
async function fetchWavefunction(localDir, meta, wfAbs, remoteSrc = null) {
  const sid = meta.server || state.serverId;
  const profile = mergeProfile(profileOf(sid));
  const want = basename(wfAbs), stem = want.replace(/\.(fchk|fch|wfn|wfx|molden|chk)$/i, '');
  const root = String(state.root || '').replace(/[\\/]+$/, '');
  // ---- 本机候选：计算目录、上级目录、期望位置，以及项目里同名（不同扩展名）的文件 ----
  const local = [];
  const addL = (e) => { if (!local.some(x => x.path === e.path)) local.push(e); };
  for (const d of [...new Set([localDir, dirname(localDir), dirname(wfAbs)])]) for (const e of await listDir(d)) if (e.type !== 'dir' && WFN.test(e.name)) addL(e);
  // 项目里同名的文件（名字太通用的 job 不算，避免拿错别的计算的波函数）
  if (!/^(job|input|gaussian|calc|test)$/i.test(stem)) { try { const { listProjectFiles } = await import('./explorer.js'); for (const e of await listProjectFiles({ filter: (n) => WFN.test(n) && n.replace(/\.[^.]+$/, '') === stem, max: 40, depth: 8 })) addL(e); } catch { /* */ } }
  const rankL = (e) => (e.name.replace(/\.[^.]+$/, '') === stem ? 0 : 2) + (/\.chk$/i.test(e.name) ? 1 : 0) + (dirname(e.path) === localDir || dirname(e.path) === dirname(localDir) ? 0 : 0.5);
  local.sort((a, b) => rankL(a) - rankL(b));
  // ---- 超算候选目录：向导填写的路径、上级目录 / 计算目录记录的远程目录、最近的 Gaussian 作业目录 ----
  const dirs = [];
  if (remoteSrc) dirs.push(remoteSrc.replace(/\/[^/]+$/, ''));
  for (const d of [dirname(wfAbs), localDir]) { try { const pm = JSON.parse((await api.fs.read(joinPath(d, 'qf_calc.json'))).text); if (pm.remoteDir && !dirs.includes(pm.remoteDir)) dirs.push(pm.remoteDir); } catch { /* */ } }
  if (meta.remoteDir && !dirs.includes(meta.remoteDir)) dirs.push(meta.remoteDir);
  const { remoteDirFor } = await import('./jobs.js');
  if (sid && state.root) { const d = remoteDirFor(dirname(wfAbs), profile, sid); if (!dirs.includes(d)) dirs.push(d); }
  for (const j of state.jobs.filter(x => x.software === 'gaussian' && x.server === sid).slice(0, 8)) if (!dirs.includes(j.remoteDir)) dirs.push(j.remoteDir);

  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const st = { mode: local.length ? 'local' : 'remote', lsel: local[0] || null, rsel: null, remote: [], scanning: false, destDir: dirname(wfAbs), destName: want, formchkOk: true };
    const body = h('div', { class: 'wf2' });
    const msg = h('div', { class: 'hint wf2-msg' });
    const goBtn = h('button', { class: 'btn primary', 'data-k': 'wf-go', onclick: () => go(goBtn) }, '');
    const manual = h('input', { type: 'text', class: 'mono', placeholder: '或直接输入超算上的完整路径，如 ~/calc/opt/xxx.fchk 或 xxx.chk', 'data-k': 'mwfn-path', style: { width: '100%' } });
    manual.oninput = () => { st.rsel = null; const v = manual.value.trim(); if (v) { st.destName = basename(v).replace(/\.chk$/i, '.fchk'); } draw(false); };
    const rel = (p) => relPath(state.root, p) || p;
    const card = (mode, title, sub, content) => h('div', { class: 'wf2-card' + (st.mode === mode ? ' on' : ''), onclick: (e) => { if (st.mode !== mode && !e.target.closest('input,button,select,.wf2-it')) { st.mode = mode; draw(); } } },
      h('label', { class: 'wf2-ct' }, h('input', { type: 'radio', name: 'wf2', checked: st.mode === mode, onchange: () => { st.mode = mode; draw(); } }), h('b', {}, title), h('span', { class: 'dim' }, sub)), st.mode === mode ? content : null);
    const scanRemote = async () => {
      if (!sid || st.scanning) return; st.scanning = true; draw(false);
      try {
        if (!(await ensureConnected(sid))) throw new Error('未连接');
        const out = [];
        for (const d of dirs.slice(0, 10)) { let r; try { r = await api.ssh.list(sid, d); } catch { continue; } for (const e of r.entries) if (e.type !== 'dir' && WFN.test(e.name)) out.push({ path: `${d.replace(/\/+$/, '')}/${e.name}`, name: e.name, size: e.size, mtime: e.mtime }); }
        const rk = (e) => (e.name.replace(/\.[^.]+$/, '') === stem ? 0 : 2) + (/\.chk$/i.test(e.name) ? 1 : 0);
        st.remote = out.sort((a, b) => rk(a) - rk(b) || (b.mtime || 0) - (a.mtime || 0));
        if (!st.rsel && st.remote[0] && !manual.value.trim()) { st.rsel = st.remote[0]; st.destName = st.rsel.name.replace(/\.chk$/i, '.fchk'); }
      } catch (e) { msg.textContent = '扫描超算失败：' + e.message; }
      st.scanning = false; draw(false);
    };
    const draw = (keepScroll = true) => {
      void keepScroll;
      body.innerHTML = '';
      body.append(h('div', { class: 'wf-need' }, icon('file'), h('div', {}, h('div', {}, '这个 Multiwfn 计算需要波函数文件'), h('code', { class: 'mono' }, rel(wfAbs)),
        h('div', { class: 'dim' }, `计算目录：${rel(localDir)}。结果（multiwfn.out、cube 等）写在计算目录里。`))));
      // ① 本机已有
      const lchk = st.lsel && /\.chk$/i.test(st.lsel.name);
      const lbox = h('div', { class: 'wf2-body' },
        local.length ? h('div', { class: 'wf2-list', 'data-k': 'wf-local' }, ...local.map(e => h('div', { class: 'wf2-it' + (st.lsel?.path === e.path ? ' on' : ''), title: e.path, onclick: () => { st.lsel = e; draw(); } },
          h('span', { class: 'mono n' }, e.name), h('span', { class: 'dim d' }, dirname(rel(e.path)) === rel(e.path) ? '' : dirname(rel(e.path))), h('span', { class: 'dim' }, fmtSize(e.size)), /\.chk$/i.test(e.name) ? h('span', { class: 'b warn' }, '需 formchk') : h('span', {}))))
          : h('div', { class: 'muted' }, `计算目录、上级目录和项目里都没有找到 ${stem} 的波函数文件。`),
        lchk ? h('div', { class: 'wf2-ask' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.formchkOk, 'data-k': 'wf-formchk-ok', onchange: (e) => { st.formchkOk = e.target.checked; draw(); } }),
          `确认用 formchk 把 ${st.lsel.name} 转成 ${st.lsel.name.replace(/\.chk$/i, '.fchk')}？`),
          h('div', { class: 'dim' }, state.settings?.local?.formchk ? `使用本机 formchk：${state.settings.local.formchk}` : sid ? '本机没有设置 formchk（设置 → 本机程序）：会把 .chk 上传到超算的临时目录运行 formchk，再把 .fchk 下载到 .chk 旁边，并删除临时文件' : '本机没有设置 formchk，也没有配置超算：请在“设置 → 本机程序”里设置 formchk')) : null,
        h('div', { class: 'wf2-row' }, h('button', { class: 'btn sm', onclick: async () => {
          const r = await api.dialog.openFile([{ name: '波函数', extensions: ['fchk', 'fch', 'wfn', 'wfx', 'molden', 'mwfn', 'chk', '*'] }]);
          if (!r?.[0]) return;
          if (root && r[0].startsWith(root)) { const e = { path: r[0], name: basename(r[0]), size: (await api.fs.stat(r[0]))?.size || 0 }; local.unshift(e); st.lsel = e; draw(); return; }
          try { await api.fs.copy(r[0], localDir); const p = joinPath(localDir, basename(r[0])); toast(`已复制到 ${rel(p)}`, 'ok'); emit('fs-changed'); const e = { path: p, name: basename(p), size: 0 }; local.unshift(e); st.lsel = e; draw(); } catch (e) { msg.textContent = '复制失败：' + e.message; }
        } }, '从电脑中选择…'), h('span', { class: 'dim', style: { fontSize: '12px' } }, '项目外的文件会复制到计算目录')));
      body.append(card('local', '使用本机已有的文件', local.length ? `找到 ${local.length} 个` : '没有找到', lbox));
      // ② 从超算下载
      const rpath = manual.value.trim() || st.rsel?.path || '';
      const rchk = /\.chk$/i.test(rpath);
      const destFull = joinPath(st.destDir, st.destName || '');
      const nameIn = h('input', { type: 'text', class: 'mono', value: st.destName, 'data-k': 'wf-dest-name', oninput: (e) => { st.destName = e.target.value.trim(); destShow.textContent = rel(joinPath(st.destDir, st.destName)); } });
      const destShow = h('code', { class: 'mono' }, rel(destFull));
      const rbox = sid ? h('div', { class: 'wf2-body' },
        h('div', { class: 'wf2-row' }, h('span', { class: 'dim' }, st.scanning ? '正在扫描超算上的候选目录…' : st.remote.length ? `在 ${dirs.length} 个候选目录里找到 ${st.remote.length} 个文件` : '还没有扫描超算'), h('span', { style: { flex: 1 } }),
          h('button', { class: 'btn sm', onclick: scanRemote, disabled: st.scanning }, icon('refresh'), '扫描'),
          h('button', { class: 'btn sm', 'data-k': 'wf-browse', onclick: async () => { const { pickRemoteFile } = await import('./picker.js'); const r = await pickRemoteFile({ sid, start: dirs[0] || null }); if (r) { manual.value = ''; st.rsel = { path: r.path, name: r.name, size: r.size }; st.destName = r.name.replace(/\.chk$/i, '.fchk'); draw(); } } }, icon('server'), '浏览超算…')),
        h('div', { class: 'wf2-list', 'data-k': 'mwfn-src' }, ...st.remote.map(e => h('div', { class: 'wf2-it' + (!manual.value.trim() && st.rsel?.path === e.path ? ' on' : ''), title: e.path, onclick: () => { manual.value = ''; st.rsel = e; st.destName = e.name.replace(/\.chk$/i, '.fchk'); draw(); } },
          h('span', { class: 'mono n' }, e.path), h('span', { class: 'dim' }, fmtSize(e.size)), /\.chk$/i.test(e.name) ? h('span', { class: 'b warn' }, '需 formchk') : h('span', {})))),
        manual,
        rchk ? h('div', { class: 'wf2-ask' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.formchkOk, 'data-k': 'wf-formchk-ok', onchange: (e) => { st.formchkOk = e.target.checked; draw(); } }),
          `确认先在超算上运行 formchk，把 ${basename(rpath)} 转成 .fchk 再下载？`), h('div', { class: 'dim' }, '.chk 本身不下载（体积大、和本机不通用）；如果同目录已经有对应的 .fchk 就直接下载它')) : null,
        h('div', { class: 'wf2-dest' }, h('div', { class: 'wf2-h' }, '下载到本机'),
          h('div', { class: 'wf2-row' }, h('span', { class: 'dim lbl' }, '文件夹'), h('code', { class: 'mono grow' }, rel(st.destDir) || '（项目根目录）'),
            h('button', { class: 'btn sm', 'data-k': 'wf-dest-dir', onclick: async () => { const { pickFolderDialog } = await import('./savedlg.js'); const d = await pickFolderDialog({ title: '波函数下载到哪个文件夹', defaultDir: relPath(state.root, st.destDir) }); if (d) { st.destDir = d; draw(); } } }, icon('folder'), '更改…')),
          h('div', { class: 'wf2-row' }, h('span', { class: 'dim lbl' }, '文件名'), nameIn),
          h('div', { class: 'wf2-row' }, h('span', { class: 'dim lbl' }, '完整位置'), destShow),
          h('div', { class: 'dim', style: { fontSize: '11.5px' } }, '默认放在计算目录旁边（Multiwfn 会用相对路径读取，并记进 qf_calc.json）')))
        : h('div', { class: 'wf2-body muted' }, '还没有配置超算服务器');
      body.append(card('remote', '从超算下载', sid ? (server(sid)?.name || server(sid)?.host || '') : '未配置', rbox));
      body.append(msg);
      // 主按钮
      goBtn.textContent = st.mode === 'local' ? (lchk ? 'formchk 后使用' : '使用这个文件') : rchk ? 'formchk 并下载到本机' : '下载到本机';
      goBtn.disabled = st.mode === 'local' ? (!st.lsel || (lchk && !st.formchkOk)) : (!rpath || !st.destName || (rchk && !st.formchkOk));
    };
    async function go(b) {
      b.disabled = true; msg.className = 'hint wf2-msg';
      try {
        if (st.mode === 'local') {
          const e = st.lsel;
          if (!/\.chk$/i.test(e.name)) return fin(e.path);
          const fchk = e.path.replace(/\.chk$/i, '.fchk');
          if (state.settings?.local?.formchk) { msg.textContent = `正在本机运行 formchk ${e.name} …`; await api.local.formchk({ chk: e.path, fchk }); }
          else {
            if (!sid) throw new Error('没有设置本机 formchk，也没有配置超算');
            if (!(await ensureConnected(sid))) throw new Error('未连接超算');
            const home = state.connected?.[sid]?.home || '~';
            const tmp = `${home}/.qforge_tmp/formchk_${Date.now()}`;
            msg.textContent = `上传 ${e.name} 到超算临时目录…`;
            await api.ssh.upload(sid, e.path, `${tmp}/${e.name}`, 'wf-up');
            msg.textContent = '在超算上运行 formchk…';
            const r = await api.ssh.exec(sid, `${profile.modules.gaussian || ''} >/dev/null 2>&1; ${profile.exe.formchk || 'formchk'} ${shq(e.name)} ${shq(basename(fchk))}`, { cwd: tmp, timeout: 600000 });
            const ok = await api.ssh.stat(sid, `${tmp}/${basename(fchk)}`).catch(() => null);
            if (!ok) throw new Error('formchk 失败：' + ((r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' ') || '没有生成 .fchk'));
            msg.textContent = '下载 .fchk …';
            const prev = state.serverId; state.serverId = sid;
            try { await download([{ path: `${tmp}/${basename(fchk)}`, name: basename(fchk), type: 'file' }], dirname(fchk), { quiet: true }); } finally { state.serverId = prev; }
            await api.ssh.exec(sid, `rm -rf -- ${shq(tmp)}`, { timeout: 30000 }).catch(() => {});
          }
          log(`已用 formchk 生成 ${rel(fchk)}`, 'ok'); emit('fs-changed');
          return fin(fchk);
        }
        // 从超算下载
        if (!(await ensureConnected(sid))) throw new Error('未连接超算');
        let path = manual.value.trim() || st.rsel.path;
        path = await ensureFchk(sid, profile, path, msg);
        const dest = joinPath(st.destDir, st.destName);
        if (await exists(dest) && !(await confirmDialog('文件已存在', `${rel(dest)} 已存在，要覆盖吗？`, { ok: '覆盖', danger: true }))) { b.disabled = false; return; }
        msg.textContent = `正在下载 ${path} → ${rel(dest)} …`;
        const prev = state.serverId; state.serverId = sid;
        const tmpName = path.split('/').pop();
        try { await download([{ path, name: tmpName, type: 'file' }], st.destDir, { quiet: true }); } finally { state.serverId = prev; }
        if (tmpName !== st.destName) await api.fs.rename(joinPath(st.destDir, tmpName), dest);
        log(`已下载波函数 ${path} → ${rel(dest)}`, 'ok'); toast(`波函数已下载到 ${rel(dest)}`, 'ok', 6000); emit('fs-changed');
        fin(dest);
      } catch (err) { msg.textContent = '✕ ' + err.message; msg.className = 'hint wf2-msg bad'; b.disabled = false; }
    }
    const m = modal({ title: '准备波函数文件', body, width: 720, className: 'wf2-modal', onClose: () => fin(null), footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), goBtn] });
    draw();
    if (sid && isConnected(sid)) scanRemote();
  });
}
// 超算上：.chk → 确认后 formchk（同目录已有 .fchk 直接用）；其他文件原样
async function ensureFchk(sid, profile, path, msg) {
  const dir = path.replace(/\/[^/]+$/, '') || '.', name = path.split('/').pop();
  const tryStat = async (p) => { try { return await api.ssh.stat(sid, p); } catch { return null; } };
  if (/\.chk$/i.test(name) || !(await tryStat(path))) {
    const base = name.replace(/\.(chk|fchk|fch)$/i, '');
    const fchk = `${dir}/${base}.fchk`, chk = `${dir}/${base}.chk`;
    if (await tryStat(fchk)) return fchk;
    if (!(await tryStat(chk))) throw new Error(`超算上没有找到 ${path}（也没有 ${base}.chk）`);
    msg.textContent = `正在超算上运行 formchk ${base}.chk …`;
    const r = await api.ssh.exec(sid, `${profile.modules.gaussian || ''} >/dev/null 2>&1; ${profile.exe.formchk || 'formchk'} ${shq(base + '.chk')} ${shq(base + '.fchk')}`, { cwd: dir, timeout: 600000 });
    if (!(await tryStat(fchk))) throw new Error('formchk 转换失败：' + ((r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' ') || '没有生成 .fchk'));
    return fchk;
  }
  return path;
}

function runWithProgress(localDir, meta, { wf, input, out, by }) {
  const reqId = `mwfn-${Date.now()}-${++seq}`;
  const pre = h('pre', { class: 'summary run-tail' }, '正在启动 Multiwfn…');
  const stat = h('div', { class: 'dim' }, '');
  const t0 = Date.now();
  let bg = false;
  const tick = setInterval(() => { stat.textContent = `已运行 ${Math.round((Date.now() - t0) / 1000)} 秒`; }, 1000);
  const off = api.local.onProgress((p) => { if (p.reqId === reqId) { pre.textContent = p.tail; pre.scrollTop = pre.scrollHeight; } });
  const stopBtn = h('button', { class: 'btn danger', onclick: () => api.local.stop(reqId) }, '停止');
  const m = modal({ title: `本机 Multiwfn · ${meta.label || meta.name || basename(localDir)}`, body: h('div', {}, stat, pre), width: 720, className: 'run-modal',
    onClose: () => { bg = true; }, footer: [h('span', { class: 'muted', style: { marginRight: 'auto' } }, '关闭窗口不会停止计算，完成后会提醒'), stopBtn, h('button', { class: 'btn', onclick: () => { bg = true; m.close(); } }, '后台运行')] });
  log(`本机运行 Multiwfn：${relPath(state.root, localDir) || localDir}（${wf}）`);
  emit('local-run', { running: true });
  return api.local.runMultiwfn({ cwd: localDir, file: wf, input, out, reqId })
    .then(async (r) => {
      const ok = !r.stopped && (r.code === 0 || /Normal|Done|finished|q\b/i.test(r.tail) || r.bytes > 0);
      const { parseMultiwfnOutput } = await import('../../core/multiwfn.js');
      let parsed = null; try { parsed = parseMultiwfnOutput((await api.fs.read(joinPath(localDir, out), { maxBytes: 4 * 1048576, tail: true })).text); } catch { /* */ }
      const bad = r.stopped || (parsed && !parsed.normal);
      const sec = Math.round(r.ms / 1000);
      const msgTxt = r.stopped === 'timeout' ? '运行超时已停止' : r.stopped ? '已停止' : bad ? `Multiwfn 异常结束（${parsed?.errors?.[0] || '退出码 ' + r.code}）` : `Multiwfn 运行完成（${sec} 秒，${r.threads} 线程），结果在 ${relPath(state.root, localDir) || localDir}/`;
      toast(msgTxt, bad ? 'error' : 'ok', 6000); log(msgTxt + `：${relPath(state.root, localDir)}/${out}`, bad ? 'error' : 'ok');
      if (state.root) await api.provenance.append(state.root, { action: 'local-run', program: 'multiwfn', by, dir: relPath(state.root, localDir), file: wf, code: r.code, seconds: sec }).catch(() => {});
      emit('fs-changed');
      if (!m.back.isConnected || bg) { try { if (document.hidden) new Notification('化境 PEScape', { body: msgTxt }); } catch { /* */ } }
      m.close();
      if (!r.stopped) openFile(joinPath(localDir, out), { as: 'result' });
      return { local: true, ok: ok && !bad, ...r };
    })
    .catch((e) => { toast('本机运行失败：' + e.message, 'error', 8000); log('本机运行 Multiwfn 失败：' + e.message, 'error'); m.close(); return null; })
    .finally(() => { clearInterval(tick); off?.(); emit('local-run', { running: false }); });
}

// 资源管理器：在本机 Multiwfn 交互窗口中打开波函数文件
export async function openInMultiwfn(path) {
  if (!mwfnSettings().exe) { if (await confirmDialog('本机 Multiwfn', '还没有设置本机 Multiwfn 程序路径。', { ok: '打开设置' })) emit('open-settings', 'local'); return; }
  try { await api.local.openMultiwfn(path); toast('已在新窗口中打开 Multiwfn', 'ok', 2000); } catch (e) { toast('打开失败：' + e.message, 'error'); }
}
void icon; void dirname; void isConnected; void server;
