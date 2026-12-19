<div align="center">

<img src="docs/images/banner.png" alt="化境 PEScape" width="760">

# 化境 PEScape

**AI 驱动的计算化学桌面工作台**
一句话建模 · 生成 Gaussian / VASP / xTB / CREST / Multiwfn 输入 · 提交前自动检查 · 提交到你自己的超算 · 运行中巡检 · 结果与波函数可视化

[![版本](https://img.shields.io/github/v/release/CloudTimWhite/PEScape?label=版本&color=2FB3A3)](../../releases)
[![许可证](https://img.shields.io/badge/许可证-GPL--3.0-D3852A)](LICENSE)
[![平台](https://img.shields.io/badge/平台-Windows%2010%2F11%20x64-141B24)](../../releases)
[![Built with Claude](https://img.shields.io/badge/开发-由%20Claude%20协助编写-25877B)](AI_DEVELOPMENT.md)

[**⬇️ 下载最新版**](../../releases/latest) · [使用手册](docs/USER-GUIDE.md) · [更新记录](CHANGELOG.md) · [提问题 / 报 Bug](../../issues) · [English](README.en.md)

</div>

---

## 🎬 演示视频

<!--
  ▼ 视频位置预留（二选一，弄好后删掉这段注释）
  方式 1（推荐）：视频发到 B 站后，把下面链接里的 BVxxxxxxxxxx 换成你的 BV 号；
                  想换封面就替换 docs/images/video-cover.png。
  方式 2：在 GitHub 网页上编辑本文件，把一个 ≤10 MB 的 mp4 直接拖进编辑框，
          GitHub 会自动生成一行视频地址，用它替换下面这一整行即可（页面里会出现播放器）。
-->
https://github.com/user-attachments/assets/91f9a3d6-5078-4684-822c-e92c7e296a41

B站链接：https://www.bilibili.com/video/BV1LPUMzpExP/?spm_id_from=333.1387.homepage.video_card.click&vd_source=df7ab7c4a26c756cc60f6229973c8ee3

---

## 👋 写在前面

我是一个**纯萌新**——不是程序员，也不是什么软件团队，只是平时做计算化学，被“建模 → 写输入 → 传文件 → 交作业 → 盯日志 → 排错”这一长串重复劳动折腾得够呛，于是**凭着爱好，让 AI（Anthropic 的 Claude）帮我把这个软件一点点做了出来**。

需求、功能设计、在真实超算上的测试和取舍是我做的；**绝大部分代码是 Claude 在我的指导下写的**（详见 [AI_DEVELOPMENT.md](AI_DEVELOPMENT.md)）。所以它一定还有不少不完善、甚至不对的地方。

如果它对你有一点点用，我就很开心了。**非常欢迎大家一起来维护这个软件**：
- 用着不顺手、发现 Bug、算出来的输入不对 → 请到 [Issues](../../issues) 告诉我（会用就行，不用懂代码）；
- 懂计算化学的老师同学：欢迎指出参数、规则、默认值里的问题，这比代码更重要；
- 会写代码的大佬：欢迎直接提 Pull Request，也欢迎同样借助 AI 来改（请在说明里注明）。

> ⚠️ **请一定自己核对生成的输入文件和计算结果**。本软件只是帮你少做重复劳动，不能代替你对化学体系的判断。

---

## 🏔️ 名字的由来

- **化境**：“出神入化，臻于化境”；“化”也是化学的“化”。
- **PEScape** = **PES**（Potential Energy Surface，势能面）+ land**scape**（风景）——势能面上的风景。
- Logo 上半部分的青色山峰是势能面，峰顶橙色圆里的 **‡** 是过渡态，下半部分橙色碗里的台阶是反应能级。

---

## ✨ 它能做什么

<table>
<tr>
<td width="50%"><img src="docs/images/01-build-structure.png" alt="一句话建模"><br><b>一句话建模</b>：表面、掺杂、吸附一步到位</td>
<td width="50%"><img src="docs/images/02-wizard.png" alt="参数向导"><br><b>参数向导</b>：104 种方法 · 60 种基组 · 184 种溶剂</td>
</tr>
<tr>
<td><img src="docs/images/03-ai-diff.png" alt="AI 修改与红绿对比"><br><b>AI 修改输入</b>：每一处改动先给你过目</td>
<td><img src="docs/images/04-rules.png" alt="规则检查"><br><b>49 条规则检查</b>：错误拦在提交前，一键修复</td>
</tr>
<tr>
<td><img src="docs/images/05-cluster.png" alt="接入超算"><br><b>接入你自己的超算</b>：站点管理、自动探测环境</td>
<td><img src="docs/images/06-patrol.png" alt="运行中巡检"><br><b>运行中巡检</b>：作业还在跑，它已经在看</td>
</tr>
<tr>
<td><img src="docs/images/07-results.png" alt="结果分析"><br><b>结果分析</b>：能量、收敛、频率、轨迹一目了然</td>
<td><img src="docs/images/08-orbital.png" alt="波函数可视化"><br><b>波函数可视化</b>：轨道等值面直接看</td>
</tr>
</table>

### 🧪 建模
- **一句话描述就能建**：如“Pt(111) 3×3 四层表面，顶位吸附 CO”“苯酚自由基吸附在 Co3O4 的 001 晶面上，掺杂一个 Cu，苯酚自由基吸附在 Cu 上”。离线解析即可，也可以让 AI 识别。
- **分子**：输入中英文名称或 SMILES，自动生成三维结构并用力场优化，判断电荷与多重度（常用分子离线可用，其余联网查 PubChem）。
- **多组分 / 反应体系**：金属离子 + 配体 + 水自动配位组装（如“乙醛酸与 Ce(IV) 反应，周围要有好多水”），可作为过渡态搜索的初猜。
- **晶体与表面**：内置 372 种材料（金属、合金、岩盐、萤石、金红石、锐钛矿、尖晶石、刚玉、钙钛矿、层状正极、二维材料、MXene……），也可联网从 COD 开放晶体数据库查找或导入 CIF；按 Miller 指数切表面，设层数、扩胞、真空层、固定底层。
- **掺杂与吸附**：把顶层原子换成 Cu、Ni、N 等，吸附分子自动让配位原子朝下，可吸附在掺杂原子正上方。
- **让 AI 改结构**：“再把一个 Co 换成 Ni”“把苯酚自由基移到 Ni 上方 1.9 Å”，改动的原子用品红光晕标出，可逐步撤销。
- **xTB 预优化**、**CREST QCG 显式溶剂层**：先用 GFN2-xTB 把结构理顺再做 DFT。

### 📝 生成计算输入
| 软件 | 能做什么 |
|---|---|
| **Gaussian 16** | 优化、频率、优化+频率、过渡态、IRC、单点、TD-DFT、激发态优化、柔性扫描、NMR；104 种方法、60 种基组、184 种溶剂、色散校正、GenECP / 赝势方案 |
| **VASP** | 弛豫、静态自洽、DOS、能带、AIMD、频率；PBE / PBEsol / RPBE / SCAN / r2SCAN / HSE06 / PBE0 / optB86b-vdW 等 14 种泛函自动写好整组标签；自动 k 点、自旋、DFT+U、D2/D3/D4/TS/MBD 色散、偶极修正 |
| **xTB / CREST** | 优化、单点、频率、MD、构象搜索、质子化、互变异构、QCG 显式溶剂团簇；ALPB / GBSA 溶剂 |
| **Multiwfn** | ADCH / Hirshfeld / CM5 / CHELPG / MK 电荷、Mayer 键级、轨道与 ELF 格点、表面静电势、UV-Vis，可直接接在 Gaussian 计算后面（本机运行） |

泛函、基组、溶剂都是**可搜索的下拉框**（中英文都能搜，也能输入列表外的写法）；也可以用一句话填参数：“M06-2X/def2-TZVP 优化加频率，SMD 水溶剂，带一个负电荷”。

### 🤖 AI 助手（可选，需要你自己的 API 密钥）
- 在右侧对话框直接说需求：AI 会**先建模、再生成输入、需要时提交**；用 `@文件名` 引用项目或超算上的文件（也可以直接拖进对话框）。
- **所有修改先显示红（删除）绿（新增）对比**，点“接受并保存”才写入；提交作业前会再次确认。
- 在编辑器里按 **Ctrl+K**，用一句话改文件；多个对话、历史记录按项目保存。
- 支持 DeepSeek、通义千问、Kimi、智谱 GLM、本机 Ollama、私有化部署（vLLM 等）和任何 OpenAI 兼容接口。
- AI 生成的输入文件首行带 `[AI-generated]` 标记，操作记录可追溯。

### ✅ 输入检查（不需要 AI）
- **49 条 Gaussian 规则**实时检查：关键词重复、方法名写成 `B3LYP-D3`、M06 配 D3(BJ)、溶剂名拼错、基组不覆盖某些元素、GenECP 漏写赝势、多重度与电子数不匹配、`%mem` 没写单位……能自动改的有 **一键修复**。
- **保存、AI 写入、提交之前都会强制再检查一次**；几何问题（原子几乎重叠等）用红色波浪线标出并在 3D 里定位。
- 提交前还会检查：文件里的中文、调度指令与集群不一致、危险命令（`rm -rf ~`、`sudo`、传输 POTCAR 等直接阻止）、核数内存超过申请值。
- **VASP 参数自动匹配体系**：区分金属、化合物、表面和分子来设置展宽与 k 点；自由基自动开自旋；POTCAR 与 POSCAR 逐个元素核对；色散只加给有参数的泛函。

### 🖥️ 你自己的超算
- **WinSCP 式站点管理**：可从 WinSCP、PuTTY、OpenSSH config 导入（不导入密码），支持跳板机、密钥、动态口令。
- **自动探测集群环境**：调度系统（Slurm / LSF / PBS）、队列、每节点核数与内存、module、软件路径、POTCAR 库位置，自动填写。
- 远程文件面板（拖拽上传下载）、内置终端、远程日志 `tail -f`。
- **提交**：确认窗口逐步列出要做的事，只上传勾选的文件；记录作业号，作业面板定时刷新，结束后自动判断成功或失败，一键下载结果（跳过 WAVECAR / chk 等大文件）。
- **运行中巡检**：定时读取输出，显示“几何优化第 12 步 · 收敛 2/4”“已用掉 91% 作业时长”等提醒；**只报告，不会自动取消或重提作业**。
- **出错了让 AI 诊断**：读日志找原因、给出修改建议。
- **一键安装 xTB / CREST**：本机从官方 GitHub 下载后上传到你的超算账号目录（超算不需要外网），已经装好的会直接识别。

### 📊 结果分析（F8）
- Gaussian：是否正常结束、SCF 能量、优化收敛、频率与虚频、热力学量、激发态；SCF 曲线、受力曲线、IR 谱、UV-Vis 棒状谱、**优化轨迹动画**。
- VASP：能量、受力、收敛、AIMD 温度与能量曲线、DOS；常见报错（ZBRENT、EDDDAV、SGRCON……）的原因与建议。
- xTB / CREST：能量、能隙、频率、构象能量分布与构象浏览。
- Multiwfn：原子电荷表与柱状图、键级；fchk / cube 的**轨道与密度等值面**。

### 🔒 隐私与安全
- **没有 PEScape 自己的服务器，不收集任何使用数据**；计算文件的上传、下载只在你的电脑和你自己的超算之间直接进行。
- 只有在你主动使用时才会访问公开数据库：按名称查分子（PubChem）、联网查晶体（COD）、下载基组（Basis Set Exchange）、一键安装 xTB / CREST（GitHub 官方发布页），发送的只是你输入的名称、化学式或元素。
- 密码和 API 密钥用 Windows 自带的数据保护（DPAPI）加密保存在本机。
- **不包含**任何 Gaussian、VASP、Multiwfn 程序或 POTCAR，只生成文本输入文件，并通过 SSH 调用你在自己服务器上合法安装的软件。
- 使用 AI 功能时，你的对话、结构坐标和输入文件内容会发给你在设置里选的大模型服务商；不用 AI 时，这些都不会离开你的电脑和你的服务器。

---

## ⬇️ 下载与安装

1. 打开 [Releases 页面](../../releases/latest)，下载 **`PEScape-版本号-portable.exe`**（例如 `PEScape-0.0.4-portable.exe`，约 107 MB）。
2. 双击运行即可（便携版，不需要安装；每次启动先用几秒解压）。
3. 第一次运行时 Windows 可能提示“Windows 已保护你的电脑”（因为这个开源小项目还没有购买代码签名证书）：点 **更多信息 → 仍要运行**。
4. 设置保存在 `%APPDATA%\PEScape`。

> 系统要求：Windows 10 / 11（64 位）。超算端：Linux + Slurm / LSF / PBS，能用 SSH 登录。

## 🚀 5 分钟上手

1. **打开项目文件夹**：欢迎页选一个本地文件夹（或用自带的示例项目）。
2. **添加超算**：设置 → 超算服务器 → 新建站点（或从 WinSCP 导入）→ 点 **自动探测集群环境**。
3. **（可选）设置 AI**：设置 → AI，选服务商、填 API 密钥。
4. **建模**：`Ctrl+Shift+N` 新建结构，写一句话描述 → 生成 → 保存并建立计算。
5. **生成输入并提交**：向导里核对参数 → 保存并提交 → 在底部作业面板看进度。

完整说明见 **[使用手册](docs/USER-GUIDE.md)**。

---

## 📚 文档

| 文档 | 内容 |
|---|---|
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | 使用手册：每个功能怎么用、快捷键、常见问题 |
| [docs/RULES.md](docs/RULES.md) | 49 条输入检查规则的编号与说明 |
| [docs/BUILD-WINDOWS.md](docs/BUILD-WINDOWS.md) | 从源码打包 exe（零基础版） |
| [docs/DEVELOPER.md](docs/DEVELOPER.md) | 代码结构、测试、开发约定 |
| [CHANGELOG.md](CHANGELOG.md) | 版本更新记录 |
| [AI_DEVELOPMENT.md](AI_DEVELOPMENT.md) | 这个软件是怎么和 AI 一起做出来的 |

## ❓ 常见问题

<details>
<summary><b>需要会编程吗？需要 AI 吗？</b></summary>

都不需要。建模、向导、规则检查、提交、巡检、结果分析都不依赖 AI；AI 只是锦上添花，需要你自己申请 API 密钥（费用由服务商收取）。
</details>

<details>
<summary><b>支持 macOS / Linux 吗？</b></summary>

目前只发布了 Windows 版。源码基于 Electron，理论上可以打包 Linux / macOS 版，但还没有测试——欢迎有条件的朋友帮忙。
</details>

<details>
<summary><b>会不会把我的结构和数据传到别的地方？</b></summary>

不会。软件只通过 SSH 连接你自己填写的服务器；只有在你使用 AI 功能时，相关内容才会发给你选择的大模型服务商。
</details>

<details>
<summary><b>生成的输入能直接用吗？</b></summary>

大部分情况下可以，而且提交前会经过规则检查。但**计算方法和参数是否适合你的体系，需要你自己判断**。发现不合理的默认值，请提 Issue。
</details>

## 🗺️ 路线图（想法，欢迎认领）

- [ ] 安装版（带开始菜单、自动更新）与代码签名
- [ ] ORCA、CP2K、Quantum ESPRESSO 等更多软件
- [ ] Linux / macOS 版本
- [ ] 更多规则（VASP、xTB）与更聪明的报错诊断
- [ ] 英文界面

有想法请到 [Issues](../../issues) 提出来。

## 🤝 参与贡献

无论你会不会写代码都可以参与，详见 **[CONTRIBUTING.md](CONTRIBUTING.md)**。报告安全问题请看 [SECURITY.md](SECURITY.md)；参与社区请遵守 [行为准则](CODE_OF_CONDUCT.md)。

## 🤖 关于 AI 协助开发

本软件由作者提出需求、设计功能、在真实超算环境中测试并对发布内容负责；**源代码和自动化测试主要由 Anthropic 的 AI 助手 Claude 在作者指导下编写**。本项目与 Anthropic 没有任何隶属或背书关系。详见 [AI_DEVELOPMENT.md](AI_DEVELOPMENT.md)。

## ⚖️ 许可证与声明

- 自 v0.0.3 起，本项目以 **[GNU 通用公共许可证 第 3 版或更新版本（GPL-3.0-or-later）](LICENSE)** 开源。第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- Copyright (C) 2026 CloudTimWhite
- Gaussian 是 Gaussian, Inc. 的注册商标；VASP 是 VASP Software GmbH 的产品；xTB、CREST 由 Grimme 课题组开发；Multiwfn 由卢天开发。本项目与这些软件的权利人没有关联，也不包含它们的任何程序或数据。使用这些软件须遵守各自的许可协议，发表成果时请按要求引用。
- 本软件按“原样”提供，不对计算结果的正确性作任何保证。

## 📖 引用

如果这个软件对你的工作有帮助，可以在致谢中提及，或使用仓库右侧的 “Cite this repository”（见 [CITATION.cff](CITATION.cff)）。

## 🙏 致谢

感谢 [Electron](https://www.electronjs.org/)、[3Dmol.js](https://3dmol.csb.pitt.edu/)、[Monaco Editor](https://microsoft.github.io/monaco-editor/)、[xterm.js](https://xtermjs.org/)、[ssh2](https://github.com/mscdex/ssh2)、[OpenChemLib](https://github.com/cheminfo/openchemlib-js)、[ASE](https://wiki.fysik.dtu.dk/ase/) 等开源项目；感谢 xTB / CREST、Multiwfn 的作者；感谢 PubChem、COD、Basis Set Exchange 提供的开放数据。
