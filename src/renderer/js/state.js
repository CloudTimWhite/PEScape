// 全局状态与事件总线
import { POTCAR_SETS } from '../../core/elements.js';
import { llmBlocked } from '../../core/net.js';
export const api = window.qf;
export const state = {
  info: null,
  settings: null,
  root: null,            // 当前项目文件夹
  serverId: null,        // 当前选中的服务器
  connected: {},         // serverId -> {home}
  remotePath: {},        // serverId -> 当前远程目录
  tabs: [], active: null,
  jobs: [],
  problems: [],          // 当前文件的校验结果
  selectedLocal: null,
  selectedRemote: null,
};
const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => { const f = (e) => fn(e.detail); bus.addEventListener(name, f); return () => bus.removeEventListener(name, f); };

// 后台任务（例如安装 xTB / CREST）：关掉对话框后继续运行，在底部状态栏显示进度，点击重新打开
const bgTasks = new Map();
export function bgSet(id, { label, progress = null, kind = 'run', open = null } = {}) { bgTasks.set(id, { id, label, progress, kind, open, t: Date.now() }); emit('bg-changed'); }
export function bgDone(id) { if (bgTasks.delete(id)) emit('bg-changed'); }
export const bgList = () => [...bgTasks.values()];
export function server(id = state.serverId) { return state.settings?.servers?.find(s => s.id === id) || null; }
export function profileOf(id = state.serverId) {
  const s = server(id);
  return s?.profile || {};
}
// AI 现在能不能用；不能用时 aiBlocked() 返回原因
export const aiBlocked = () => llmBlocked(state.settings?.llm, (k) => !!state.settings?.secrets?.[k]);
export const aiReady = () => !aiBlocked();
// 元素 → 赝势名：先取设置里选的推荐表，再用“覆盖”里逐个填的
export const potcarMap = () => ({ ...(POTCAR_SETS[state.settings?.potcarSet] || {}), ...(state.settings?.potcarMap || {}) });
export async function reloadSettings() { state.settings = await api.settings.get(); emit('settings', state.settings); return state.settings; }
export function log(msg, kind = 'info') {
  const el = document.getElementById('log-view');
  if (!el) return;
  const t = new Date().toTimeString().slice(0, 8);
  const line = document.createElement('div');
  line.className = kind === 'error' ? 'err' : kind === 'ok' ? 'ok' : kind === 'warn' ? 'warn' : '';
  line.textContent = `[${t}] ${msg}`;
  el.append(line);
  el.scrollTop = el.scrollHeight;
}
