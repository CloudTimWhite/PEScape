# 更新记录

本项目的版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：`主版本.次版本.修订号`。0.x 版本表示仍处于早期阶段，功能和界面可能变化。

## [v0.0.3] - 2026-12-16 · 提交前查清“能不能跑起来”

修复用户反馈的两个问题：
1. LSF 集群提交时报“提交命令没有返回作业号：Too many tasks requested. Job not submitted.”；
2. 作业提交成功，十几秒后提示“失败：未找到主日志 OUTCAR”。实际原因是 `module load vasp-5.3.5` 提供的程序叫 `vasp` / `vasp-gamma`，没有 `vasp_std`。同时脚本申请 24 核却写了 `mpirun -np 48`，INCAR 里 `NCORE = 32` 也除不尽。

### 新增
- **提交前在超算上检查程序**：按作业脚本加载环境（module load / source …）后确认 `vasp_std`（或 `g16`）和 `mpirun` 存在。找不到时弹出“找不到 VASP 程序”窗口，列出加载后实际可用的程序（如 `vasp` 标准版、`vasp-gamma` Γ 点版、`vasp-soc`），已自动选中推荐的那个；也会列出主目录等位置找到的其他 VASP，提示需要匹配编译环境。选好后改写作业脚本并继续提交，程序名可保存到集群配置。
- **提交前检查“能不能跑起来”**，每条都可以一键修复：
  - `mpirun -np` 和向调度系统申请的核数不一致（例如申请 24 核却 `-np 48`，会 2 倍超订）→ 改为 `-np 24`；
  - `NCORE` / `NPAR` / `KPAR` 除不尽进程数（例如 24 核配 `NCORE = 32`）→ 改为合适的值（如 `NCORE = 8`）；
  - 孤立分子（三个方向都有真空）用了多个 k 点 → 改为 Γ 点；只用 Γ 点时建议改用 Γ 点专用版程序；`vasp_gam` 配多个 k 点 → 报错；
  - 分子体系 `ISPIN = 2` → 提示（只建议、不强制），确认是闭壳层可一键改为 `ISPIN = 1` 并删掉 MAGMOM。
- **作业失败时说清楚原因**：作业结束却没有主日志、或程序以非零退出码结束时，读取调度系统输出和 `vasp.out` 末尾给出原因和处理办法，不再只显示“未找到 OUTCAR”。能识别的原因包括：找不到程序（execvp error / command not found）、module 加载失败、缺少运行库、进程数超过申请的核数、缺少 POTCAR、NCORE 不匹配、内存不足、超时、段错误。结果写在作业列表里。
- **运行中巡检**：程序已经退出（退出码非零）时直接判为出错并写明原因，不再显示“程序可能刚启动”。
- **核数超过超算上限时自动修复**：提交被调度系统以“核数超过上限”拒绝时（LSF `Too many tasks requested`、Slurm `Requested node configuration is not available` / `More processors requested than permitted`、PBS `Job exceeds queue resource limits` 等），弹出“核数超过超算上限”窗口：
  - 在超算上查询这个队列每个作业最多多少核（TASKLIMIT / PROCLIMIT、MaxNodes、resources_max）、每人最多多少核、每个节点实际有多少核，给出建议核数，也可以自己改核数、换队列；
  - 确认后改写作业脚本里的核数指令和 `mpirun -np`（Gaussian 同时调整 `%nprocshared`），重新上传并提交，可以选择保存为这台超算的默认设置。
- 作业脚本的每节点核数超过集群设置时，提交窗口里可以一键“改为每节点 N 核”。
- **提交失败的提示改成说人话**：队列名不对、没有队列权限、作业时长或内存超过上限等常见原因，会写明原因和去哪里改，并附上超算的原始输出。

### 许可证变更
- **自 v0.0.3 起，本项目改用 GNU 通用公共许可证第 3 版或更新版本（GPL-3.0-or-later）**。仍然可以自由使用（包括商用）、修改和再分发，但发布修改版或基于本项目的软件时，必须同样以 GPL 公开源代码。v0.0.2 及以前的版本仍按 MIT 许可证使用。
- `src/core/ase-surface.js` 继续保持 LGPL-2.1-or-later；所有第三方组件（MIT、BSD、Unlicense、OFL、LGPL）均与 GPL-3.0 兼容，不受影响。
- 软件“设置 → 关于”页显示版权、不提供担保的声明和许可证位置。

### 修复
- LSF 的“自动探测集群环境”以前用 `lshosts` 的 ncpus 作为每节点核数，这个数可能把超线程也算上，偏大。现在优先用 `bhosts` 里节点实际能分配的核数，并且不超过所选队列每个作业的核数上限。

### 其他
- 新增 15 项单元测试（含在 bash 里实际运行队列限制查询和程序检查脚本、模拟 LSF 拒收超限作业）和 2 组端到端测试（复现用户的两个场景），共 138 项单元测试与 14 组端到端测试。
- 测试里不再出现用户截图中的用户名、服务器名等个人信息。

## [v0.0.2] - 2026-12-16 · POTCAR 找不到时自动修复

修复用户反馈的问题：提交 VASP 作业时报“在超算上拼接 POTCAR 失败：No such file or directory”，改了设置后重新提交仍然失败。

### 新增
- **提交时找不到 POTCAR 自动修复**：弹出“找不到 POTCAR”窗口，自动在超算上查找 POTCAR 库并标出是否包含所需元素，默认选中最可能的一个；也可以手动填写并检查。确认后保存到集群配置，并继续完成这次提交。
- **POTCAR 库查找**：依次查 vaspkit 配置（`~/.vaspkit` 的 `PBE_PATH`）、环境变量（`VASP_PP_PATH` / `PMG_VASP_PSP_DIR`）、常见位置，最后在共享目录里搜索含 `H/POTCAR` 的目录（限时、限深度）。“自动探测集群环境”和设置页新增的 **查找…** 按钮都使用它。只判断文件是否存在，不读取 POTCAR 内容。

### 修复
- 改了“POTCAR 库路径”或元素对照后重新提交仍用旧路径：拼接命令以前在生成输入时就存进了 `qf_calc.json` 和作业脚本。现在每次提交都按当前设置重新生成，并同步改好 `qf_calc.json` 与作业脚本。
- 拼接失败会留下空的或缺元素的 POTCAR，而且下次提交会因为“已有 POTCAR”被跳过。现在先写临时文件，全部找到才替换；每次提交都重新拼接。
- 提交失败的提示只显示第一行，“去哪里设置”的说明被截掉。现在完整显示。

### 其他
- 新增 7 项单元测试（含在 bash 里实际运行查找脚本与拼接命令）和 1 组端到端测试（复现用户场景），共 123 项单元测试与 12 组端到端测试。

## [v0.0.1] - 2026-12-15 · 首个公开版本

第一次在 GitHub 开源发布。软件此前以 QuantaForge 为名在作者自己的课题里内部迭代（内部记录见 [docs/DEV-HISTORY.md](docs/DEV-HISTORY.md)），现更名为 **化境 PEScape**。

### 功能
- **建模**：一句话描述建模（离线解析或 AI 识别）；分子（名称 / SMILES → 三维结构 + 力场优化 + 电荷多重度）；多组分与金属配位体系；372 种晶体材料 + COD 联网查询 + CIF 导入；按 Miller 指数切表面；掺杂与吸附；AI 修改生成的结构（改动原子高亮、可撤销）；xTB 预优化；CREST QCG 显式溶剂层。
- **输入生成**：Gaussian 16（104 种方法、60 种基组、184 种溶剂、GenECP 与赝势方案）、VASP（14 种泛函整组标签、自动 k 点、DFT+U、色散、偶极修正）、xTB / CREST、Multiwfn；可搜索下拉框；一句话填写参数。
- **AI 助手**（可选）：对话建模、生成输入与提交；`@` 引用本地或超算文件；所有修改红绿对比确认后才写入；Ctrl+K 改文件；多对话；支持 DeepSeek、通义千问、Kimi、智谱 GLM、Ollama、vLLM 与任何 OpenAI 兼容接口。
- **输入检查**：46 条 Gaussian 规则实时检查与一键修复；保存、AI 写入、提交前强制检查；几何问题定位；提交前检查中文、调度指令、危险命令与资源。
- **超算**：WinSCP 式站点管理（可导入 WinSCP / PuTTY / OpenSSH 配置，支持跳板机）；自动探测集群环境；远程文件面板与终端；Slurm / LSF / PBS 提交；作业面板；运行中巡检；AI 诊断报错；一键安装 xTB / CREST。
- **结果分析**：Gaussian、VASP、xTB / CREST、Multiwfn 输出解析与图表；优化轨迹动画；轨道与密度等值面。
- 启动画面与新标志；深色 / 浅色主题。

### 其他
- 以 MIT 许可证开源；`src/core/ase-surface.js`（改编自 ASE）保持 LGPL-2.1-or-later。
- 旧版（QuantaForge）的设置会在首次启动时自动迁移到 `%APPDATA%\PEScape`。
- 116 项单元测试与 11 组端到端测试。

[v0.0.3]: https://github.com/CloudTimWhite/PEScape/releases/tag/v0.0.3
[v0.0.2]: https://github.com/CloudTimWhite/PEScape/releases/tag/v0.0.2
[v0.0.1]: https://github.com/CloudTimWhite/PEScape/releases/tag/v0.0.1
