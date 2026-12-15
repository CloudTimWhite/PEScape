// 运行中巡检（界面部分）：按设置的间隔，对“运行中”且开启了巡检的作业执行只读巡检命令，
// 在作业面板显示“到哪一步 + 提醒”，可选让 AI 用三行话解读。
// 巡检只报告：不会自动取消、修改或重新提交作业；这些操作只能由你在面板里点按钮完成。
import { h, icon } from './dom.js';
import { state, api, emit, on, log } from './state.js';
import { modal, toast } from './ui.js';
import { isConnected, ensureConnected } from './remote.js';
import { openFile } from './editor.js';
import { patrolCommand, patrolReport, patrolPrompt, fmtDuration } from '../../core/patrol.js';

export const PATROL_DEFAULTS = { enabled: true, interval: 10, ai: 'changes', notify: true };
export const patrolSettings = () => ({ ...PATROL_DEFAULTS, ...(state.settings?.patrol || {}) });
const tails = new Map();          // 日志末尾只保存在内存里，不写入 jobs.json
const running = new Set();
let hooks = { render: () => {}, save: async () => {}, cancel: null };
let tick = null;

export function initPatrol({ render, save, cancel = null }) {
  hooks = { render, save, cancel };
  clearInterval(tick);
  tick = setInterval(runDue, 30000);
  // 连接上服务器后稍等片刻做一次（让状态刷新先完成）
  on('conn', ({ connected }) => { if (connected) setTimeout(runDue, 6000); });
}
const isOn = (j) => j.patrol?.on !== false;
export const intervalMs = () => Math.max(2, Math.min(720, +patrolSettings().interval || 10)) * 60000;

let busy = false;
export async function runDue() {
  const P = patrolSettings();
  if (busy || !P.enabled) return;
  const due = state.jobs.filter(j => j.state === 'running' && isOn(j) && isConnected(j.server) && Date.now() - (j.patrol?.last || 0) >= intervalMs());
  if (!due.length) return;
  busy = true;
  try { for (const j of due) await patrolJob(j, { quiet: true }); }
  finally { busy = false; }
}

// 巡检一个作业；ai: true 强制让 AI 解读，false 不解读，null 按设置
const inflight = new Map();
// 同一作业正在巡检时，再次请求会等待那一次的结果（不会重复执行）
export function patrolJob(j, opts = {}) {
  if (inflight.has(j)) return inflight.get(j);
  const p = doPatrol(j, opts).finally(() => { inflight.delete(j); emit('patrol-updated', j); });
  inflight.set(j, p);
  return p;
}
async function doPatrol(j, { quiet = false, ai = null } = {}) {
  if (!isConnected(j.server)) { if (quiet) return null; if (!(await ensureConnected(j.server))) return null; }
  running.add(j); hooks.render();
  try {
    j.patrol = { on: true, hist: [], seen: [], ...(j.patrol || {}) };
    const r = await api.ssh.exec(j.server, patrolCommand(j), { timeout: 60000 });
    if (r.code !== 0 && !r.stdout) throw new Error((r.stderr || '巡检命令执行失败').trim().slice(0, 200));
    const prev = j.patrol.report;
    const R = patrolReport(j, r.stdout, { hist: j.patrol.hist, intervalMin: intervalMs() / 60000 });
    tails.set(j, R.tail); delete R.tail;
    const seen = new Set(j.patrol.seen);
    const fresh = R.alerts.filter(a => a.level !== 'info' && !seen.has(a.key));
    j.patrol.seen = [...new Set([...j.patrol.seen, ...R.alerts.map(a => a.key)])].slice(-60);
    if (R.count != null) j.patrol.hist = [...j.patrol.hist, { t: R.t, n: R.count, kind: R.kind }].slice(-24);
    j.patrol.report = R; j.patrol.last = Date.now(); j.patrol.error = null;
    const changed = !prev || prev.kind !== R.kind;
    // AI 解读：按设置在“阶段变化或出现新提醒时”或“每次巡检”调用；没有配置 AI 时跳过
    const mode = patrolSettings().ai;
    const wantAI = ai ?? (mode === 'always' || (mode === 'changes' && (changed || fresh.length)));
    if (wantAI && aiConfigured()) await explain(j, R, { quiet: ai == null });
    await hooks.save(); hooks.render();
    if (fresh.length) notify(j, fresh);
    log(`巡检 ${j.id}（${j.name}）：${R.stage}${R.alerts.length ? '；' + R.alerts.map(a => a.msg).join('；') : ''}`, fresh.some(a => a.level === 'error') ? 'error' : fresh.length ? 'warn' : 'info');
    return R;
  } catch (e) {
    j.patrol = { ...(j.patrol || {}), error: e.message, last: Date.now() };
    if (!quiet) toast('巡检失败：' + e.message, 'error');
    log(`巡检 ${j.id} 失败：${e.message}`, 'warn');
    await hooks.save(); return null;
  } finally { running.delete(j); hooks.render(); }
}
const aiConfigured = () => !!(state.settings?.llm?.baseUrl && state.settings?.llm?.model);
async function explain(j, R, { quiet = true } = {}) {
  try {
    const r = await api.llm.chat({ messages: patrolPrompt(j, { ...R, tail: tails.get(j) || [] }) });
    const text = String(r.message?.content || '').trim().replace(/\n{2,}/g, '\n').slice(0, 600);
    if (text) { j.patrol.ai = { text, t: Date.now(), model: r.model || '' }; j.patrol.aiError = null; }
  } catch (e) {
    j.patrol.aiError = e.message;
    if (!quiet) toast('AI 解读失败：' + e.message, 'error');
  }
}
function notify(j, fresh) {
  if (!patrolSettings().notify) return;
  const worst = fresh.some(a => a.level === 'error') ? 'error' : 'warn';
  toast(`巡检提醒 · 作业 ${j.id}（${j.name}）：${fresh[0].msg}${fresh.length > 1 ? ` 等 ${fresh.length} 条` : ''}`, worst, 9000);
  try { if (document.hidden || !document.hasFocus()) new Notification('化境 PEScape 巡检提醒', { body: `作业 ${j.id} ${j.name}：${fresh[0].msg}` }); } catch { /* */ }
}

// ---------- 作业面板 ----------
export function setPatrol(j, on) {
  j.patrol = { hist: [], seen: [], ...(j.patrol || {}), on };
  hooks.save(); hooks.render();
  toast(on ? `已恢复作业 ${j.id} 的巡检` : `已暂停作业 ${j.id} 的巡检`, 'ok', 1500);
  if (on && j.state === 'running') setTimeout(runDue, 500);
}
const LV = { error: '错误', warn: '注意', info: '提示' };
const pad = (n) => String(n).padStart(2, '0');
const hm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const ymdhm = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(t)}`; };
function badge(R) {
  const n = { error: 0, warn: 0, info: 0 };
  for (const a of R?.alerts || []) n[a.level]++;
  const lv = n.error ? 'error' : n.warn ? 'warn' : n.info ? 'info' : null;
  return lv ? h('span', { class: 'pbadge ' + lv, title: `${n.error} 个错误 · ${n.warn} 个注意 · ${n.info} 个提示` }, String(n.error + n.warn || n.info)) : null;
}
export function patrolCell(j) {
  const P = patrolSettings(), R = j.patrol?.report, on = isOn(j);
  const act = ['running', 'queued', 'submitted', 'unknown'].includes(j.state);
  const busyNow = running.has(j);
  const txt = busyNow ? '巡检中…' : j.state === 'queued' ? '排队中，开始运行后自动巡检' : R ? R.stage : j.state === 'running' ? (P.enabled && on ? (isConnected(j.server) ? '等待第一次巡检' : '连接服务器后开始巡检') : '巡检已暂停') : '';
  const toggle = act ? h('button', { class: 'icon-btn ptoggle' + (on && P.enabled ? ' on' : ''), title: !P.enabled ? '巡检已在设置中关闭' : on ? '暂停这个作业的巡检' : '恢复这个作业的巡检', disabled: !P.enabled,
    onclick: (e) => { e.stopPropagation(); setPatrol(j, !on); } }, icon(on && P.enabled ? 'eye' : 'pause')) : null;
  const when = j.patrol?.last ? new Date(j.patrol.last) : null;
  const meta = R && act ? h('div', { class: 'dim pmeta' }, when ? `${hm(when)} 巡检` : '',
    R.progress != null && R.progress > 0 && R.progress < 1 ? ` · ${(R.progress * 100).toFixed(R.progress < 0.1 ? 1 : 0)}%` : '', R.eta ? ` · 约剩 ${fmtDuration(R.eta)}` : '') : null;
  const cell = h('td', { class: 'pcell' + (R || act ? ' click' : ''), title: R ? `${R.stage}${R.alerts.length ? '\n' + R.alerts.map(a => `【${LV[a.level]}】${a.msg}`).join('\n') : ''}\n（点击查看详情）` : '' },
    h('div', { class: 'prow' }, toggle, h('span', { class: 'ptxt' + (R ? '' : ' dim') }, txt), badge(R)), meta,
    j.patrol?.error && act ? h('div', { class: 'perr' }, '上次巡检失败：' + j.patrol.error.slice(0, 60)) : null);
  if (R || act) cell.onclick = () => openPatrol(j);
  return cell;
}
export function patrolBar() {
  const P = patrolSettings();
  const n = state.jobs.filter(j => j.state === 'running').length;
  return h('span', { class: 'pbar' },
    h('button', { class: 'btn sm ghost' + (P.enabled ? ' on' : ''), title: P.enabled ? '暂停全部作业的运行中巡检' : '开启运行中巡检', onclick: async () => {
      await api.settings.set({ patrol: { ...P, enabled: !P.enabled } }); state.settings.patrol = { ...P, enabled: !P.enabled };
      hooks.render(); toast(P.enabled ? '已暂停全部巡检' : '已开启巡检', 'ok', 1500); if (!P.enabled) setTimeout(runDue, 300);
    } }, icon(P.enabled ? 'eye' : 'pause'), P.enabled ? `巡检：每 ${+P.interval || 10} 分钟` : '巡检已暂停'),
    h('button', { class: 'btn sm ghost', title: '巡检间隔、AI 解读与通知', onclick: () => emit('open-settings', 'patrol') }, icon('settings')),
    n && P.enabled ? h('button', { class: 'btn sm ghost', title: '立即巡检所有运行中的作业', onclick: async () => { for (const j of state.jobs.filter(x => x.state === 'running' && isOn(x))) await patrolJob(j); } }, icon('refresh'), '立即巡检') : null);
}
// 给 AI 对话用的一句话
export function patrolStatusText(j) {
  const R = j.patrol?.report; if (!R) return '';
  return `最近一次巡检：${R.stage}${R.alerts.length ? '；提醒：' + R.alerts.map(a => a.msg).join('；') : ''}。`;
}

// 详情窗口
export function openPatrol(j) {
  const body = h('div', { class: 'patrol' });
  const draw = () => {
    body.innerHTML = '';
    const R = j.patrol?.report, on = isOn(j);
    body.append(h('div', { class: 'p-stage' }, R ? R.stage : '还没有巡检结果'));
    if (R?.progress != null) body.append(h('div', { class: 'p-prog' }, h('div', { style: { width: `${Math.max(0, Math.min(1, R.progress)) * 100}%` } })));
    if (R?.metrics?.length) body.append(h('div', { class: 'p-metrics' }, ...R.metrics.flatMap(([k, v]) => [h('span', { class: 'dim' }, k), h('span', { class: 'mono' }, v)])));
    if (R?.series?.y?.length > 1) body.append(spark(R.series));
    const al = R?.alerts || [];
    body.append(h('h4', {}, al.length ? `提醒（${al.length}）` : '提醒'));
    body.append(al.length ? h('div', { class: 'p-alerts' }, ...al.map(a => h('div', { class: 'issue ' + (a.level === 'warn' ? 'warning' : a.level) },
      h('div', {}, h('div', {}, h('b', {}, `${LV[a.level]}　`), a.msg), a.fix ? h('div', { class: 'fix' }, a.fix) : null)))) : h('div', { class: 'dim' }, R ? '没有发现问题' : '—'));
    const aiBox = h('div', { class: 'p-ai' });
    if (j.patrol?.ai) aiBox.append(h('div', { class: 'p-ai-h' }, icon('sparkle'), `AI 解读　${hm(j.patrol.ai.t)}${j.patrol.ai.model ? ' · ' + j.patrol.ai.model : ''}`), ...j.patrol.ai.text.split('\n').map(l => { const m = l.match(/^(进度|提醒|建议)[:：]\s*(.*)$/); return h('div', { class: 'p-ai-l' }, m ? [h('b', {}, m[1] + '：'), m[2]] : l); }));
    else aiBox.append(h('div', { class: 'dim' }, aiConfigured() ? 'AI 会在阶段变化或出现新提醒时自动解读（可在设置中修改）' : '配置 AI 模型后可自动解读巡检结果'));
    if (j.patrol?.aiError) aiBox.append(h('div', { class: 'perr' }, 'AI 解读失败：' + j.patrol.aiError.slice(0, 120)));
    body.append(h('h4', {}, 'AI 解读'), aiBox);
    const last = j.patrol?.last ? new Date(j.patrol.last) : null;
    body.append(h('div', { class: 'dim p-foot' }, last ? `上次巡检 ${ymdhm(last)}` : '', on && patrolSettings().enabled && j.state === 'running' ? `　下次约 ${hm((j.patrol?.last || Date.now()) + intervalMs())}` : '　（巡检已暂停）',
      h('div', {}, '巡检只读取日志并给出提醒，不会自动取消或重新提交作业。')));
  };
  const B = (label, fn, cls = 'btn') => h('button', { class: cls, onclick: fn }, label);
  const off = on('patrol-updated', (x) => { if (x === j && body.isConnected) draw(); });
  const m = modal({ title: `运行中巡检 · 作业 ${j.id}（${j.name}）`, body, width: 640, className: 'patrol-modal', onClose: () => off?.(), footer: [
    B('查看日志', () => { m.close(); openFile(`${j.remoteDir}/${j.mainLog}`, { remote: j.server, as: 'text', tail: true }); }),
    B(isOn(j) ? '暂停巡检' : '恢复巡检', (e) => { setPatrol(j, !isOn(j)); e.currentTarget.textContent = isOn(j) ? '暂停巡检' : '恢复巡检'; draw(); }),
    ['running', 'queued', 'submitted', 'unknown'].includes(j.state) && hooks.cancel ? B('取消作业…', async () => { m.close(); await hooks.cancel(j); }, 'btn danger') : null,
    h('span', { style: { flex: 1 } }),
    B('让 AI 详细分析', () => { m.close(); emit('ask-ai', { text: `作业 ${j.id}（${j.name}）正在运行。${patrolStatusText(j)}请读取 @remote:${j.remoteDir}/${j.mainLog} 的最新内容，判断计算是否正常、要不要干预，并给出具体建议。只给建议，不要自动取消或重新提交。` }); }),
    B('立即巡检', async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = '巡检中…'; await patrolJob(j, { ai: aiConfigured() ? true : false }); b.disabled = false; b.textContent = '立即巡检'; draw(); }, 'btn primary'),
  ].filter(Boolean) });
  draw();
  return m;
}
// 迷你曲线（能量随步数）
function spark({ label, y }) {
  const W = 560, H = 70, P = 4;
  const lo = Math.min(...y), hi = Math.max(...y), span = hi - lo || 1;
  const pts = y.map((v, i) => `${(P + (i / (y.length - 1)) * (W - 2 * P)).toFixed(1)},${(H - P - ((v - lo) / span) * (H - 2 * P)).toFixed(1)}`).join(' ');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'p-spark'); svg.setAttribute('preserveAspectRatio', 'none');
  svg.innerHTML = `<polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`;
  return h('div', { class: 'p-spark-w' }, h('div', { class: 'dim' }, `${label}（最近 ${y.length} 步，${lo.toFixed(5)} ～ ${hi.toFixed(5)}）`), svg);
}
