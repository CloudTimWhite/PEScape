# 更新记录

本项目的版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：`主版本.次版本.修订号`。0.x 版本表示仍处于早期阶段，功能和界面可能变化。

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

[v0.0.2]: https://github.com/CloudTimWhite/PEScape/releases/tag/v0.0.2
[v0.0.1]: https://github.com/CloudTimWhite/PEScape/releases/tag/v0.0.1
