# 参与贡献

谢谢你愿意帮忙！作者自己也是萌新，所以**任何形式的帮助都非常欢迎**，不需要你是程序员。

## 不写代码也能帮忙

- **报告问题**：到 [Issues](../../issues) 点 “New issue” → 选“问题反馈”，按模板写清楚：做了什么、期望什么、实际发生了什么、软件版本。截图很有帮助。
  - ⚠️ 贴日志或截图前，**请删掉服务器地址、用户名、密码、API 密钥和未发表的结构**。
- **计算化学方面的意见**：默认参数不合理、规则误报 / 漏报、某个软件的写法不对——这些对项目最有价值，请直接开 Issue。
- **提新想法**：选“功能建议”模板。
- **完善文档**：使用手册里看不懂、写错的地方，直接指出来就行。

## 写代码

### 准备环境
1. 安装 [Node.js 22 LTS](https://nodejs.org/zh-cn/download)（安装时勾选 “Add to PATH”）和 [Git](https://git-scm.com/)。
2. Fork 本仓库并克隆到本地，在项目目录运行：
   ```bash
   npm install          # 安装依赖（首次较慢）
   npm start            # 启动开发版
   npm test             # 运行单元测试
   ```
3. 打包 Windows 便携版：`npm run dist:win`（详见 [docs/BUILD-WINDOWS.md](docs/BUILD-WINDOWS.md)）。
4. 代码结构、端到端测试和开发约定见 [docs/DEVELOPER.md](docs/DEVELOPER.md)。

### 提交 Pull Request
1. 从 `main` 新建分支，例如 `fix/solvent-typo`、`feat/orca-input`。
2. 一个 PR 只做一件事；改了功能请顺手补测试（`test/` 下）。
3. 确认 `npm test` 全部通过。
4. 按 PR 模板说明改了什么、怎么测的。

### 用 AI 写代码？完全欢迎
本项目本身就是在 AI（Claude）帮助下写的，所以**欢迎你同样借助 AI**。只有两点请求：
- 在 PR 描述里说明用了哪个 AI，并在提交信息末尾加一行：`Assisted-by: <工具名>`；
- 你自己要读懂、测过并对提交的代码负责。

### 约定
- 界面文字用简体中文；生成到输入文件、文件夹名、作业名里的内容只用英文（ASCII）。
- 不要把任何商业软件的程序、源代码、赝势（POTCAR）或受版权保护的数据放进仓库。
- 新增第三方代码或库时，在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 里写明来源和许可证，并确认它与 GPL-3.0 兼容（MIT、BSD、Apache-2.0、LGPL 等都可以）。
- 你提交的贡献将按本项目的许可证（GPL-3.0-or-later）发布。

## 行为准则
参与本项目请遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
