# 从源码打包化境 PEScape 的 exe

这份说明从一台“什么都没装”的 Windows 电脑开始，一步步把源码变成 `PEScape-0.0.4-portable.exe`。全程大约 15–30 分钟，大部分时间在下载依赖。

如果只想一键完成：装好 Node.js（第 1 步）、**先把 zip 完整解压**（第 2 步），然后双击源码根目录里的 **`build-windows.bat`** 即可。它会：
1. 检查 package.json 是否完整、Node.js 版本是否 ≥ 20、是否在压缩包里直接运行、路径里有没有中文或空格；
2. 自动设置国内镜像（npmmirror，可用环境变量 `npm_config_registry`、`ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR` 改成别的）；
3. `npm install` → `npm test` → `npm run dist:win`；任何一步失败都会停下并用中文说明原因；
4. 成功后列出生成的 exe 并打开 `dist` 文件夹。

也可以在 PowerShell 里执行 `npm run build`（等同于双击 bat）；`npm run build -- --skip-test` 跳过测试。

---

## 1. 安装 Node.js（只需一次）

1. 打开 <https://nodejs.org/zh-cn/download>（打不开时可用镜像 <https://npmmirror.com/mirrors/node/>），下载 **Node.js 22 LTS** 的 Windows 安装包（`node-v22.x.x-x64.msi`）。
2. 双击安装，一路“下一步”。安装器里的 “Automatically install the necessary tools” 不需要勾选。
3. 打开“开始菜单 → Windows PowerShell”，输入下面两行检查，能看到版本号就成功了：
   ```powershell
   node -v      # 应显示 v22.x.x（不低于 v20）
   npm -v
   ```

## 2. 解压源码

把 `PEScape-0.0.4-source.zip` 解压到一个**不含中文和空格**的路径，例如 `D:\dev\pescape`。
（中文路径一般也能打包，但个别工具在中文路径下会出奇怪的错误，用英文路径最省事。）

## 3. 打开命令行并进入源码目录

在 `D:\dev\pescape` 文件夹的空白处按住 Shift 点右键 →“在此处打开 PowerShell 窗口”（Windows 11 是“在终端中打开”）。或者：
```powershell
cd D:\dev\pescape
```

## 4. 设置国内镜像（在中国大陆强烈建议）

Electron 本体（约 110 MB）默认从 GitHub 下载，国内经常很慢或失败。在**同一个 PowerShell 窗口**里先执行：
```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
```
（如果用的是 cmd 而不是 PowerShell，写法是 `set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。）

## 5. 安装依赖

```powershell
npm install --registry=https://registry.npmmirror.com
```
看到 `added xxx packages` 就成功了。出现 `npm WARN` 不用管；出现 `ERR!` 见文末“常见问题”。

## 6. 打包

```powershell
npm run dist:win
```
这一步会依次：
1. 把编辑器、3D 显示、终端、化学库、字体等前端组件复制到 `src/renderer/vendor`；
2. 用 electron-builder 生成 `dist\win-unpacked\`（未压缩的程序目录）；
3. 用纯 JS 工具 resedit 给 `PEScape.exe` 写入图标和版本信息；
4. 打便携版时带上解压期间显示的启动图 `build/splash.bmp`（解压完成后换成带动画的启动页）；
5. 生成便携版 **`dist\PEScape-0.0.4-portable.exe`**。

完成后会显示类似 `✓ PEScape-0.0.4-portable.exe 107.3 MB`。把这个 exe 复制给别人就能直接运行。

> 想要“解压即用、启动更快”的版本：`dist\win-unpacked` 整个文件夹也可以直接用，双击里面的 `PEScape.exe`。

---

## 开发时常用的命令

| 命令 | 作用 |
|---|---|
| `npm start` | 不打包，直接运行（改完代码看效果最快） |
| `npm run build` | 一键检查 + 安装依赖 + 测试 + 打包（与双击 build-windows.bat 相同） |
| `npm test` | 单元与集成测试（结构、四种软件输入、SSH、建模、几何编辑、巡检、xTB/CREST 检测、本机 Multiwfn、大模型接口异常等，约 40 秒） |
| `npm run e2e` | 端到端界面测试：真实启动程序，连模拟超算（Slurm 与 LSF）和模拟大模型，自动点完整流程（约 12 分钟） |
| `npm run audit` | 界面遮挡审计：4 种窗口尺寸 × 25 个界面，检查重叠、遮挡、截断，并截图（约 12 分钟） |
| `node test/mock-sshd.js 2222` | 启动一个模拟超算（用户 `zhang`，密码 `secret`），在软件里添加 `127.0.0.1:2222` 就能手动试提交 |
| `npm run dist:win` | 打包 Windows 便携版 exe |

在 Linux 服务器上跑端到端测试需要虚拟显示：`xvfb-run -a npm run e2e`。

## 改了代码之后

- 改界面：`src/renderer/`（`js/` 是逻辑，`styles.css` 是样式，深浅两套配色在文件开头的变量里）。
- 改化学逻辑：`src/core/`（每个软件一个文件，都有单元测试）。
- 改版本号：`package.json` 里的 `"version"`，exe 文件名和“关于”页会跟着变。
- 改图标 / 标志：把新的设计稿放进 `build/brand`（`svg/mark_transparent.svg`、`png/app_icon.png`、`png/app_icon.ico`），运行 `python scripts/make-brand.py`，会更新 exe 图标 `build/icon.ico`、窗口图标 `src/assets/icon.png` 和界面里的标志 `src/renderer/js/logo.js`。
- 改启动页：修改 `src/renderer/splash.html`；便携版解压时显示的静态启动图 `build/splash.bmp` 用 `npx electron scripts/make-splash.mjs` 重新生成（Linux 无显示器时前面加 `xvfb-run -a`）。启动页可在“设置 → 界面与安全”里关闭。
- 改示例项目：修改 `scripts/make-samples.mjs` 后运行 `node scripts/make-samples.mjs`。

改完先 `npm test`，再 `npm run dist:win`。

## 其他平台

- **Linux**：`npm run dist:linux` 生成 AppImage/目录版（需要在 Linux 上执行）。
- **在 Linux 上打 Windows 包**：`npm run dist:win` 同样可用，不需要 Wine（本发布包就是这样打出来的）。
- **macOS**：需要在 Mac 上执行 `npx electron-builder --mac`；未签名的程序首次打开要在“系统设置 → 隐私与安全性”里允许。

## 常见问题

**双击 build-windows.bat 后出现 `Missing script: "test"` / `Missing script: "dist:win"`**
说明当前目录的 package.json 不完整（例如被打包后的精简版覆盖）。请重新从 GitHub 下载源码，或 `git checkout package.json` 恢复。

**提示“没有找到 Node.js”**
安装 Node.js（第 1 步）后，**关掉再重新打开**资源管理器或命令行窗口，让新的 PATH 生效。

**`npm install` 卡在 electron 或报 `RequestError: connect ETIMEDOUT`**
没有设置镜像，或设置时和执行 install 不在同一个窗口。重新执行第 4 步再执行第 5 步。

**报 `EPERM` / `operation not permitted`**
杀毒软件或资源管理器占用了文件。关掉正在运行的 PEScape 和打开着 `dist` 的资源管理器窗口，必要时把源码目录加入杀毒软件白名单，再重试。

**`npm run dist:win` 报 `Cannot find module ... vendor`**
前端组件没复制成功。单独执行 `npm run vendor`，确认 `src/renderer/vendor` 里有 monaco、3dmol、xterm、openchemlib、fonts 五个文件夹后再打包。

**打包时提示 `✗ 安装包缺少运行时文件：asn1, ...`**
这是打包后的自检（`scripts/check-package.mjs`）在拦截一个启动即崩溃的安装包，多半是 `node_modules` 不完整或是从别处链接过来的。删掉 `node_modules` 文件夹，执行 `npm ci`，再重新打包。

**生成的 exe 双击后被 Windows 拦截**
这一版没有数字签名，SmartScreen 会提示“Windows 已保护你的电脑”，点“更多信息 → 仍要运行”。要彻底消除提示，需要购买代码签名证书，并在 `package.json` 的 `build.win` 里配置签名。

**公司/学校电脑没有管理员权限**
Node.js 也有免安装的 zip 版：下载 `node-v22.x.x-win-x64.zip` 解压，把解压目录加入当前窗口的 PATH：`$env:Path = "D:\tools\node-v22.x.x-win-x64;" + $env:Path`，然后从第 3 步继续。
