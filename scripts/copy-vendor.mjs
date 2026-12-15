// 把前端第三方库复制到 src/renderer/vendor（打包时只带需要的文件）
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const V = path.join(root, 'src', 'renderer', 'vendor');
fs.rmSync(V, { recursive: true, force: true });
const cp = (from, to) => { fs.mkdirSync(path.dirname(path.join(V, to)), { recursive: true }); fs.cpSync(path.join(root, 'node_modules', from), path.join(V, to), { recursive: true }); };
cp('monaco-editor/min/vs', 'monaco/vs');
cp('monaco-editor/LICENSE', 'monaco/LICENSE');
cp('monaco-editor/ThirdPartyNotices.txt', 'monaco/ThirdPartyNotices.txt');
cp('3dmol/build/3Dmol-min.js', '3dmol/3Dmol-min.js');
cp('3dmol/LICENSE', '3dmol/LICENSE');
cp('@xterm/xterm/lib/xterm.js', 'xterm/xterm.js');
cp('@xterm/xterm/css/xterm.css', 'xterm/xterm.css');
cp('@xterm/xterm/LICENSE', 'xterm/LICENSE');
cp('@xterm/addon-fit/lib/addon-fit.js', 'xterm/addon-fit.js');
cp('@xterm/addon-fit/LICENSE', 'xterm/LICENSE-addon-fit');
cp('openchemlib/dist/openchemlib.js', 'openchemlib/openchemlib.js');
cp('openchemlib/dist/resources.json', 'openchemlib/resources.json');
cp('openchemlib/LICENSE', 'openchemlib/LICENSE');
// 字体：IBM Plex Sans / Mono（拉丁字符，SIL OFL；中文使用系统字体）
for (const w of [400, 500, 600]) cp(`@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-${w}-normal.woff2`, `fonts/plex-sans-${w}.woff2`);
for (const w of [400, 500]) cp(`@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-${w}-normal.woff2`, `fonts/plex-mono-${w}.woff2`);
cp('@fontsource/ibm-plex-sans/LICENSE', 'fonts/LICENSE-OFL.txt');
// 去掉 Monaco 中用不到的语言工作线程（ts/css/html/json），减小体积
for (const f of fs.readdirSync(path.join(V, 'monaco/vs/assets'))) if (/^(ts|css|html|json)\.worker/.test(f)) fs.rmSync(path.join(V, 'monaco/vs/assets', f));
// vs/ 根目录下的 *.worker-*.js / *Mode-*.js 是几 KB 的加载桩，editor.main 会引用，必须保留
console.log('vendor copied to', V);
const w = fs.readdirSync(path.join(V, 'monaco/vs/assets')).find(f => /^editor\.worker-.*\.js$/.test(f));
fs.writeFileSync(path.join(V, 'monaco-worker.js'), `export const EDITOR_WORKER = 'vendor/monaco/vs/assets/${w}';\n`);
