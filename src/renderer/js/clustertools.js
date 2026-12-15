// 超算上的 xTB / CREST：检测是否可用，没有时一键安装到指定目录（默认是登录后进入的目录）。
// 安装包由本机从官方 GitHub 发布页下载（或选择已下载好的安装包），上传到超算后解压，
// 然后把集群配置里的环境设置（PATH / XTBPATH）改为新安装的位置。不需要 root 权限，也不需要超算能上外网。
import { h, icon, fmtSize } from './dom.js';
import { state, api, server, profileOf, log, on, bgSet, bgDone } from './state.js';
import { modal, toast, select } from './ui.js';
import { ensureConnected, isConnected } from './remote.js';
import { mergeProfile } from './calc.js';
import { detectCommand, parseDetect, profilePatch, envFromDetect, describe } from '../../core/tools.js';
export { describe };

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const lastDetect = new Map();          // sid → 结果（本次运行中缓存；加载命令改了就作废）
const envKey = (sid) => { const p = mergeProfile(profileOf(sid)); return JSON.stringify([p.modules.xtb, p.modules.crest, p.exe.xtb, p.exe.crest]); };
const asked = new Set();               // 本次运行中已经提示过安装的服务器
export const installRoot = (sid = state.serverId) => String(server(sid)?.startDir || '').trim() || state.connected?.[sid]?.home || '~';

export async function detectTools(sid = state.serverId, { dir = null, quiet = false } = {}) {
  if (!sid) throw new Error('还没有配置超算服务器');
  if (!(await ensureConnected(sid))) return null;
  const profile = mergeProfile(profileOf(sid));
  const r = await api.ssh.exec(sid, detectCommand(profile, dir || installRoot(sid)), { timeout: 90000 });
  const res = parseDetect(r.stdout);
  res.t = Date.now(); res.key = envKey(sid); lastDetect.set(sid, res);
  if (!quiet) log(`检测 xTB / CREST：xtb ${res.xtb.ok ? '可用 ' + (res.xtb.path || '') : '未找到'}；crest ${res.crest.ok ? '可用 ' + (res.crest.path || '') : '未找到'}`, res.xtb.ok && res.crest.ok ? 'ok' : 'warn');
  return res;
}
export const detected = (sid = state.serverId) => { const d = lastDetect.get(sid); return d && d.key === envKey(sid) ? d : null; };
// 装在目录里、但集群配置的加载命令找不到的 xTB / CREST：把加载命令改为该安装（不重新安装）。
// 返回写入的修改（{ modules, tools }），不需要修改时返回 null
export async function adoptInstalled(sid, det) {
  const patch = envFromDetect(det, mergeProfile(profileOf(sid)));
  if (!patch) return null;
  await saveToolEnv(sid, patch, patch.tools);
  for (const t of patch.tools) det[t].where = 'env';         // 之后再用缓存的检测结果时，不会重复写入
  det.key = envKey(sid);
  log(`已把 ${patch.tools.map(t => t === 'xtb' ? 'xTB' : 'CREST').join(' / ')} 的加载命令设为已安装的版本：${patch.tools.map(t => det[t].path).join('、')}`, 'ok');
  return patch;
}
// 提交 xTB / CREST 作业前检查一次。返回 false 表示用户取消；
// 返回字符串表示刚把已安装的程序写进集群配置，调用方应把这行环境设置补进已生成的作业脚本
export async function precheckXtb(sid, { crest = false } = {}) {
  let d = detected(sid);
  try { if (!d) d = await detectTools(sid, { quiet: true }); } catch { return true; }
  if (!d) return true;
  const need = crest ? ['crest', 'xtb'] : ['xtb'];
  if (need.some(t => d[t].ok && d[t].where === 'dir')) {
    const patch = await adoptInstalled(sid, d).catch(() => null);
    if (patch) return crest ? patch.modules.crest : patch.modules.xtb;
  }
  if (asked.has(sid)) return true;
  const miss = need.filter(t => !d[t].ok);
  if (!miss.length) return true;
  asked.add(sid);
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    const m = modal({ title: '超算上没有找到 ' + miss.join(' / '), width: 560, onClose: () => fin(true),
      body: h('div', { style: { lineHeight: 1.75 } }, h('div', {}, `在 ${server(sid)?.name || server(sid)?.host} 上没有找到可用的 ${miss.join('、')}（检查了集群配置里的 module / 可执行文件和 ${installRoot(sid)} 下的安装目录）。`),
        h('div', { class: 'muted' }, '可以一键安装到登录后进入的目录（本机下载官方安装包后上传，不需要超算能上外网），安装后自动更新集群配置。')),
      footer: [h('button', { class: 'btn', onclick: () => fin(false) }, '取消提交'), h('button', { class: 'btn', onclick: () => fin(true) }, '仍然提交'),
        h('button', { class: 'btn primary', onclick: async () => { fin(false); await openInstaller(sid, { tools: miss }); } }, icon('download2'), '安装…')] });
  });
}

// ---------- 安装对话框 ----------
// 安装可能要几分钟（下载 + 上传 + 解压）：关闭对话框不会中断，安装在后台继续，进度显示在底部状态栏，点击即可重新打开查看日志
let active = null;     // { sid, st, body, logBox, show } 正在进行的安装
export function openInstaller(sid = state.serverId, { dir = null, tools = ['xtb', 'crest'], onProfile = null } = {}) {
  if (active?.st.busy) { active.show(); return active.m; }
  const srv = server(sid);
  if (!srv) { toast('还没有配置超算服务器', 'warn'); return null; }
  const st = { dir: dir || installRoot(sid), want: { xtb: tools.includes('xtb'), crest: tools.includes('crest') }, touched: {}, src: 'github', variant: 'intel', files: { xtb: null, crest: null }, busy: false, det: null, adopted: {} };
  const body = h('div', { class: 'tools-form' });
  const logBox = h('pre', { class: 'summary tools-log hidden' });
  const say = (s, lv = '') => { logBox.classList.remove('hidden'); logBox.textContent += (logBox.textContent ? '\n' : '') + (lv === 'err' ? '✕ ' : lv === 'ok' ? '✓ ' : '· ') + s; logBox.scrollTop = logBox.scrollHeight; };
  let m = null;
  // 检测结果：已经能用的默认不再勾选“安装”（手动勾选可重装 / 升级）；
  // 装在目录里但加载命令还没指向它的，直接把加载命令填好，不必重新安装
  const useDet = async (d, { adopt = true } = {}) => {
    if (!d) return;
    st.det = d;
    for (const t of ['xtb', 'crest']) if (!st.touched[t] && tools.includes(t)) st.want[t] = !d[t].ok;
    const patch = adopt ? await adoptInstalled(sid, d).catch((e) => { say('填写加载命令失败：' + e.message, 'err'); return null; }) : null;
    if (patch) {
      for (const t of patch.tools) st.adopted[t] = true;
      say(`检测到已安装的 ${patch.tools.join(' / ')}，已填写集群配置的加载命令（不需要重新安装）：\n  ${patch.tools.map(t => `${t} → ${patch.modules[t]}`).join('\n  ')}`, 'ok');
      onProfile?.({ modules: patch.modules });
    }
    if (!st.busy) draw();
  };
  const draw = () => {
    body.innerHTML = '';
    const d = st.det;
    const statusRow = (t) => {
      const txt = !d ? '尚未检测' : st.adopted[t] ? `已安装在目录中：${d[t].path}${d[t].version ? '（' + d[t].version.slice(0, 60) + '）' : ''} · 已填写加载命令` : describe(d[t]);
      return h('div', { class: 'trow' }, h('b', {}, t === 'xtb' ? 'xTB' : 'CREST'), h('span', { class: 'st ' + (d ? (d[t].ok ? 'ok' : 'no') : 'dim'), title: txt }, txt),
        h('label', { class: 'inline', title: d?.[t].ok ? '已经可以使用；勾选后会重新下载安装（升级）' : '' }, h('input', { type: 'checkbox', checked: st.want[t], 'data-k': 'want-' + t, onchange: (e) => { st.want[t] = e.target.checked; st.touched[t] = true; } }), d?.[t].ok ? '重新安装' : '安装'));
    };
    const dirIn = h('input', { type: 'text', class: 'mono', value: st.dir, 'data-k': 'tools-dir', oninput: (e) => { st.dir = e.target.value.trim(); } });
    const src = select([['github', '自动下载：GitHub 官方最新版（由本机下载）'], ['file', '选择已下载好的安装包（.tar.xz）']], st.src, { 'data-k': 'tools-src' });
    src.onchange = () => { st.src = src.value; draw(); };
    const variant = select([['intel', 'Intel 编译版（一般兼容性更好）'], ['gnu', 'GNU 编译版']], st.variant); variant.onchange = () => { st.variant = variant.value; };
    const fileRow = (t) => h('div', { class: 'tf-file' }, h('span', { class: 'mono' + (st.files[t] ? '' : ' dim'), title: st.files[t]?.path || '' }, st.files[t]?.name || '未选择'),
      h('button', { class: 'btn sm', onclick: async () => { const r = await api.dialog.openFile([{ name: '安装包', extensions: ['xz', 'gz', 'tgz'] }]); if (!r?.[0]) return; try { st.files[t] = await api.tools.localPackage(r[0]); draw(); } catch (e) { toast(e.message, 'error'); } } }, '选择…'));
    const L = (t) => h('label', { class: 'tl' }, t);
    const hint = (t) => h('div', { class: 'hint tf-hint' }, t);
    body.append(
      h('div', { class: 'tools-box' }, statusRow('xtb'), statusRow('crest'),
        h('div', { class: 'tb-foot' }, h('button', { class: 'btn sm', disabled: st.busy, onclick: async () => { try { await useDet(await detectTools(sid, { dir: st.dir })); } catch (e) { toast(e.message, 'error'); } } }, icon('refresh'), '重新检测'),
          h('span', { class: 'dim' }, `服务器：${srv.name || srv.host}`))),
      h('div', { class: 'tf' },
        L('安装到'), dirIn, hint('默认是“登录后进入的目录”。会在其中新建 xtb-版本号 / crest-版本号 文件夹，不影响其他文件'),
        L('安装包来源'), src,
        st.src === 'file' && st.want.xtb ? [L('xTB 安装包'), fileRow('xtb')] : null,
        st.src === 'file' && st.want.crest ? [L('CREST 安装包'), fileRow('crest')] : null,
        st.src === 'file' ? hint('在 github.com/grimme-lab/xtb 与 github.com/crest-lab/crest 的 Releases 页面下载 Linux 版 .tar.xz') : null,
        st.want.crest && st.src === 'github' ? [L('CREST 版本'), variant] : null,
        hint('xTB 与 CREST 均为 LGPL-3.0 开源软件，由 Grimme 课题组发布；本软件只负责下载官方安装包并上传到你的账号目录。')),
      logBox);
  };
  let goBtn = null, closeBtn = null;
  const setProg = (t) => { st.prog = t; if (goBtn) goBtn.textContent = t; bgSet('tools-install', { label: '安装 xTB / CREST', progress: t, open: () => show() }); };
  const run = async (btn) => {
    if (st.busy) return;
    const which = ['xtb', 'crest'].filter(t => st.want[t]);
    if (!which.length) { toast(st.det && st.det.xtb.ok && st.det.crest.ok ? 'xTB 和 CREST 都已经可以使用；要重新安装（升级）请勾选对应的“重新安装”' : '请至少勾选一个要安装的程序', 'warn'); return; }
    if (!st.dir) { toast('请填写安装目录', 'warn'); return; }
    if (st.src === 'file') for (const t of which) if (!st.files[t]) { toast(`请选择 ${t} 的安装包`, 'warn'); return; }
    st.busy = true; btn.disabled = true; if (closeBtn) closeBtn.textContent = '后台运行'; setProg('安装中…');
    const done = {};
    try {
      if (!(await ensureConnected(sid))) throw new Error('未连接超算');
      // 安装目录（~ 展开为主目录）
      const r0 = await api.ssh.exec(sid, `D=${shq(st.dir)}; case "$D" in "~") D="$HOME";; "~/"*) D="$HOME/\${D#\\~/}";; esac; mkdir -p "$D" && cd "$D" && pwd`, { timeout: 30000 });
      const base = (r0.stdout || '').trim().split('\n').pop();
      if (r0.code !== 0 || !base) throw new Error('无法创建或进入安装目录：' + (r0.stderr || '').trim());
      say(`安装目录：${base}`);
      for (const t of which) {
        let pkg;
        if (st.src === 'file') { pkg = st.files[t]; say(`使用本机安装包 ${pkg.name}（${fmtSize(pkg.size)}）`); }
        else {
          say(`查询 ${t} 的最新版本…`);
          const info = await api.tools.latest(t, st.variant);
          say(`${t} ${info.version}：${info.name}（${fmtSize(info.size)}），开始下载…`);
          setProg(`下载 ${t}…`);
          const off = api.ssh.onProgress((p) => { if (p.tag === 'tools' && p.total) setProg(`下载 ${t} ${Math.round(p.transferred / p.total * 100)}%`); else if (p.tag === 'tools-up' && p.total) setProg(`上传 ${t} ${Math.round(p.transferred / p.total * 100)}%`); });
          try { const d = await api.tools.download(info); pkg = { ...info, path: d.path }; say(d.cached ? '使用已下载的缓存' : '下载完成', 'ok'); } finally { off?.(); }
        }
        const ver = String(pkg.version || 'local').replace(/[^\w.+-]/g, '') || 'local';
        const sub = `${base}/${t}-${ver}`;
        setProg(`上传 ${t}…`);
        const offUp = api.ssh.onProgress((p) => { if (p.tag === 'tools-up' && p.total) setProg(`上传 ${t} ${Math.round(p.transferred / p.total * 100)}%`); });
        try { await api.ssh.upload(sid, pkg.path, `${sub}/${pkg.name}`, 'tools-up'); } finally { offUp?.(); }
        say(`已上传到 ${sub}/`, 'ok');
        setProg(`解压 ${t}…`);
        const n = shq(pkg.name);
        const ex = await api.ssh.exec(sid, `cd ${shq(sub)} && { tar -xf ${n} 2>/dev/null || tar -xJf ${n} 2>/dev/null || { xz -dc ${n} | tar -xf - ; } || tar -xzf ${n}; } && rm -f -- ${n} && echo QF_EXTRACTED`, { timeout: 600000 });
        if (!/QF_EXTRACTED/.test(ex.stdout)) throw new Error(`解压 ${pkg.name} 失败：${(ex.stderr || ex.stdout || '').trim().split('\n').slice(-2).join(' ')}（超算上需要 tar 与 xz）`);
        const fr = await api.ssh.exec(sid, `cd ${shq(sub)} && f=$(find "$PWD" -maxdepth 4 -type f ${t === 'xtb' ? "-path '*/bin/xtb'" : "-name crest"} | head -n 1); [ -n "$f" ] && chmod +x "$f" && echo "@@BIN $f" && { T=$(mktemp -d 2>/dev/null || echo /tmp); ( cd "$T" && timeout 25 "$f" --version 2>&1 | grep -m1 -iE 'version|GLIBC|error' ); [ "$T" != /tmp ] && rm -rf -- "$T"; } ; ${t === 'xtb' ? 'echo "@@SHARE $(dirname "$(dirname "$f")")/share/xtb"' : 'true'}`, { timeout: 60000 });
        const bin = (fr.stdout.match(/@@BIN (.+)/) || [])[1]?.trim();
        if (!bin) throw new Error(`解压后没有找到 ${t} 可执行文件（请确认安装包是 Linux 版）`);
        const vline = fr.stdout.split('\n').find(l => /version|GLIBC|error/i.test(l) && !/^@@/.test(l)) || '';
        if (/GLIBC|error while loading|cannot execute/i.test(vline)) say(`${t} 无法在该超算上运行：${vline.trim()}。可以换另一种编译版，或用 conda 安装（conda install -c conda-forge ${t}）`, 'err');
        else say(`${t} 可执行文件：${bin}${vline ? '（' + vline.replace(/^[\s*|]+/, '').trim().slice(0, 80) + '）' : ''}`, 'ok');
        done[t] = { bin, dir: bin.replace(/\/[^/]+$/, ''), share: t === 'xtb' ? (fr.stdout.match(/@@SHARE (.+)/) || [])[1]?.trim() : null, ok: !/GLIBC|error while loading|cannot execute/i.test(vline) };
      }
      // 更新集群配置的环境设置
      const patch = await applyProfile(sid, done);
      if (patch) { say('已更新集群配置：' + Object.entries(patch.modules).map(([k, v]) => `${k} → ${v}`).join('；'), 'ok'); onProfile?.(patch); }
      st.det = await detectTools(sid, { dir: base }).catch(() => st.det);
      for (const t of which) st.touched[t] = false;
      if (st.det) for (const t of ['xtb', 'crest']) st.want[t] = !st.det[t].ok;
      draw(); say('完成。新建的 xTB / CREST 计算会使用新安装的程序；已经生成的 job.sh 可在作业脚本里重新生成或手动修改环境行。', 'ok');
      toast('xTB / CREST 安装完成', 'ok');
      log(`已在 ${base} 安装 ${Object.keys(done).join('、')}`, 'ok');
      st.result = 'ok';
    } catch (e) { say(e.message, 'err'); toast('安装失败：' + e.message.split('\n')[0], 'error', 8000); log('安装 xTB / CREST 失败：' + e.message, 'error'); st.result = 'err'; }
    finally {
      st.busy = false; st.prog = null;
      if (goBtn) { goBtn.disabled = false; goBtn.textContent = '开始安装'; }
      if (closeBtn) closeBtn.textContent = '关闭';
      // 对话框已关闭（在后台安装）：状态栏保留结果 20 秒，点击可查看日志
      if (!m?.back?.isConnected) { bgSet('tools-install', { label: st.result === 'ok' ? 'xTB / CREST 安装完成' : 'xTB / CREST 安装失败', kind: st.result === 'ok' ? 'ok' : 'err', open: () => show() }); setTimeout(() => { if (!st.busy) { bgDone('tools-install'); if (active?.st === st && !m?.back?.isConnected) active = null; } }, 20000); }
      else bgDone('tools-install');
      try { if (document.hidden) new Notification('化境 PEScape', { body: st.result === 'ok' ? 'xTB / CREST 安装完成' : 'xTB / CREST 安装失败' }); } catch { /* */ }
    }
  };
  // 显示（或重新显示）对话框：同一个 body / 日志节点，安装进行中关闭只会把它放到后台
  const show = () => {
    if (m?.back?.isConnected) return;
    goBtn = h('button', { class: 'btn primary', 'data-k': 'tools-go', disabled: st.busy, onclick: (e) => run(e.currentTarget) }, st.busy ? (st.prog || '安装中…') : '开始安装');
    m = modal({ title: '在超算上安装 xTB / CREST', body, width: 640, className: 'tools-modal',
      onClose: () => {
        if (st.busy) { toast('安装在后台继续进行，进度见底部状态栏，点击可重新打开', 'info', 6000); bgSet('tools-install', { label: '安装 xTB / CREST', progress: st.prog || '进行中', open: () => show() }); }
        else { bgDone('tools-install'); if (active?.st === st) active = null; }
      },
      footer: [h('span', { class: 'muted', style: { marginRight: 'auto', fontSize: '12px' } }, '关闭窗口不会中断安装'), (closeBtn = h('button', { class: 'btn', onclick: () => m.close() }, st.busy ? '后台运行' : '关闭')), goBtn] });
    active.m = m;
    if (!st.busy) bgDone('tools-install');
  };
  active = { sid, st, body, logBox, show, m: null };
  show();
  draw();
  // 每次打开都重新检测一次（安装目录可能刚手动改过），先显示上次的结果
  if (detected(sid)) useDet(detected(sid), { adopt: false });
  if (isConnected(sid)) detectTools(sid, { dir: st.dir, quiet: true }).then(useDet).catch(() => {});
  return m;
}
// 把 xTB / CREST 的加载命令写入站点的集群配置（只改 modules 与对应程序的可执行文件名）
async function saveToolEnv(sid, patch, toolsChanged) {
  const servers = state.settings.servers.map(s => s.id !== sid ? s : { ...s, profile: { ...s.profile,
    modules: { ...(s.profile?.modules || {}), ...patch.modules }, exe: { ...(s.profile?.exe || {}), ...Object.fromEntries(toolsChanged.map(k => [k, k])) } } });
  await api.settings.replace('servers', servers); state.settings.servers = servers;
}
async function applyProfile(sid, done) {
  if (!Object.keys(done).length) return null;
  const p = profilePatch(done, mergeProfile(profileOf(sid)));
  await saveToolEnv(sid, p, Object.keys(done));
  return { modules: p.modules };
}
on('conn', ({ id, connected }) => { if (!connected) lastDetect.delete(id); });
