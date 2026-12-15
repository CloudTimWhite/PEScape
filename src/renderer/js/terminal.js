// SSH 交互终端（xterm.js）
import { $, h } from './dom.js';
import { state, api, emit, on, server } from './state.js';
import { toast } from './ui.js';
import { ensureConnected } from './remote.js';
import { cssVar } from './theme.js';
const termTheme = () => ({ background: cssVar('--panel'), foreground: cssVar('--text'), cursor: cssVar('--accent'), selectionBackground: cssVar('--accent-weak'), black: '#1b2430', brightBlack: cssVar('--dim') });

let term = null, fit = null, sid = null, sidServer = null;

export function initTerminal() {
  api.ssh.onShellData(({ id, data }) => { if (id === sid) term?.write(data); });
  api.ssh.onShellExit(({ id }) => { if (id === sid) { term?.write('\r\n\x1b[33m[会话已结束，按任意键重新连接]\x1b[0m\r\n'); sid = null; } });
  on('terminal', (o) => openTerminal(o || {}));
  on('theme', () => { if (term) term.options.theme = termTheme(); });
  new ResizeObserver(() => fitNow()).observe($('#term-view'));
}
function fitNow() {
  if (!term || $('#term-view').classList.contains('hidden')) return;
  try { fit.fit(); if (sid) api.ssh.shellResize(sid, term.cols, term.rows); } catch { /* */ }
}
export async function openTerminal({ cwd = null, input = null } = {}) {
  emit('panel', 'term');
  if (!state.serverId) { toast('请先配置并选择服务器', 'warn'); return; }
  if (!term) {
    term = new window.Terminal({ fontFamily: '"IBM Plex Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, convertEol: true,
      theme: termTheme(), allowProposedApi: true });
    fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open($('#term-host'));
    term.onData((d) => { if (sid) api.ssh.shellWrite(sid, d); else openTerminal({}); });
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') { navigator.clipboard.writeText(term.getSelection()); return false; }
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') { navigator.clipboard.readText().then(t => sid && api.ssh.shellWrite(sid, t)); return false; }
      return true;
    });
  }
  setTimeout(fitNow, 30);
  if (sid && sidServer !== state.serverId) { await api.ssh.shellClose(sid).catch(() => {}); sid = null; term.clear(); }
  if (!sid) {
    if (!(await ensureConnected())) return;
    term.write(`\x1b[36m连接 ${server()?.username}@${server()?.host} …\x1b[0m\r\n`);
    try { sid = await api.ssh.shellOpen(state.serverId, term.cols || 120, term.rows || 30); sidServer = state.serverId; }
    catch (e) { term.write(`\x1b[31m打开终端失败：${e.message}\x1b[0m\r\n`); return; }
  }
  if (cwd) api.ssh.shellWrite(sid, `cd '${cwd.replace(/'/g, "'\\''")}'\n`);
  // 预先输入命令但不回车，由用户确认后执行
  if (input) setTimeout(() => sid && api.ssh.shellWrite(sid, input), 400);
  term.focus();
}
export function sendToTerminal(text) { if (sid) api.ssh.shellWrite(sid, text); }
void h;
