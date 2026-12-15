// 一键打包（Windows / Linux 通用）：安装依赖 → 测试 → 打包
// 不依赖当前目录：总是在本脚本所在项目（含 package.json 的目录）里执行，
// 避免“在压缩包里直接双击 bat”或“把 bat 拷到别处运行”时 npm 跑到别的目录去（表现为 Missing script: "test"）。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const say = (s = '') => console.log(s);
const fail = (msg, hint = '') => { say(''); say('[失败] ' + msg); if (hint) say(hint); say('详细说明见 docs\\BUILD-WINDOWS.md 末尾的“常见问题”。'); process.exit(1); };

say('============================================');
say('  化境 PEScape 一键打包');
say('============================================');
say('项目目录：' + root);

// ---------- 0. 检查运行环境 ----------
const pkgFile = path.join(root, 'package.json');
if (!fs.existsSync(pkgFile)) fail('没有找到 package.json。', '请先把压缩包“全部解压”，再运行解压后文件夹里的 build-windows.bat（不要在压缩包预览窗口里直接双击）。');
let pkg;
try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); } catch (e) { fail('package.json 读取失败：' + e.message, '文件可能在解压时损坏，请重新解压。'); }
if (!pkg.scripts?.test || !pkg.scripts?.['dist:win']) fail('package.json 不完整（缺少 test / dist:win 脚本）。', '请用发布的源码包重新解压，不要和其他项目的文件混在一起。');
say(`化境 PEScape 版本：${pkg.version}`);
const [maj] = process.versions.node.split('.').map(Number);
say(`Node.js：v${process.versions.node}`);
if (maj < 20) fail(`Node.js 版本太旧（需要 20 或更高，推荐 22 LTS）。`, '到 https://nodejs.org/zh-cn/download 下载新版安装后重试。');
const tmp = os.tmpdir().toLowerCase();
if (root.toLowerCase().startsWith(tmp) && /temp\d*_|\.zip/i.test(root)) fail('看起来是在压缩包里直接运行的（位于临时目录）。', '请先“全部解压”到例如 D:\\dev\\qforge，再运行里面的 build-windows.bat。');
if (/[^\x00-\x7F]/.test(root)) say('[提示] 项目路径含中文：一般也能打包；如果遇到奇怪的错误，请把文件夹移到纯英文路径（如 D:\\dev\\qforge）再试。');
if (/\s/.test(root)) say('[提示] 项目路径含空格：一般也能打包；如遇错误请移到无空格的路径。');

// 国内镜像（可用环境变量覆盖）
const env = {
  ...process.env,
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR: process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/',
  npm_config_registry: process.env.npm_config_registry || 'https://registry.npmmirror.com',
};
// Windows 上 npm 是 npm.cmd，Node 20+ 要求通过 shell 启动；cwd 固定为含 package.json 的项目目录，npm 不会再去上层目录找
const npm = (args, label) => {
  say(''); say(label);
  const r = spawnSync(win ? 'npm.cmd' : 'npm', args, { cwd: root, env, stdio: 'inherit', shell: win });
  if (r.error) fail(`无法运行 npm：${r.error.message}`, '确认安装 Node.js 时勾选了“Add to PATH”，或重新打开一个命令行窗口再试。');
  return r.status ?? 1;
};

const skipTest = process.argv.includes('--skip-test');
if (npm(['install', '--no-audit', '--no-fund'], '[1/3] 安装依赖（首次约 5–15 分钟）...') !== 0) fail('依赖安装失败。', '多半是网络问题：确认能访问 registry.npmmirror.com，然后重试。');
if (!skipTest) {
  if (npm(['test'], '[2/3] 运行测试...') !== 0) say('[警告] 有测试没有通过，仍继续打包。请把上方输出发给开发者。');
} else say('\n[2/3] 已跳过测试（--skip-test）');
if (npm(['run', 'dist:win'], '[3/3] 打包 exe（约 2–5 分钟）...') !== 0) fail('打包失败。', '常见原因：杀毒软件占用文件（EPERM）、网络下载 Electron 失败。');

const dist = path.join(root, 'dist');
const exe = fs.existsSync(dist) ? fs.readdirSync(dist).filter(f => /\.exe$/i.test(f)) : [];
say(''); say('完成！');
for (const f of exe) say(`  ${path.join(dist, f)}  (${(fs.statSync(path.join(dist, f)).size / 1048576).toFixed(1)} MB)`);
if (win && exe.length) spawnSync('explorer', [dist], { stdio: 'ignore' });
