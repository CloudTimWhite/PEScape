// 生成便携版解压时显示的启动图 build/splash.bmp：与启动页（src/renderer/splash.html）同一画面的静止版，
// 卡片大小、位置与启动页一致（两者都居中于主屏幕），解压完成后无缝换成带动画的启动页。
// 用法：npx electron scripts/make-splash.mjs（Linux 无显示器时：xvfb-run -a npx electron scripts/make-splash.mjs）
import { app, BrowserWindow, protocol, net } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { SPLASH_CARD } from '../src/main/splash.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
protocol.registerSchemesAsPrivileged([{ scheme: 'qf', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.commandLine.appendSwitch('force-device-scale-factor', '1');

// 24 位 BMP（自下而上、每行 4 字节对齐、分辨率字段非零——NSIS 只认这种）
function bmp24(bgra, w, h) {
  const stride = Math.ceil(w * 3 / 4) * 4, size = 54 + stride * h, b = Buffer.alloc(size);
  b.write('BM', 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  b.writeUInt32LE(stride * h, 34); b.writeInt32LE(2835, 38); b.writeInt32LE(2835, 42);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 4, d = 54 + (h - 1 - y) * stride + x * 3;
    b[d] = bgra[s]; b[d + 1] = bgra[s + 1]; b[d + 2] = bgra[s + 2];
  }
  return b;
}

app.whenReady().then(async () => {
  protocol.handle('qf', (req) => net.fetch(pathToFileURL(path.join(root, decodeURIComponent(new URL(req.url).pathname))).toString()));
  const { width, height } = SPLASH_CARD;
  const w = new BrowserWindow({ width, height, show: false, frame: false, useContentSize: true, backgroundColor: '#0b0f15', webPreferences: { sandbox: true } });
  await w.loadURL('qf://app/src/renderer/splash.html?still=1');   // 静止版不写版本号，换版本不用重新生成
  await w.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(r => setTimeout(r, 400)))');
  const img = await w.webContents.capturePage({ x: 0, y: 0, width, height });
  const { width: iw, height: ih } = img.getSize();
  if (iw !== width || ih !== height) throw new Error(`截图尺寸 ${iw}×${ih}，应为 ${width}×${height}`);
  fs.writeFileSync(path.join(root, 'build', 'splash.bmp'), bmp24(img.toBitmap(), iw, ih));
  console.log(`✓ build/splash.bmp ${iw}×${ih}`);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
