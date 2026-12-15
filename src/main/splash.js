// 启动页窗口：透明、无边框、不抢焦点，居中于主屏幕。
// 卡片 560×340（四周各留 24 px 画投影），与便携版解压时 NSIS 显示的 build/splash.bmp 位置、大小一致，两者无缝衔接。
import { BrowserWindow, screen } from 'electron';

export const SPLASH_CARD = { width: 560, height: 340 };
const PAD = 24;

// intro=false：便携版刚显示过静态启动图，跳过入场动画
export function createSplash({ version = '', intro = true } = {}) {
  const W = SPLASH_CARD.width + 2 * PAD, H = SPLASH_CARD.height + 2 * PAD;
  const b = screen.getPrimaryDisplay().bounds;
  const w = new BrowserWindow({
    width: W, height: H, x: Math.round(b.x + (b.width - W) / 2), y: Math.round(b.y + (b.height - H) / 2),
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, focusable: false, show: false, title: '化境 PEScape',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  const t0 = Date.now();
  let closing = false;
  const js = (code) => { if (!w.isDestroyed()) w.webContents.executeJavaScript(code).catch(() => {}); };
  w.once('ready-to-show', () => { if (!w.isDestroyed() && !closing) w.showInactive(); });
  w.loadURL(`qf://app/src/renderer/splash.html?v=${encodeURIComponent(version)}&intro=${intro ? 1 : 0}`).catch(() => {});
  return {
    status(text, pct = null) { js(`window.qfSplash && qfSplash.status(${JSON.stringify(String(text || ''))}, ${pct == null ? 'null' : +pct})`); },
    // 界面就绪：入场动画播完后显示主窗口，启动页淡出后关闭
    close(showMain) {
      if (closing) return; closing = true;
      const minShow = intro ? 2100 : 350;
      setTimeout(() => {
        showMain();
        if (w.isDestroyed()) return;
        w.setAlwaysOnTop(true);
        js('window.qfSplash && qfSplash.out()');
        setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, 380);
      }, Math.max(0, minShow - (Date.now() - t0)));
    },
    get window() { return w; },
  };
}
