// 首次启动向导：① AI 模型 ② 超算 ③ 项目文件夹。每一步都可以跳过，之后可在“设置”里修改
import { llmKeyName } from '../../core/net.js';
import { h, $, icon, joinPath } from './dom.js';
import { state, api, emit, reloadSettings, log } from './state.js';
import { modal, toast, select, combo } from './ui.js';
import { mergeProfile } from './calc.js';
import { detectCluster } from './cluster.js';
import { DEFAULT_PROFILE } from '../../core/scheduler.js';

const SAMPLES = ['water.xyz', 'ethanol.xyz', 'benzene.xyz', 'co.xyz', 'cu_fcc.vasp', 'Pt111_slab.vasp', 'README.md'];

export async function createSampleProject(parent) {
  const dir = joinPath(parent, 'PEScape_samples');
  for (const f of SAMPLES) {
    const r = await fetch(new URL(`../assets/samples/${f}`, location.href));
    if (r.ok) await api.fs.write(joinPath(dir, f), await r.text());
  }
  return dir;
}

export async function openOnboarding({ force = false } = {}) {
  await reloadSettings();
  if (!force && state.settings.onboarded) return;
  const prov = state.info?.providers || {};
  const st = { step: 0, ai: { provider: 'deepseek', key: '', model: prov.deepseek?.model, strongModel: prov.deepseek?.strongModel, baseUrl: prov.deepseek?.baseUrl, ok: false },
    srv: { name: '我的超算', host: '', port: 22, username: '', auth: 'password', password: '', savePw: true, keyPath: '', ok: false, notes: [] } };
  const steps = ['AI 模型', '超算', '项目'];
  const stepBar = h('div', { class: 'ob-steps' });
  const body = h('div', { class: 'ob-body' });
  const back = h('button', { class: 'btn', onclick: () => go(st.step - 1) }, '上一步');
  const skip = h('button', { class: 'btn ghost', onclick: () => go(st.step + 1) }, '跳过这一步');
  const next = h('button', { class: 'btn primary', onclick: () => go(st.step + 1) }, '下一步');
  const m = modal({ title: '欢迎使用 化境 PEScape：三步完成设置', width: 760, className: 'onboarding', body: h('div', {}, stepBar, body),
    footer: [h('span', { class: 'muted', style: { marginRight: 'auto' } }, '之后都可以在“设置”里修改'), back, skip, next],
    onClose: () => finish(false) });

  function go(i) {
    if (i >= steps.length) { finish(true); return; }
    st.step = Math.max(0, i);
    stepBar.innerHTML = '';
    steps.forEach((s, k) => stepBar.append(h('div', { class: 'ob-step' + (k === st.step ? ' on' : k < st.step ? ' done' : '') }, h('span', { class: 'n' }, k < st.step ? '✓' : String(k + 1)), s)));
    back.disabled = st.step === 0;
    next.textContent = st.step === steps.length - 1 ? '完成' : '下一步';
    skip.classList.toggle('hidden', st.step === steps.length - 1);
    body.innerHTML = '';
    [aiStep, srvStep, projStep][st.step]();
  }
  const row = (l, el, hint) => [h('label', {}, l), el, hint ? h('div', { class: 'hint' }, hint) : null].filter(Boolean);

  function aiStep() {
    const a = st.ai; const pv = prov[a.provider] || {};
    const out = h('div', { class: 'ob-result' });
    const keyIn = h('input', { type: 'password', value: a.key, placeholder: pv.noKey ? '本机服务通常不需要密钥' : '粘贴 API 密钥（sk-…）' });
    keyIn.oninput = () => { a.key = keyIn.value; };
    // 模型名：可选可输；“获取模型列表”后点开即可看到服务商的全部模型
    let models = [...new Set([pv.model, pv.strongModel].filter(Boolean))];
    const modelIn = combo({ value: a.model || '', options: () => models, onInput: (v) => { a.model = v; }, onChange: (v) => { a.model = v; } });
    const urlIn = h('input', { type: 'text', value: a.baseUrl || '', class: 'mono' });
    urlIn.oninput = () => { a.baseUrl = urlIn.value; };
    const provSel = select(Object.entries(prov).map(([k, v]) => [k, v.label]), a.provider);
    provSel.onchange = () => { const p = prov[provSel.value]; Object.assign(a, { provider: provSel.value, key: '', baseUrl: p.baseUrl, model: p.model, strongModel: p.strongModel, ok: false }); aiStep2(); };
    const test = h('button', { class: 'btn primary', onclick: async () => {
      test.disabled = true; out.className = 'ob-result'; out.textContent = '正在测试：连接接口并检查函数调用能力…';
      try {
        const r = await api.llm.test({ baseUrl: a.baseUrl, model: a.model, apiKey: a.key || null });
        a.ok = r.toolCalling;
        out.className = 'ob-result ' + (r.toolCalling ? 'ok' : 'warn');
        out.textContent = r.toolCalling ? `连接成功：${r.model} 可以调用工具，用时 ${(r.ms / 1000).toFixed(1)} 秒。` : `连接成功，但 ${r.model} 没有调用工具。AI 助手需要函数调用能力，请换一个模型。`;
        await saveAI();
      } catch (e) { out.className = 'ob-result err'; out.textContent = e.message; }
      finally { test.disabled = false; }
    } }, '测试连接');
    const listBtn = h('button', { class: 'btn', onclick: async () => {
      try { const list = await api.llm.models({ baseUrl: a.baseUrl, apiKey: a.key || null }); models = list; out.className = 'ob-result ok'; out.textContent = `获取到 ${list.length} 个模型，点“模型”输入框即可选择。`; }
      catch (e) { out.className = 'ob-result err'; out.textContent = e.message; }
    } }, '获取模型列表');
    function aiStep2() { body.innerHTML = ''; aiStep(); }
    body.append(h('p', { class: 'ob-lead' }, 'AI 助手能读你的文件、生成输入、诊断报错。它需要一个支持函数调用的大模型；密钥只保存在这台电脑上并加密。'),
      h('div', { class: 'form' }, ...row('服务商', provSel), ...row('API 密钥', keyIn, pv.keyUrl ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); api.app.openExternal(pv.keyUrl); } }, '还没有密钥？去控制台创建') : null),
        ...row('模型', h('div', { class: 'inline' }, modelIn, listBtn)), ...row('接口地址', urlIn)),
      h('div', { class: 'ob-actions' }, test), out);
  }
  async function saveAI() {
    const a = st.ai;
    await api.settings.set({ llm: { enabled: true, provider: a.provider, baseUrl: a.baseUrl, model: a.model, strongModel: a.strongModel || a.model } });
    if (a.key) await api.settings.setSecret(llmKeyName(a.baseUrl), a.key);
    await reloadSettings();
  }

  function srvStep() {
    const s = st.srv;
    const out = h('div', { class: 'ob-result' });
    const F = (k, attrs = {}) => { const e = h('input', { type: 'text', value: s[k] ?? '', ...attrs }); e.oninput = () => { s[k] = attrs.type === 'number' ? +e.value : e.value; }; return e; };
    const auth = select([['password', '密码 / 动态口令'], ['key', '密钥文件'], ['agent', 'ssh-agent'], ['pageant', 'PuTTY Pageant']], s.auth);
    auth.onchange = () => { s.auth = auth.value; body.innerHTML = ''; srvStep(); };
    const savePw = h('input', { type: 'checkbox', checked: s.savePw }); savePw.onchange = () => { s.savePw = savePw.checked; };
    const authRows = s.auth === 'password' ? [...row('密码', F('password', { type: 'password', placeholder: '登录密码' })), ...row('', h('label', { class: 'check' }, savePw, '保存密码（加密）'), '需要动态口令（OTP）的集群，连接时会弹窗询问验证码')]
      : s.auth === 'key' ? row('私钥文件', h('div', { class: 'inline' }, F('keyPath', { class: 'mono', placeholder: '~/.ssh/id_ed25519' }), h('button', { class: 'btn sm', onclick: async () => { const k = await api.dialog.openKey(); if (k) { s.keyPath = k; body.innerHTML = ''; srvStep(); } } }, '浏览…'))) : [];
    const btn = h('button', { class: 'btn primary', onclick: async () => {
      if (!s.host || !s.username) { out.className = 'ob-result err'; out.textContent = '请填写主机地址和用户名'; return; }
      btn.disabled = true; out.className = 'ob-result'; out.textContent = '正在连接…（首次连接会请你确认服务器指纹）';
      try {
        const id = s.id || (s.id = 'srv_' + Math.random().toString(36).slice(2, 9));
        const others = (state.settings.servers || []).filter(x => x.id !== id);
        const srv = { id, name: s.name || s.host, host: s.host.trim(), port: +s.port || 22, username: s.username.trim(), auth: s.auth, keyPath: s.keyPath, jump: null, profile: mergeProfile(JSON.parse(JSON.stringify(DEFAULT_PROFILE))) };
        await api.settings.replace('servers', [...others, srv]);
        if (s.auth === 'password' && s.password && s.savePw) await api.settings.setSecret(`ssh:${id}:password`, s.password);
        await reloadSettings();
        await api.ssh.disconnect(id).catch(() => {});
        const once = s.auth === 'password' && s.password && !s.savePw ? { password: s.password } : {};
        const r = await api.ssh.connect(id, once);
        state.connected[id] = { home: r.home }; state.serverId = id;
        out.textContent = '已连接，正在自动探测调度系统和软件环境…';
        const d = await detectCluster(id, srv.profile);
        srv.profile = d.profile;
        await api.settings.replace('servers', [...others, srv]);
        await api.settings.set({ ui: { lastServer: id } });
        await reloadSettings();
        s.ok = true; s.notes = d.notes;
        out.className = 'ob-result ok'; out.innerHTML = '';
        out.append(h('div', {}, `连接成功：${d.user}@${d.host}`), ...d.notes.map(n => h('div', { class: 'muted' }, '• ' + n)));
        emit('conn', { id, connected: true });
      } catch (e) { out.className = 'ob-result err'; out.textContent = '连接失败：' + e.message; }
      finally { btn.disabled = false; }
    } }, '连接并自动探测');
    body.append(h('p', { class: 'ob-lead' }, '填写超算登录信息。连接后会自动识别调度系统、分区、核数内存、软件模块和 POTCAR 库，并据此生成作业脚本。'),
      h('div', { class: 'form' }, ...row('名称', F('name')), ...row('主机', F('host', { class: 'mono', placeholder: 'login.hpc.example.edu.cn' })),
        ...row('端口 / 用户名', h('div', { class: 'inline' }, F('port', { type: 'number' }), F('username', { class: 'mono', placeholder: '用户名' }))), ...row('认证方式', auth), ...authRows),
      h('div', { class: 'ob-actions' }, btn, h('span', { class: 'muted' }, '需要跳板机？完成后在 设置 → 超算服务器 里勾选')), out);
    if (s.ok) { out.className = 'ob-result ok'; out.textContent = '已连接。' + s.notes.join('；'); }
  }

  function projStep() {
    const out = h('div', { class: 'ob-result' });
    body.append(h('p', { class: 'ob-lead' }, '每个课题用一个文件夹。结构文件、输入文件、作业记录和 AI 对话都保存在里面。'),
      h('div', { class: 'ob-choices' },
        h('button', { class: 'ob-choice', onclick: async () => {
          const parent = await api.dialog.openFolder(); if (!parent) return;
          const dir = await createSampleProject(parent);
          emit('open-project-path', dir); out.className = 'ob-result ok'; out.textContent = '已创建并打开示例项目：' + dir;
        } }, h('b', {}, '创建示例项目'), h('span', {}, '含水、乙醇、苯、CO 分子与 Cu 体相、Pt(111) 表面，适合先试一遍完整流程')),
        h('button', { class: 'ob-choice', onclick: async () => {
          const d = await api.dialog.openFolder(); if (!d) return;
          emit('open-project-path', d); out.className = 'ob-result ok'; out.textContent = '已打开：' + d;
        } }, h('b', {}, '打开已有文件夹'), h('span', {}, '选择存放结构和计算的文件夹'))),
      out);
  }
  let finished = false;
  async function finish(done) {
    if (finished) return; finished = true;
    await api.settings.set({ onboarded: true });
    await reloadSettings();
    if (done) m.close();
    if (done) toast('设置完成。可以在右侧对 AI 说“帮我建一个苯分子并生成 Gaussian 优化输入”试试。', 'ok', 8000);
    log('首次设置向导完成');
  }
  go(0);
  return m;
}
void $; void icon;
