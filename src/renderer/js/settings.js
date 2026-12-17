// 设置：超算服务器与集群配置、AI 模型、POTCAR 映射、界面、关于与许可
import { h, $, icon, esc } from './dom.js';
import { state, api, emit, reloadSettings, log } from './state.js';
import { modal, toast, confirmDialog, select, contextMenu, combo } from './ui.js';
import { DEFAULT_PROFILE } from '../../core/scheduler.js';
import { checkLLMUrl, llmKeyName } from '../../core/net.js';
import { VASP_RECOMMENDED_POTCAR, POTCAR_SETS } from '../../core/elements.js';
import { mergeProfile } from './calc.js';
import { detectCluster, quickInfo } from './cluster.js';
import { logoSVG } from './logo.js';

const uid = () => 'srv_' + Math.random().toString(36).slice(2, 9);

export async function openSettings(section = 'servers') {
  await reloadSettings();
  const S = JSON.parse(JSON.stringify(state.settings));
  const nav = h('div', { class: 'wiz-nav' });
  const pane = h('div', { style: { padding: '16px 20px', overflow: 'auto' } });
  const SECTIONS = [['servers', '超算服务器'], ['ai', 'AI 模型'], ['patrol', '作业巡检'], ['local', '本机程序'], ['potcar', 'VASP POTCAR'], ['ui', '界面与安全'], ['about', '关于与许可']];
  let cur = section, curServer = S.servers[0]?.id || null;
  const pendingSecrets = {};
  const m = modal({ title: '设置', width: 'auto', body: h('div', { class: 'settings' }, nav, pane), footer: [
    h('span', { class: 'muted', style: { marginRight: 'auto' } }, state.info?.encryption ? '密码与 API 密钥使用系统钥匙串加密保存在本机' : '注意：系统不支持加密存储，密码只在本次运行中保存'),
    h('button', { class: 'btn', onclick: () => m.close() }, '取消'), h('button', { class: 'btn primary', onclick: () => saveAll(true) }, '保存')] });
  m.el.querySelector('.modal-body').style.padding = '0';

  function renderNav() { nav.innerHTML = ''; for (const [k, l] of SECTIONS) nav.append(h('div', { class: cur === k ? 'on' : '', onclick: () => { cur = k; renderNav(); render(); } }, l)); }
  const F = (obj, key, attrs = {}) => { const el = h('input', { type: 'text', value: obj[key] ?? '', ...attrs }); el.oninput = () => { obj[key] = attrs.type === 'number' ? (el.value === '' ? '' : +el.value) : el.value; }; return el; };
  const SEL = (obj, key, opts, onch) => { const el = select(opts, obj[key]); el.onchange = () => { obj[key] = el.value; onch?.(); }; return el; };
  const TA = (obj, key, attrs = {}) => { const el = h('textarea', { rows: 3, ...attrs }, obj[key] ?? ''); el.oninput = () => { obj[key] = el.value; }; return el; };
  const row = (l, el, hint) => [h('label', {}, l), el, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);
  const secretIn = (key, placeholder) => {
    const has = !!S.secrets?.[key];
    const el = h('input', { type: 'password', placeholder: has ? '已保存（留空不修改）' : placeholder || '' });
    el.oninput = () => { pendingSecrets[key] = el.value; };
    const clr = has ? h('button', { class: 'btn sm ghost', onclick: () => { pendingSecrets[key] = ''; el.placeholder = '将清除'; } }, '清除') : null;
    return h('div', { class: 'inline' }, el, clr);
  };

  function render() {
    pane.innerHTML = '';
    if (cur === 'servers') renderServers();
    if (cur === 'ai') renderAI();
    if (cur === 'potcar') renderPotcar();
    if (cur === 'ui') renderUI();
    if (cur === 'patrol') renderPatrol();
    if (cur === 'local') renderLocal();
    if (cur === 'about') renderAbout();
  }
  // ---------- 服务器：站点管理（类似 WinSCP 的登录窗口）----------
  const newSite = (o = {}) => ({ id: uid(), name: o.name || '新站点', host: o.host || '', port: o.port || 22, username: o.username || '', auth: o.keyPath ? 'key' : 'password', keyPath: o.keyPath || '',
    savePassword: true, jump: o.jump ? { host: o.jump.host, port: o.jump.port || 22, username: o.jump.username || o.username || '', auth: o.jump.keyPath ? 'key' : 'password', keyPath: o.jump.keyPath || '' } : null,
    startDir: o.remoteDir || '', importedFrom: o.source || '', profile: { ...JSON.parse(JSON.stringify(DEFAULT_PROFILE)) } });
  function renderServers() {
    const listBox = h('div', { class: 'site-items' });
    for (const s of S.servers) listBox.append(h('div', { class: 'site' + (s.id === curServer ? ' on' : ''), title: `${s.username}@${s.host}:${s.port || 22}`, onclick: () => { curServer = s.id; render(); }, ondblclick: () => { curServer = s.id; loginNow(s); } },
      icon('server'), h('div', { class: 'grow' }, h('div', { class: 'nm' }, s.name || s.host || '新站点'), h('div', { class: 'dim' }, s.host ? `${s.username || '?'}@${s.host}` : '未填写主机'))));
    if (!S.servers.length) listBox.append(h('div', { class: 'empty', style: { padding: '14px 8px' } }, '还没有站点'));
    const importBtn = h('button', { class: 'btn sm', onclick: (e) => importMenu(e.currentTarget) }, icon('download'), '导入…');
    const list = h('div', { class: 'site-list' }, h('div', { class: 'site-head' }, '站点'), listBox,
      h('div', { class: 'site-acts' }, h('button', { class: 'btn sm', onclick: () => { const s = newSite(); S.servers.push(s); curServer = s.id; render(); } }, icon('plus'), '新建站点'), importBtn));
    const s = S.servers.find(x => x.id === curServer);
    const right = h('div', { class: 'site-form' });
    pane.append(h('h3', { style: { marginTop: 0 } }, '超算服务器（站点管理）'),
      h('p', { class: 'muted', style: { margin: '-4px 0 12px', lineHeight: 1.7 } }, '和 WinSCP 的登录窗口一样：左边选站点，右边填主机、端口、用户名、密码，点“登录”。已经在 WinSCP / PuTTY 里配好的站点可以点“导入”直接带过来（不导入密码）。需要校园网或 VPN 的集群，请先连上 VPN。'),
      h('div', { class: 'site-mgr' }, list, right));
    if (!s) { right.append(h('div', { class: 'empty' }, '点左下角“新建站点”，或“导入…”从 WinSCP / PuTTY / OpenSSH 配置导入。支持密码、密钥、ssh-agent、Pageant、动态口令（键盘交互）与跳板机。')); return; }
    s.profile = mergeProfile(s.profile);
    const p = s.profile;
    // 旧版本自动填写的 ~/qforge 视为未设置（1.0.2 起默认提交到“登录后进入的目录”）
    if (/^~\/qforge\/?$/.test(String(p.remoteRoot || '').trim())) p.remoteRoot = '';
    const authRows = () => s.auth === 'password' ? [...row('密码', secretIn(`ssh:${s.id}:password`, '不填则每次连接时询问'), '保存后由系统钥匙串加密；动态口令（OTP）会在连接时单独询问')]
      : s.auth === 'key' ? [...row('私钥文件', h('div', { class: 'inline' }, F(s, 'keyPath', { placeholder: '~/.ssh/id_ed25519', class: 'mono' }), h('button', { class: 'btn sm', onclick: async () => { const k = await api.dialog.openKey(); if (k) { s.keyPath = k; render(); } } }, '浏览…')),
        /\.ppk$/i.test(s.keyPath || '') ? 'PuTTY 的 .ppk 密钥：若连接失败，请用 PuTTYgen 导出为 OpenSSH 格式，或改用“PuTTY Pageant”' : null),
        ...row('私钥口令', secretIn(`ssh:${s.id}:passphrase`, '没有可留空'))] : s.auth === 'pageant' ? [...row('', h('div', { class: 'muted' }, '使用已运行的 PuTTY Pageant 中加载的密钥'))] : [...row('', h('div', { class: 'muted' }, '使用系统 ssh-agent（Windows 为 OpenSSH Authentication Agent 服务）'))];
    const jumpOn = h('input', { type: 'checkbox', checked: !!s.jump?.host || !!s.jump });
    jumpOn.onchange = () => { s.jump = jumpOn.checked ? (s.jump || { host: '', port: 22, username: s.username, auth: 'password', keyPath: '' }) : null; render(); };
    const f = h('div', { class: 'form' },
      h('h4', {}, '会话'),
      ...row('站点名称', F(s, 'name', { placeholder: '如 课题组超算' })),
      ...row('文件协议', h('div', { class: 'muted' }, 'SFTP（文件管理）+ SSH（命令、提交作业、终端）')),
      ...row('主机名', F(s, 'host', { placeholder: 'login.hpc.example.edu.cn 或 IP 地址', class: 'mono' })),
      ...row('端口 / 用户名', h('div', { class: 'inline' }, F(s, 'port', { type: 'number', style: { flex: '0 0 90px' } }), F(s, 'username', { class: 'mono', placeholder: '用户名' }))),
      ...row('认证方式', SEL(s, 'auth', [['password', '密码 / 键盘交互（含动态口令）'], ['key', '密钥文件'], ['agent', 'ssh-agent'], ['pageant', 'PuTTY Pageant']], render)), ...authRows(),
      ...row('登录后进入', F(s, 'startDir', { class: 'mono', placeholder: '主目录（可填 /public/home/你的用户名 等）' })),
      h('h4', {}, '高级'),
      ...row('跳板机', h('label', { class: 'check' }, jumpOn, '经跳板机（堡垒机）连接，相当于 WinSCP 的“隧道”')));
    if (s.jump) {
      const j = s.jump;
      f.append(...row('跳板机主机', F(j, 'host', { class: 'mono' })), ...row('端口 / 用户', h('div', { class: 'inline' }, F(j, 'port', { type: 'number', style: { flex: '0 0 90px' } }), F(j, 'username', { class: 'mono' }))),
        ...row('跳板机认证', SEL(j, 'auth', [['password', '密码 / 键盘交互'], ['key', '密钥文件'], ['agent', 'ssh-agent']], render)),
        ...(j.auth === 'password' ? row('跳板机密码', secretIn(`ssh:${s.id}:jump:password`)) : j.auth === 'key' ? row('跳板机私钥', F(j, 'keyPath', { class: 'mono' })) : []));
    }
    if (s.importedFrom) f.append(h('div', { class: 'hint', style: { gridColumn: '1 / -1' } }, `从 ${s.importedFrom} 导入。密码没有导入，首次登录时输入一次即可（可在上面“密码”里保存）。`));
    f.append(h('h4', {}, '集群配置（作业脚本按此生成）'),
      ...row('调度系统', SEL(p, 'scheduler', [['slurm', 'Slurm（sbatch）'], ['lsf', 'LSF（bsub）'], ['pbs', 'PBS / Torque（qsub）'], ['none', '无调度器（直接后台运行）']])),
      ...row('分区 / 队列', F(p, 'partition', { placeholder: '如 cpu、normal' })), ...row('账户 / QOS', h('div', { class: 'inline' }, F(p, 'account', { placeholder: '可空（LSF 为 -P 项目）' }), F(p, 'qos', { placeholder: '可空' }))),
      ...row('默认节点数', F(p, 'nodes', { type: 'number' })), ...row('每节点核数', F(p, 'coresPerNode', { type: 'number' })), ...row('每节点内存 GB', F(p, 'memPerNodeGB', { type: 'number' })),
      ...row('默认时长', F(p, 'walltime', { class: 'mono' })),
      ...row('附加指令', TA(p, 'extraDirectives', { placeholder: p.scheduler === 'lsf' ? '#BSUB -R "rusage[mem=4000]"' : p.scheduler === 'pbs' ? '#PBS -l mem=100gb' : '#SBATCH --exclusive', class: 'mono' }), '每行一条，会原样写进作业脚本头部'),
      ...row('环境初始化', TA(p, 'setupLines', { placeholder: 'source /opt/intel/oneapi/setvars.sh', class: 'mono' })),
      h('h4', {}, '软件环境'),
      ...['gaussian', 'vasp', 'xtb', 'crest', 'multiwfn'].flatMap(k => row({ gaussian: 'Gaussian', vasp: 'VASP', xtb: 'xTB', crest: 'CREST', multiwfn: 'Multiwfn' }[k] + ' 加载', F(p.modules, k, { class: 'mono' }))),
      ...row('xTB / CREST', h('div', { class: 'inline' }, h('button', { class: 'btn sm', 'data-k': 'tools-open', onclick: async () => {
        await saveAll(false);
        const { openInstaller } = await import('./clustertools.js');
        openInstaller(s.id, { onProfile: (patch) => { Object.assign(p.modules, patch.modules); p.exe.xtb = 'xtb'; p.exe.crest = 'crest'; render(); } });
      } }, icon('download2'), '检测 / 一键安装…')), '检测超算上有没有可用的 xtb / crest；没有时可从官方 GitHub 下载安装到登录后进入的目录，并自动填写上面的加载命令'),
      ...row('可执行文件', h('div', { class: 'inline' }, ...['gaussian', 'vasp_std', 'vasp_gam', 'mpirun'].map(k => { const e = F(p.exe, k, { class: 'mono', title: k }); e.placeholder = k; return e; }))),
      ...row('', h('div', { class: 'inline' }, ...['xtb', 'crest', 'multiwfn', 'formchk'].map(k => { const e = F(p.exe, k, { class: 'mono', title: k }); e.placeholder = k; return e; })), 'g16 / vasp_std / vasp_gam / mpirun（或 srun）/ xtb / crest / Multiwfn / formchk'),
      ...row('Gaussian 临时目录', F(p, 'gaussScratch', { class: 'mono' })),
      ...(() => { const pf = potcarField(s, p); return row('POTCAR 库路径', pf.input, h('div', {}, pf.found, '超算上 PBE POTCAR 库目录（下面是 C/POTCAR、Fe_pv/POTCAR 这样的子文件夹）。不知道在哪就点“查找…”。POTCAR 只在超算上拼接，不经过本机')); })(),
      ...row('远程工作目录', F(p, 'remoteRoot', { class: 'mono', placeholder: '留空 = 登录后进入的目录' }), '提交时在 该目录/项目名/计算名 下建文件夹（只用英文）。留空则使用上面“登录后进入的目录”，那里也没填时用登录后的主目录；每次提交时还可以在确认窗口里修改'));
    const out = h('pre', { class: 'summary hidden', style: { marginTop: '10px', maxHeight: '260px', overflow: 'auto' } });
    const actions = h('div', { class: 'site-btns' },
      h('button', { class: 'btn primary', onclick: () => loginNow(s) }, icon('plug'), '登录'),
      h('button', { class: 'btn', onclick: () => testServer(s, out, false) }, '保存并测试连接'),
      h('button', { class: 'btn', onclick: () => testServer(s, out, true) }, icon('sparkle'), '自动探测集群环境'),
      h('span', { style: { flex: 1 } }),
      h('button', { class: 'btn sm ghost', title: '复制为新站点', onclick: () => { const c = { ...JSON.parse(JSON.stringify(s)), id: uid(), name: s.name + ' 副本' }; S.servers.push(c); curServer = c.id; render(); } }, icon('copy'), '复制'),
      h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog('删除站点', `删除 ${s.name || s.host}？（不影响超算上的文件）`, { ok: '删除', danger: true })) { S.servers = S.servers.filter(x => x !== s); curServer = S.servers[0]?.id; render(); } } }, icon('trash'), '删除'));
    right.append(f, actions, out);
  }
  async function loginNow(s) {
    if (!s.host || !s.username) { toast('请填写主机名和用户名', 'warn'); return; }
    await saveAll(false);
    state.serverId = s.id; await api.settings.set({ ui: { lastServer: s.id } });
    const { connect, renderAll } = await import('./remote.js');
    renderAll(); m.close();
    connect(s.id);
  }
  function importMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    const ev = { preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 4 };
    const win = state.info?.platform === 'win32';
    contextMenu(ev, [
      { head: '导入站点（不导入密码）' },
      { label: win ? '从 WinSCP 导入（注册表 / WinSCP.ini）' : '从 WinSCP 导入（WinSCP.ini）', action: () => doImport('winscp') },
      { label: '选择 WinSCP.ini 文件…', action: async () => { const f = await api.dialog.openFile([{ name: 'WinSCP.ini', extensions: ['ini'] }]); if (f?.[0]) doImport('winscp-ini', f[0]); } },
      win ? { label: '从 PuTTY 导入', action: () => doImport('putty') } : null,
      { label: '从 OpenSSH 配置导入（~/.ssh/config）', action: () => doImport('openssh') },
    ]);
  }
  async function doImport(kind, file = null) {
    let r;
    try { r = await api.sites.import(kind, file); } catch (e) { toast('导入失败：' + e.message, 'error'); return; }
    const NAME = { winscp: 'WinSCP', 'winscp-ini': 'WinSCP.ini', putty: 'PuTTY', openssh: 'OpenSSH 配置' }[kind];
    if (!r.found) { toast(kind === 'winscp' ? '没有找到 WinSCP 的站点（注册表和 %APPDATA%\\WinSCP.ini 都没有）。便携版请用“选择 WinSCP.ini 文件…”' : `没有找到 ${NAME}（${r.where || ''}）`, 'warn', 7000); return; }
    if (!r.sites.length) { toast(`${NAME} 里没有可导入的 SFTP/SSH 站点`, 'warn'); return; }
    const exists = (x) => S.servers.some(s => s.host === x.host && (s.username || '') === (x.username || '') && +(s.port || 22) === +(x.port || 22));
    const rows = r.sites.map(x => ({ x, cb: h('input', { type: 'checkbox', checked: !exists(x), disabled: exists(x) }) }));
    const box = h('div', { class: 'imp-list' }, ...rows.map(({ x, cb }) => h('label', { class: 'imp-row' }, cb,
      h('div', { class: 'grow' }, h('div', {}, h('b', {}, x.name), x.folder ? h('span', { class: 'dim' }, `　${x.folder}/`) : null),
        h('div', { class: 'dim mono' }, `${x.username || '?'}@${x.host}:${x.port}${x.jump ? `　经 ${x.jump.host}` : ''}${x.keyPath ? '　密钥 ' + x.keyPath.split(/[\\/]/).pop() : ''}`)),
      exists(x) ? h('span', { class: 'dim' }, '已存在') : x.hadPassword ? h('span', { class: 'dim', title: 'WinSCP 保存了密码，但 PEScape 不读取它' }, '需重新输入密码') : null)));
    const ok = await new Promise((resolve) => {
      const mm = modal({ title: `从 ${NAME} 导入站点`, width: 640, onClose: () => resolve(false),
        body: h('div', {}, h('p', { class: 'muted', style: { marginTop: 0, lineHeight: 1.7 } }, `在 ${r.where} 找到 ${r.sites.length} 个站点。只导入主机、端口、用户名、私钥路径和跳板机；不读取保存的密码，首次登录时输入一次即可（可选择加密保存）。`), box),
        footer: [h('button', { class: 'btn', onclick: () => { mm.close(); } }, '取消'), h('button', { class: 'btn primary', onclick: () => { resolve(true); mm.close(); } }, '导入所选')] });
    });
    if (!ok) return;
    const added = rows.filter(r2 => r2.cb.checked && !r2.cb.disabled).map(r2 => newSite(r2.x));
    S.servers.push(...added);
    if (added[0]) curServer = added[0].id;
    render();
    toast(`已导入 ${added.length} 个站点，点“保存”或“登录”生效`, 'ok');
  }
  async function testServer(s, out, detect) {
    if (!s.host || !s.username) { toast('请填写主机和用户名', 'warn'); return; }
    await saveAll(false);
    out.classList.remove('hidden'); out.textContent = '连接中…';
    try {
      const { connect, isConnected } = await import('./remote.js');
      state.serverId = s.id;
      // 测试连接：断开重连以验证新填写的登录信息；自动探测：已连接则直接复用
      if (!detect || !isConnected(s.id)) await api.ssh.disconnect(s.id).catch(() => {});
      const ok = isConnected(s.id) || await connect(s.id);
      if (!ok) { out.textContent = '✗ 连接失败，原因见右上角提示与底部“日志”面板。'; return; }
      if (!detect) { out.textContent = '✓ 连接成功\n' + await quickInfo(s.id) + '\n\n下一步：点“自动探测集群环境”，自动填写调度系统、分区和软件环境。'; return; }
      out.textContent = '探测中（通常 5–20 秒）…';
      const r = await detectCluster(s.id, s.profile, s.startDir);
      s.profile = r.profile;
      const txt = '✓ 探测完成，已填入下面的表单（核对后点“保存”）：\n' + r.notes.map(n => '• ' + n).join('\n');
      render();
      const o2 = pane.querySelector('pre.summary'); o2.classList.remove('hidden'); o2.textContent = txt; o2.scrollIntoView({ block: 'nearest' });
    } catch (e) { out.textContent = '✗ ' + e.message; }
  }
  // POTCAR 库路径：输入框 + “查找…”（在超算上找 vaspkit 配置、环境变量、常见位置和共享目录，只判断文件是否存在）
  function potcarField(s, p) {
    const inp = F(p, 'potcarRoot', { class: 'mono', style: { flex: 1 } });
    const res = h('div', { class: 'pf-found', style: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '6px' } });
    const btn = h('button', { class: 'btn sm', 'data-k': 'potcar-find', onclick: async () => {
      btn.disabled = true; res.innerHTML = ''; res.append(h('div', { class: 'small muted' }, '连接并查找中（通常 2–30 秒）…'));
      try {
        const { connect, isConnected } = await import('./remote.js');
        state.serverId = s.id;
        if (!isConnected(s.id) && !(await connect(s.id))) { res.innerHTML = ''; res.append(h('div', { class: 'small', style: { color: 'var(--red)' } }, '连接失败，请先在上面测试连接')); return; }
        const { findPotcarLibs } = await import('./cluster.js');
        const libs = await findPotcarLibs(s.id);
        res.innerHTML = '';
        if (!libs.length) { res.append(h('div', { class: 'small' }, '没有找到 POTCAR 库。可以在终端里运行 grep PBE_PATH ~/.vaspkit 看看，或问课题组跑过 VASP 的同学。')); return; }
        res.append(h('div', { class: 'small muted' }, `找到 ${libs.length} 个，点一下填入：`));
        for (const l of libs) res.append(h('button', { class: 'btn sm ghost', style: { justifyContent: 'flex-start', textAlign: 'left', flexWrap: 'wrap', gap: '0 8px', height: 'auto', whiteSpace: 'normal', maxWidth: '100%', wordBreak: 'break-all' }, onclick: () => { p.potcarRoot = l.path; inp.value = l.path; res.innerHTML = ''; res.append(h('div', { class: 'small', style: { color: 'var(--green)' } }, `✓ 已填入 ${l.path}，记得点“保存”`)); } },
          h('span', { class: 'mono' }, l.path), h('span', { class: 'small muted' }, l.label)));
      } catch (e) { res.innerHTML = ''; res.append(h('div', { class: 'small', style: { color: 'var(--red)' } }, '查找失败：' + e.message)); }
      finally { btn.disabled = false; }
    } }, '查找…');
    return { input: h('div', { class: 'inline' }, inp, btn), found: res };
  }
  // ---------- AI ----------
  function renderAI() {
    const L = S.llm; const prov = state.info?.providers || {};
    const pv = prov[L.provider] || {};
    // 密钥按接口域名分开存：换服务商后显示的是新服务商自己的密钥状态
    const keyName = llmKeyName(L.baseUrl), url = checkLLMUrl(L.baseUrl);
    const keyIn = secretIn(keyName, pv.noKey ? '本机服务通常不需要密钥' : '粘贴这个服务商的密钥（sk-…）');
    // 模型名：可选可输（“获取模型列表”后点 ▾ 看全部）
    let models = [...new Set([pv.model, pv.strongModel, L.model, L.strongModel].filter(Boolean))];
    const fillModels = (list) => { models = list; };
    const MC = (key) => combo({ value: L[key] || '', options: () => models, onInput: (v) => { L[key] = v; }, onChange: (v) => { L[key] = v; } });
    const out = h('pre', { class: 'summary hidden', style: { marginTop: '10px' } });
    const typedKey = () => pendingSecrets[llmKeyName(L.baseUrl)] || null;
    const addr = F(L, 'baseUrl', { class: 'mono' });
    addr.addEventListener('change', () => render());            // 域名变了：密钥栏换成新域名的
    const f = h('div', { class: 'form' },
      ...row('AI 功能', (() => { L.enabled = String(L.enabled !== false && L.enabled !== 'false'); return SEL(L, 'enabled', [['true', '开启'], ['false', '关闭（不向任何 AI 服务商发送内容）']]); })(), '关闭后建模、生成输入、检查、提交、巡检和结果分析都照常可用'),
      ...row('服务商', SEL(L, 'provider', Object.entries(prov).map(([k, v]) => [k, v.label]), () => { const p = prov[L.provider]; if (p) { L.baseUrl = p.baseUrl; L.model = p.model; L.strongModel = p.strongModel; } render(); })),
      ...row('接口地址', addr, url.ok || !L.baseUrl ? (url.plain ? '内网 http 地址：密钥和对话在内网里明文传输，只在可信网络使用' : 'OpenAI 兼容接口地址（会自动补 /chat/completions）') : url.reason),
      ...row('API 密钥', keyIn, pv.keyUrl ? h('span', {}, '只保存在本机并加密，只发给这个服务商。还没有？', h('a', { href: '#', onclick: (e) => { e.preventDefault(); api.app.openExternal(pv.keyUrl); } }, '去服务商控制台创建')) : '只保存在本机并加密'),
      ...row('快速模型', h('div', { class: 'inline' }, MC('model'), h('button', { class: 'btn sm', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = '获取中…';
        try { const list = await api.llm.models({ baseUrl: L.baseUrl, apiKey: typedKey() }); fillModels(list); out.classList.remove('hidden'); out.textContent = `✓ 共 ${list.length} 个模型，点模型框右侧 ▾ 可从列表选择：\n` + list.slice(0, 60).join('\n'); }
        catch (er) { out.classList.remove('hidden'); out.textContent = '✗ 获取模型列表失败：' + er.message; }
        finally { b.disabled = false; b.textContent = '获取模型列表'; }
      } }, '获取模型列表'))),
      ...row('深度模型', MC('strongModel'), '对话区切到“深度”时使用，适合复杂诊断'),
      ...row('温度', F(L, 'temperature', { type: 'number', step: 0.1 })), ...row('最大输出', F(L, 'maxTokens', { type: 'number' })));
    pane.append(h('h3', { style: { marginTop: 0 } }, 'AI 模型'), f,
      h('div', { style: { margin: '14px 0', display: 'flex', gap: '8px' } }, h('button', { class: 'btn primary', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true;
        out.classList.remove('hidden'); out.textContent = '测试中：发送一个需要调用工具的问题…';
        try {
          const r = await api.llm.test({ baseUrl: L.baseUrl, model: L.model, apiKey: typedKey() });
          out.textContent = r.toolCalling ? `✓ 连接成功，模型 ${r.model} 支持函数调用（${(r.ms / 1000).toFixed(1)} 秒，返回 ${JSON.stringify(r.toolArgs)}）。AI 助手可以正常使用。`
            : `⚠ 连接成功，但模型 ${r.model} 没有调用工具（回答：${(r.text || '').slice(0, 80)}）。AI 助手需要函数调用能力，建议换一个模型。`;
          await saveAll(false);
        } catch (er) { out.textContent = '✗ ' + er.message; }
        finally { b.disabled = false; }
      } }, '测试并保存')), out,
      h('div', { class: 'issue info', style: { marginTop: '14px' } }, h('div', {}, h('div', {}, '会发送给 AI 服务商的内容'),
        h('div', { class: 'fix' }, '你的提问、对话框上方列出的当前文件片段（点 × 可以不附带）、AI 主动读取的文件片段与工具结果摘要。AI 只能读项目文件夹和本项目的作业目录，读超算上其他位置会先问你；POTCAR、密码、私钥永远不会发送。处理未公开数据时，建议用本机 Ollama、私有化部署，或关闭 AI 功能。'))));
  }
  // ---------- POTCAR ----------
  function renderPotcar() {
    const map = { ...VASP_RECOMMENDED_POTCAR, ...(POTCAR_SETS[S.potcarSet] || {}), ...(S.potcarMap || {}) };
    const diff = Object.entries(POTCAR_SETS[2026]).map(([e, n]) => `${VASP_RECOMMENDED_POTCAR[e]}→${n}`).join('、');
    const set = SEL(S, 'potcarSet', [['', '内置表（v0.0.1 起一直使用）'], ['2026', 'VASP 2026 年 10 月的推荐']], render); set.setAttribute('data-k', 'potcar-set');
    const ta = h('textarea', { rows: 18, class: 'mono', style: { width: '100%' } }, Object.entries(S.potcarMap || {}).map(([k, v]) => `${k} = ${v}`).join('\n'));
    ta.oninput = () => { const o = {}; for (const l of ta.value.split('\n')) { const mm = l.match(/^\s*([A-Z][a-z]?)\s*[=:]\s*(\S+)/); if (mm) o[mm[1]] = mm[2]; } S.potcarMap = o; };
    pane.append(h('h3', { style: { marginTop: 0 } }, 'VASP POTCAR 选择'),
      h('p', { class: 'muted' }, '本软件不包含、不读取、不传输任何 POTCAR 文件。提交时只会在超算上执行 cat 命令，用你自己合法持有的 POTCAR 库拼接，并只读取元素名、ENMAX 和价电子数。'),
      h('div', { class: 'form' }, ...row('推荐表', set, `两张表有 ${Object.keys(POTCAR_SETS[2026]).length} 个元素不同：${diff}。换赝势后总能量不能和以前的比较，进行中的课题请不要中途更换`)),
      h('p', { class: 'muted' }, '下面可以覆盖默认的元素→POTCAR 目录名（每行一个，例如 “Fe = Fe”、“Ti = Ti_sv”）：'), ta,
      h('details', { style: { marginTop: '12px' } }, h('summary', {}, '查看当前生效的对应表'), h('pre', { class: 'summary' }, Object.entries(map).map(([k, v]) => `${k.padEnd(3)} → ${v}`).join('\n'))));
  }
  function renderUI() {
    S.ui = S.ui || {};
    const th = select([['dark', '深色（钴蓝）'], ['light', '浅色']], document.documentElement.dataset.theme || 'dark');
    th.onchange = async () => { const { applyTheme } = await import('./theme.js'); applyTheme(th.value); S.ui.theme = th.value; };
    const f = h('div', { class: 'form' },
      ...row('主题', th),
      ...row('编辑器字号', F(S.ui, 'fontSize', { type: 'number' })),
      ...row('实时校验', SEL(S.ui, 'autoValidate', [['true', '开启'], ['false', '关闭']])),
      ...row('启动页', (() => { S.ui.splash = String(S.ui.splash !== false && S.ui.splash !== 'false'); return SEL(S.ui, 'splash', [['true', '显示（标志动画与启动进度）'], ['false', '不显示']]); })(), '下次启动时生效'),
      ...row('AI 写文件', h('div', { class: 'muted' }, '始终先显示改动对比，确认后才写入')),
      ...row('AI 提交作业', h('div', { class: 'muted' }, '始终需要你确认（不可关闭）')),
      ...row('AI 生成标识', h('div', { class: 'muted' }, 'AI 生成的输入文件首行会写入“[AI 生成]”注释，并记录到项目 .qforge/provenance.jsonl')));
    pane.append(h('h3', { style: { marginTop: 0 } }, '界面与安全'), f);
  }
  // ---------- 运行中巡检 ----------
  function renderPatrol() {
    S.patrol = { enabled: true, interval: 10, ai: 'off', notify: true, ...(S.patrol || {}) };
    const P = S.patrol;
    const en = select([['true', '开启'], ['false', '关闭（全部暂停）']], String(P.enabled !== false)); en.onchange = () => { P.enabled = en.value === 'true'; };
    const iv = h('input', { type: 'number', min: 2, max: 720, step: 1, value: P.interval ?? 10, 'data-k': 'patrol-interval', style: { width: '90px' } });
    iv.oninput = () => { P.interval = iv.value === '' ? '' : Math.max(2, Math.min(720, Math.round(+iv.value))); };
    const f = h('div', { class: 'form' },
      ...row('运行中巡检', en, '作业处于“运行中”时，按下面的间隔读取输出文件（只读：grep / tail，不修改文件、不读取 POTCAR），在作业面板显示“到哪一步 + 提醒”'),
      ...row('巡检间隔', h('div', { class: 'inline' }, iv, h('span', { class: 'muted' }, '分钟（2–720）')), '每个作业单独计时；也可以在作业面板里点“立即巡检”'),
      ...row('AI 解读', SEL(P, 'ai', [['off', '关闭（只用规则判断，不外发）'], ['changes', '阶段变化或出现新提醒时'], ['always', '每次巡检']]), '开启后，每次解读会把作业名、巡检摘要和日志末尾 25 行发给你配置的 AI 服务商，用三行话说明：进度 / 提醒 / 建议'),
      ...row('通知', SEL(P, 'notify', [['true', '出现新的注意或错误时弹出提醒'], ['false', '不弹出（只在作业面板里显示）']])),
      ...row('不会自动操作', h('div', { class: 'muted' }, '巡检只报告，不会自动取消、修改或重新提交作业；这些操作需要你在作业面板里点按钮，并再次确认')));
    pane.append(h('h3', { style: { marginTop: 0 } }, '作业巡检'), f);
  }
  // ---------- 本机程序 ----------
  function renderLocal() {
    S.local = S.local || {}; S.local.multiwfn = { mode: 'local', exe: '', threads: 0, ...(S.local.multiwfn || {}) };
    const M = S.local.multiwfn;
    const exe = F(M, 'exe', { class: 'mono', placeholder: state.info?.platform === 'win32' ? 'D:\\Multiwfn_3.8\\Multiwfn.exe' : '/opt/Multiwfn/Multiwfn', 'data-k': 'mwfn-exe' });
    const status = h('div', { class: 'hint' });
    const xs = h('div', { class: 'hint' });
    S.local.xtbWhere = S.local.xtbWhere || 'auto';
    const test = async () => {
      status.textContent = '检测中…';
      try { const r = await api.local.checkMultiwfn(M.exe); status.textContent = r.ok ? `✓ ${r.version || '可以运行'}` : '✕ ' + r.error; status.className = 'hint ' + (r.ok ? 'ok' : 'bad'); }
      catch (e) { status.textContent = '✕ ' + e.message; status.className = 'hint bad'; }
    };
    const f = h('div', { class: 'form' },
      ...row('Multiwfn 运行位置', SEL(M, 'mode', [['local', '本机（推荐：超算上一般没有安装）'], ['remote', '超算（需要超算上已安装 Multiwfn）']])),
      ...row('Multiwfn 程序', h('div', { class: 'inline' }, exe,
        h('button', { class: 'btn sm', onclick: async () => { const r = await api.dialog.openFile(state.info?.platform === 'win32' ? [{ name: 'Multiwfn', extensions: ['exe'] }, { name: '全部文件', extensions: ['*'] }] : []); if (r?.[0]) { M.exe = r[0]; render(); } } }, '浏览…'),
        h('button', { class: 'btn sm', onclick: test }, '检测')), '从 Multiwfn 官网（sobereva.com/multiwfn）下载并解压，选择其中的 Multiwfn.exe；运行时会自动使用同一文件夹里的 settings.ini'),
      status,
      ...row('线程数', F(M, 'threads', { type: 'number', placeholder: '0 = 自动（本机核数）' })),
      ...row('formchk（可选）', h('div', { class: 'inline' }, F(S.local, 'formchk', { class: 'mono', placeholder: state.info?.platform === 'win32' ? 'C:\\G16W\\formchk.exe（本机装了 Gaussian 时）' : '/opt/g16/formchk', 'data-k': 'formchk-exe' }),
        h('button', { class: 'btn sm', onclick: async () => { const r = await api.dialog.openFile(state.info?.platform === 'win32' ? [{ name: 'formchk', extensions: ['exe'] }, { name: '全部文件', extensions: ['*'] }] : []); if (r?.[0]) { S.local.formchk = r[0]; render(); } } }, '浏览…')),
        '本机有 .chk 但没有 .fchk 时用它转换；不设置时会改为上传到超算 formchk 后再下载（每次都会先问你）'),
      ...row('波函数文件', h('div', { class: 'muted' }, '本机运行时需要 .fchk / .wfn 等文件在计算目录里；没有时会提示从超算下载（.chk 会先在超算上用 formchk 转换）')),
      h('h4', { class: 'full' }, 'xTB 预优化'),
      ...row('xtb 程序（可选）', h('div', { class: 'inline' }, F(S.local, 'xtb', { class: 'mono', placeholder: state.info?.platform === 'win32' ? 'D:\\xtb-6.7.1\\bin\\xtb.exe' : '/opt/xtb/bin/xtb', 'data-k': 'xtb-exe' }),
        h('button', { class: 'btn sm', onclick: async () => { const r = await api.dialog.openFile(state.info?.platform === 'win32' ? [{ name: 'xtb', extensions: ['exe'] }, { name: '全部文件', extensions: ['*'] }] : []); if (r?.[0]) { S.local.xtb = r[0]; render(); } } }, '浏览…'),
        h('button', { class: 'btn sm', onclick: async () => { xs.textContent = '检测中…'; const r = await api.local.checkXtb(S.local.xtb); xs.textContent = r.ok ? '✓ ' + r.version : '✕ ' + r.error; xs.className = 'hint ' + (r.ok ? 'ok' : 'bad'); } }, '检测')),
        '从 xtb 的 GitHub 发布页下载官方包解压，选择 bin 里的 xtb（Windows 为 xtb.exe）。新建结构 / 新建计算里的“xTB 预优化”会用它'),
      xs,
      ...row('预优化运行位置', SEL(S.local, 'xtbWhere', [['auto', '自动：本机有 xtb 就用本机，否则用超算登录节点'], ['local', '只在本机'], ['cluster', '只在超算登录节点（几十秒到几分钟，结束后删除临时文件）']])));
    pane.append(h('h3', { style: { marginTop: 0 } }, '本机程序'), f);
  }
  function renderAbout() {
    pane.append(h('div', { class: 'about-head' }, h('span', { class: 'about-mark', html: logoSVG() }), h('div', {}, h('h3', {}, '化境 PEScape'), h('div', { class: 'muted mono' }, `版本 ${state.info?.version || ''}`))),
      h('p', {}, '化学理论计算 AI 助手：Cursor 式的 AI 编辑体验 + WinSCP 式的超算文件管理。支持 Gaussian 16、VASP、xTB/CREST、Multiwfn。'),
      h('h4', {}, '重要声明'),
      h('ul', { style: { lineHeight: 1.8 } },
        h('li', {}, '本软件不包含 Gaussian、VASP、xTB、CREST、Multiwfn 的程序或数据，只生成输入文件并调用你在超算上已合法安装的软件。'),
        h('li', {}, 'Gaussian 为 Gaussian, Inc. 商标；VASP 为 VASP Software GmbH 产品；使用须遵守各自许可协议。'),
        h('li', {}, 'POTCAR 受 VASP 许可保护：只在你的超算上拼接，本软件不下载、不显示、不向 AI 发送其内容（ENCUT 检查只在远端读取 ENMAX 数值）。'),
        h('li', {}, 'AI 生成的参数可能有误，请核对后再提交；计算结果的科学正确性由使用者负责。'),
        h('li', {}, '本软件的大部分代码由 Anthropic 的 AI 助手 Claude 在作者指导下编写；本项目与 Anthropic 没有隶属或背书关系。')),
      h('h4', {}, '开源许可'),
      h('p', { style: { lineHeight: 1.7 } }, '化境 PEScape　Copyright (C) 2026 CloudTimWhite'),
      h('p', { style: { lineHeight: 1.7 } }, '本程序是自由软件：你可以按自由软件基金会发布的 GNU 通用公共许可证（GPL）第 3 版或（由你选择）任何更新的版本再分发和 / 或修改它（GPL-3.0-or-later）。发布本程序是希望它有用，但不提供任何担保，甚至不包括适销性或特定用途适用性的默示担保，详见 GPL 原文。'),
      h('p', { style: { lineHeight: 1.7 } }, 'GPL 原文随安装包分发（LICENSE），也可在 https://www.gnu.org/licenses/gpl-3.0.html 查看；源代码见 https://github.com/CloudTimWhite/PEScape 。src/core/ase-surface.js 改写自 ASE，保持 LGPL-2.1-or-later；第三方声明见 THIRD_PARTY_NOTICES.md 与 LICENSES/。v0.0.2 及以前的版本以 MIT 许可证发布。'),
      h('h4', {}, '第三方组件'),
      h('pre', { class: 'summary' }, ['Electron / Chromium — MIT / BSD 等', 'Monaco Editor — MIT', '3Dmol.js — BSD-3-Clause', 'openchemlib — BSD-3-Clause', 'xterm.js — MIT', 'ssh2 — MIT（依赖 asn1、bcrypt-pbkdf、tweetnacl、safer-buffer）', 'ASE 表面基矢算法 — LGPL-2.1-or-later', 'IBM Plex Sans / Mono 字体 — SIL OFL 1.1'].join('\n')),
      h('p', { class: 'muted' }, `数据目录：${state.info?.userData || ''}`));
  }

  async function saveAll(close) {
    for (const s of S.servers) { if (s.port === '') s.port = 22; s.profile = mergeProfile(s.profile); }
    await api.settings.replace('servers', S.servers);
    S.llm.enabled = S.llm.enabled !== false && S.llm.enabled !== 'false';
    await api.settings.set({ llm: S.llm, potcarSet: S.potcarSet || '', ui: { ...S.ui, autoValidate: S.ui?.autoValidate === 'false' || S.ui?.autoValidate === false ? false : true, splash: S.ui?.splash === 'false' || S.ui?.splash === false ? false : true } });
    if (S.patrol) await api.settings.set({ patrol: { ...S.patrol, interval: Math.max(2, Math.min(720, +S.patrol.interval || 10)), notify: S.patrol.notify !== false && S.patrol.notify !== 'false' } });
    if (S.local) await api.settings.set({ local: { ...S.local, multiwfn: { ...(S.local.multiwfn || {}), threads: Math.max(0, Math.round(+S.local.multiwfn?.threads || 0)) } } });
    await api.settings.replace('potcarMap', S.potcarMap || {});
    for (const [k, v] of Object.entries(pendingSecrets)) { await api.settings.setSecret(k, v); S.secrets = S.secrets || {}; S.secrets[k] = !!v; delete pendingSecrets[k]; }
    await reloadSettings();
    if (close) { m.close(); toast('设置已保存', 'ok', 1500); log('设置已保存'); }
  }
  renderNav(); render();
}
void esc; void emit;
