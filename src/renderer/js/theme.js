// 主题：深色（钴蓝石板）/ 浅色。颜色统一来自 CSS 变量，JS 里画图、3D、编辑器、终端都从这里取色
import { api, emit, state } from './state.js';

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const theme = () => document.documentElement.dataset.theme || 'dark';

export function applyTheme(t, { save = true } = {}) {
  const th = t === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = th;
  try { api.app.titlebar({ color: cssVar('--bar'), symbolColor: cssVar('--muted') }); } catch { /* */ }
  if (save) api.settings.set({ ui: { theme: th } }).catch(() => {});
  if (state.settings?.ui) state.settings.ui.theme = th;
  emit('theme', th);
  return th;
}
export const toggleTheme = () => applyTheme(theme() === 'dark' ? 'light' : 'dark');

// 3Dmol 用的背景色与辅助色
// 选中原子用品红色光晕：与常见元素（C 灰、H 白、O 红、N 蓝、F/Cl 绿、S 黄、P 橙）都明显不同
export const viewerColors = () => ({ background: cssVar('--canvas'), cell: cssVar('--dim'), fixed: theme() === 'light' ? '#9aa3ad' : '#5f6b7a', pick: cssVar('--accent'), bad: cssVar('--red'),
  select: theme() === 'light' ? '#d4148c' : '#ff3fc8', selectText: '#ffffff', outline: theme() === 'light' ? '#3a4452' : '#05080c' });
