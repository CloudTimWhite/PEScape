# 第三方组件声明

化境 PEScape（自 v0.0.3 起以 GPL-3.0-or-later 发布；v0.0.2 及以前为 MIT）使用了以下开源组件。各组件的许可证原文随源码和安装包一起分发：安装包内见 `resources/app.asar` 中的 `LICENSE`、`THIRD_PARTY_NOTICES.md`、`LICENSES/`、`node_modules/<包名>/LICENSE` 与 `src/renderer/vendor/*/LICENSE*`（Monaco Editor 自带的第三方声明见 `src/renderer/vendor/monaco/ThirdPartyNotices.txt`）；Electron 与 Chromium 的声明见安装目录下的 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`。

| 组件 | 用途 | 许可证 |
|---|---|---|
| Electron | 桌面应用框架 | MIT |
| Chromium（随 Electron 分发） | 浏览器内核 | BSD 等，见 `LICENSES.chromium.html` |
| Monaco Editor | 代码编辑器 | MIT（其内含组件的声明见 `ThirdPartyNotices.txt`） |
| 3Dmol.js | 3D 分子显示 | BSD-3-Clause |
| xterm.js、@xterm/addon-fit | 终端 | MIT |
| ssh2 | SSH / SFTP 客户端 | MIT |
| openchemlib | SMILES 解析、三维构象生成、MMFF94 力场 | BSD-3-Clause |
| IBM Plex Sans / IBM Plex Mono（@fontsource 打包） | 界面与代码字体（拉丁字符） | SIL Open Font License 1.1 |
| asn1、bcrypt-pbkdf、tweetnacl、safer-buffer（ssh2 的依赖） | 加密与编码 | MIT / BSD-3-Clause / Unlicense / MIT |
| ASE（Atomic Simulation Environment）的表面基矢算法 | `src/core/ase-surface.js`：由 ASE `ase/build/general_surface.py` 中 `surface()` / `ext_gcd()` 改写为 JavaScript；版权归 ASE developers | **LGPL-2.1-or-later**（原文见 `LICENSES/LGPL-2.1.txt`；该文件单独保持此许可证） |

开发与打包工具（不随软件分发）：electron-builder（MIT）、resedit / pe-library（MIT）、playwright-core（Apache-2.0）。

晶体结构库中的晶格常数为文献中常用的实验值，仅用于搭建初始结构。分子名称查询可联网使用 PubChem（美国国家医学图书馆提供的公共数据库）。

## 商业软件与数据

- Gaussian 是 Gaussian, Inc. 的注册商标；VASP 是 VASP Software GmbH 的产品；xTB、CREST 由 Grimme 课题组开发；Multiwfn 由卢天开发。
- 本软件**不包含**上述任何软件的程序、源代码、赝势（POTCAR）或其他数据，只生成文本输入文件，并通过 SSH 调用用户在自己服务器上合法安装的软件。
- 使用上述软件须遵守其各自的许可协议；在发表成果时请按各软件要求引用。
- “一键安装 xTB / CREST”只是在用户操作时，从官方 GitHub 发布页（github.com/grimme-lab/xtb、github.com/crest-lab/crest）下载 Linux 预编译包并上传到用户自己的超算账号目录。xTB 与 CREST 以 LGPL-3.0 发布，本软件不打包、不修改、不再分发它们。
- “本机运行 Multiwfn”调用用户自行下载安装的 Multiwfn 程序（sobereva.com/multiwfn），本软件不包含 Multiwfn。
