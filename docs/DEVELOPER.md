# 化境 PEScape 开发说明

> 说明：测试文件名和下文中的 1.0.x 是开源前的内部开发版本号（当时软件名为 QuantaForge），对应 `docs/DEV-HISTORY.md` 里的记录；公开版本从 v0.0.1 开始。

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面框架 | Electron 45（主进程 ESM，预加载脚本 CommonJS + contextIsolation + sandbox） |
| 界面 | 原生 ES 模块（无打包器），Monaco Editor 0.58、3Dmol.js 2.5、xterm.js 6、openchemlib 9、IBM Plex 字体 |
| SSH / SFTP | ssh2（纯 JS）：密码、密钥、ssh-agent、键盘交互（OTP）、跳板机、TOFU 主机指纹 |
| 大模型 | OpenAI 兼容 `/chat/completions` + 函数调用；密钥只在主进程（safeStorage 加密） |
| 打包 | electron-builder（Linux 上交叉打 Windows 便携版）+ resedit（纯 JS 写入 exe 图标与版本信息，不需要 Wine） |

## 目录结构

```
src/
  core/          与界面无关的化学逻辑（Node 与浏览器都能运行，有单元测试）
    structure.js   结构解析/写出（XYZ、GJF、POSCAR、CIF、Gaussian log）、扩胞、真空、固定、吸附
    gaussian.js    Gaussian 输入生成、日志解析、报错诊断（输入检查在 rules/gaussian.js）
    gjf.js         Gaussian 输入的通用解析：段落布局（行号）、路由行分词 / 合并 / 增删关键词、--Link1-- 拆分
    basis.js       Gaussian 内置基组的元素覆盖表、GenECP 段落（SDD / LANL2DZ / def2-ECP / Stuttgart 小核 / 镧系 4f 进核大核）、BSE gaussian94 解析
    rules/engine.js    规则引擎：运行规则表、应用修改、全部自动修复、规则自检（正反例）
    rules/gaussian.js  Gaussian 输入检查规则库（49 条，每条带正反例；能自动修复的给出 edit）
    system.js      体系分类：金属 / 化合物 / 分子、哪些方向是真空；展宽、k 点间距的默认值都从这里取
    spin.js        离子未成对电子数、分子默认多重度与候选自旋态、VASP 初始磁矩、反铁磁排列（Gaussian / xTB / VASP / 建模共用）
    symmetry.js    平移对称（原胞判断与转换）、点群、不可约 k 点、晶格类型识别
    shell.js       拼进超算命令的名称与路径校验 / 加引号、敏感文件判断、本地安全文件名
    net.js         AI 接口地址判断（本机 / 内网 / 公网）、按域名分开的密钥名称、“现在能不能用 AI”
    calcmeta.js    清理 qf_calc.json / jobs.json（可能来自别人的项目）
    vasp.js        INCAR/KPOINTS/POSCAR 生成、POTCAR 拼接方案、校验、OUTCAR/OSZICAR/DOSCAR 解析、报错诊断
    potcar.js      POTCAR 库查找脚本（vaspkit / 环境变量 / 常见位置 / 搜索）、候选排序、缺失解析、作业脚本拼接行改写
    limits.js      提交被拒的识别与中文说明、队列 / 分区核数限制查询与解析、核数建议、改写脚本核数（调度指令 + mpirun -np）
    runcheck.js    “能不能跑起来”：启动行解析、-np / NCORE / KPAR / k 点 / ISPIN 检查与一键修复、超算上的程序检查、作业失败诊断
    xtb.js         xTB/CREST 命令、校验、输出解析（含 CREST QCG）、预优化作业与结果读取
    multiwfn.js    Multiwfn 批处理配方、输出解析
    scheduler.js   Slurm/PBS/LSF 作业脚本、提交命令、队列状态解析
    analyze.js     文件类型识别 + 统一结果分析（摘要、问题、图表数据）
    molecule.js    SMILES→3D（openchemlib + MMFF94）、常用分子名称库（含自由基、离子、常见污染物）、结构编辑操作（含不需要原子序号的 dope / place_on，操作说明 EDIT_OPS_DOC 供两处 AI 工具共用）
    complex.js     多组分体系（金属配位多面体、两齿螯合、第一 / 第二水合层、刚体整理 relaxFragments / cleanClusters）：离子识别、反应/配位位点、反应物对与过渡态初猜、金属离子 + 配体、水合离子、电荷与多重度估计
    crystal.js     晶体原型（30 种）与 370+ 种材料库、149 个常用表面、四指数、终止面、Miller 指数切表面（ASE 算法移植，板层在底部、按 Å 尺寸扩胞）、表面掺杂 dopeSurface、吸附位点与自动取向（可指定吸附在某个原子上）
    geomedit.js    GaussView 式几何编辑：键长/键角/二面角（固定/只动原子/动基团）、所连基团、镜像、ModRedundant 行
    inputedit.js   已有输入文件的最小改动（gjf 路由、INCAR、KPOINTS、坐标段、冻结标记、ModRedundant 约束段）
    patrol.js      运行中巡检：只读远程命令、Gaussian/VASP/xTB 进度与提醒、时长与预计剩余时间、AI 解读提示词
    tools.js       超算上 xTB/CREST 的检测命令（加载命令、安装目录、主目录下一层、conda）、结果解析、检测结果 → 加载命令（envFromDetect）、作业脚本补环境行
    catalog.js     选项目录：Gaussian 方法 / 基组 / 溶剂 / 色散、VASP 泛函（整组 INCAR 标签）与 IVDW、xTB 溶剂（向导、参数面板、AI、描述解析共用）
    ascii.js / intent.js   提交前检查（ASCII、危险命令）；一句话需求解析（含掺杂 / 元素替换 / 吸附在掺杂原子上）
  main/          Electron 主进程
    main.js        窗口、qf:// 协议、菜单、IPC、启动页与主窗口的切换
    splash.js      启动页窗口（透明无边框，居中于主屏幕，与便携版解压启动图同位置同大小）
    ssh.js         SSH/SFTP/终端管理
    localfs.js     本地文件
    store.js       设置与加密密钥
    llm.js         大模型接口
    local.js       本机程序：Multiwfn 批量运行与交互窗口、formchk、xtb 预优化（只运行设置里选择、文件名含程序名的可执行文件）
    tools.js       xTB/CREST 安装包：从官方 GitHub 发布页下载（只允许 GitHub 域名）或使用本地安装包
    sites.js       WinSCP / PuTTY / OpenSSH 站点导入（不读密码）
    preload.cjs    暴露给界面的白名单 API（window.qf）
  renderer/      界面
    index.html / styles.css
    splash.html      启动页（js/splash.js：标志入场动画、启动进度；?still=1 为生成 build/splash.bmp 用的静止画面）
    js/logo.js       标志（由 scripts/make-brand.py 生成；按部件加 class，颜色随主题）
    js/app.js        入口、布局、菜单命令、状态栏、欢迎页
    js/editor.js     Monaco、语法高亮、悬停文档、标签页、校验标记、结果视图、对比确认、Ctrl+K
    js/viewer.js     3D 结构、测量、晶胞、超胞预览、多帧播放
    js/explorer.js   本地项目树
    js/remote.js     远程文件浏览（类 WinSCP）与传输队列
    js/jobs.js       作业提交、状态跟踪、结果下载
    js/patrol.js     运行中巡检的定时、作业面板“进度 / 巡检”一栏与详情窗口（只报告，不自动操作）
    js/localrun.js   本机运行 Multiwfn（准备波函数、确认、进度、结果）
    js/clustertools.js  xTB/CREST 检测与一键安装对话框
    js/inspector.js  右侧“参数 / 结构”面板（含几何参数卡片）
    js/terminal.js   SSH 终端
    js/calc.js       计算准备（向导与 AI 共用）
    js/wizard.js     新建计算向导
    js/chat.js       AI 智能体（工具定义与实现、确认卡片、多个对话的保存与切换、拖放引用）
    js/build.js      新建结构对话框与建模函数（分子 / 多组分 / 晶体（含 COD 联网）/ 表面 / 吸附）、保存位置、进度清单、建模工具定义
    js/picker.js     结构 / 波函数文件选择器（已打开、最近修改、按文件夹、搜索、3D 预览）；超算文件选择器、超算目录选择器（提交时选远程目录）
    js/savedlg.js    保存对话框：项目文件夹树、新建文件夹、结构文件名、计算名称 / 输入文件名 / 脚本名 / 子文件夹
    js/cubeview.js   cube 等值面查看器
    js/gate.js       保存 / 接受修改 / 提交 / AI 写入前的强制检查窗口（一键修复、全部自动修复、确认误报）、文件夹批量检查
    js/basisdlg.js   重元素基组 / 赝势方案选择（联网 BSE 下载与缓存在主进程 chem:bse）
    js/xtbpre.js     GFN2-xTB 预优化（本机 / 超算登录节点，约束距离）
    js/onboarding.js 首次启动向导
    js/cluster.js    超算环境自动探测（含 xTB / CREST：与安装窗口同一套检测，自己写的加载命令不会被清空）
    js/potcarfix.js  提交时找不到 POTCAR：在超算上查找 POTCAR 库、核对所需元素、保存选定路径后继续提交
    js/coresfix.js   提交被拒“核数超过上限”：查询队列限制、建议核数、可保存为集群默认设置后重新提交
    js/exefix.js     提交前在超算上检查程序（vasp_std / g16 / mpirun），找不到时列出可用的程序让用户选
    js/theme.js      深浅主题与配色取值
    js/settings.js   设置
    js/ui.js         通用组件：弹窗、确认、提示、右键菜单、可搜索下拉框 combo（点开显示全部、打字过滤、可输入列表外的值；不要用 <input list>，它只显示与当前值匹配的项）
test/
  core.test.js     核心逻辑单元测试
  builder.test.js  建模（SMILES、晶体、516 种表面、吸附位点、结构编辑）
  robust.test.js   大模型接口异常、Windows 路径、四种软件输入矩阵、性能
  ssh.test.js      SSH/SFTP/作业/OTP/终端集成测试（模拟 SSH 服务器，含 Slurm 与 LSF）
  edit.test.js     提交前检查（ASCII、调度指令、危险命令）、LSF、已有输入文件的参数修改、需求描述解析、站点导入
  geom.test.js     键长/键角/二面角（固定/原子/基团、环）、冻结标记、ModRedundant
  rules.test.js    规则库：每条规则的正反例、自动修复是否修好、test/corpus 真实文件回归、多步作业、基组覆盖与 GenECP 方案
  v106.test.js     1.0.6：xTB 预优化（参数、约束、结果读取）、多组分约束对、CREST QCG 作业与输出、生成器输出全部通过规则库
  corpus/gaussian/ 回归集：good/ 必须零错误零警告；bad/ 第一行 “! expect: 规则编号” 标注应报出的规则（“! allow:” 列出允许的警告）
  v105.test.js     1.0.5：route 去重与检查（重复关键词、镧系 def2、超大基组）、CREST 结果解析、新晶体原型的键长与配位、所有材料无重叠、表面预设/四指数/终止面/二维单层
  v104.test.js     1.0.4：Ce(IV)+乙醛酸+水的配位层、去质子、两齿、整理多分子体系、文件名
  v103.test.js     1.0.3：尖晶石/刚玉/锐钛矿、板层位置与尺寸、吸附取向、离子识别、多组分组装、fchk/cube、结果页头部
  patrol.test.js   运行中巡检（用真实 bash 执行巡检命令）：Gaussian 优化/频率/报错、VASP 弛豫/AIMD、xTB/CREST、时长与日志停滞
  tools.test.js    xTB/CREST 检测与环境设置、GitHub 安装包选择、本机 Multiwfn 运行
  v107.test.js     1.0.7：自己安装的 xTB/CREST（多版本、GLIBC、conda、路径空格）、自动探测填写加载命令、作业脚本补环境行；表面掺杂、吸附在掺杂原子上、dope / place_on、描述解析
  v004.test.js     v0.0.4：安全与化学参数，每个问题一组正反例；材料库 × 任务全量生成自检
  mock-sshd.js     模拟超算：真实 bash + SFTP + 假 Slurm + 假 g16/vasp/xtb/crest/Multiwfn
  e2e/             Electron 端到端测试（Playwright）+ 假大模型
                   full / flows2 / flows3（首次向导、建模、AI 建模提交）/ faults（故障注入）/ looks（深浅主题截图）
                   flows4（参数/结构面板、LSF、站点）/ flows5（拖放引用、多个对话、几何参数、巡检、本机 Multiwfn、安装 xTB/CREST）
                   flows10（1.0.7：下拉框与选项清单）
                   flows11（v0.0.2：POTCAR 库查找与提交时修复）
                   flows12（v0.0.3：提交被拒“核数超过上限”时查询队列限制并修复）
                   flows13（v0.0.3：-np / NCORE / k 点检查与一键修复、找不到 vasp_std 时选程序、作业失败诊断）
                   flows14（v0.0.4：无密钥不外发、密钥分开、自旋态点选、换原胞、POTCAR 跟随 POSCAR、恶意项目文件、NELECT、AI 权限）
                   flows9（1.0.7：新标志、自动探测 / 安装窗口识别 ~/BMZ 下的 xTB/CREST 并能提交、掺杂建模与 AI 修改、启动页）
                   flows8（1.0.6：赝势方案与 BSE、保存 / 接受 / 提交前检查、规则一键修复、文件夹检查、AI 写入前检查、xTB 预优化、CREST QCG）
                   flows6（1.0.3/1.0.4）/ flows7（1.0.5：提交时浏览超算目录、重复关键词一键合并、AI 检查、定位文件、超算 fchk→Multiwfn、表面预设与终止面、CREST 结果页）
scripts/
  copy-vendor.mjs  复制前端第三方库到 src/renderer/vendor
  build-win.mjs    Windows 打包
  check-package.mjs 打包后自检：运行时依赖是否都进了 app.asar（build-win 会自动调用）
  build-all.mjs    一键检查 + 安装依赖 + 测试 + 打包（build-windows.bat / npm run build）
  run-tests.mjs    运行全部单元测试（不依赖 shell 通配符）
  make-brand.py    由 build/brand（Logo 设计稿）生成 exe / 窗口图标与 src/renderer/js/logo.js
  make-splash.mjs  生成便携版解压时显示的启动图 build/splash.bmp（与启动页同一画面的静止版）
```

## 常用命令

```bash
npm install
node scripts/copy-vendor.mjs      # 首次运行前必须执行
npm start                         # 开发运行
npm test                          # 单元 + 集成测试
xvfb-run -a node test/e2e/full.mjs     # 端到端（Linux 无显示器时用 xvfb）
xvfb-run -a node test/e2e/flows2.mjs
xvfb-run -a node test/e2e/flows4.mjs    # 参数/结构面板、红绿对比、LSF 提交、站点管理
xvfb-run -a node test/e2e/flows5.mjs    # 1.0.1/1.0.2：拖放引用、多个对话、几何参数、巡检、本机 Multiwfn、安装 xTB/CREST
xvfb-run -a node test/e2e/flows6.mjs    # 1.0.3：结果页滚动与头部、结果页→Multiwfn、结构选择器、多组分建模、表面尺寸与位置、AI 进度、@高亮、cube、后台安装
xvfb-run -a node test/e2e/flows7.mjs    # 1.0.5：远程目录选择、route 去重、AI 检查、定位文件、超算 fchk、表面预设/终止面/二维、CREST 结果页
xvfb-run -a node test/e2e/flows8.mjs    # 1.0.6：规则库 / 赝势 / 强制检查 / xTB 预优化 / QCG
xvfb-run -a node test/e2e/flows10.mjs   # 1.0.7：下拉框选项完整、选了一项后其他仍在、键盘与搜索、VASP 泛函
xvfb-run -a node test/e2e/flows11.mjs   # v0.0.2：POTCAR 库查找（vaspkit / 环境变量 / 搜索）、提交时找不到 POTCAR 自动修复
xvfb-run -a node test/e2e/flows12.mjs   # v0.0.3：LSF “Too many tasks requested” → 查询队列上限 → 改核数重新提交；探测用 bhosts 槽数
xvfb-run -a node test/e2e/flows13.mjs   # v0.0.3：module 只提供 vasp / vasp-gamma → 提交前选程序；-np 48 vs 24 核、NCORE=32 一键修复；execvp 失败诊断
xvfb-run -a node test/e2e/flows14.mjs   # v0.0.4：无密钥不外发、自旋态点选、换原胞、POTCAR 跟随 POSCAR、恶意项目文件、AI 权限
xvfb-run -a node test/e2e/flows9.mjs    # 1.0.7：标志、xTB/CREST 自动探测与采用已安装版本、掺杂建模与 AI 修改、启动页
node scripts/check-inputs.mjs <文件夹>  # 用规则库批量检查一批 .gjf（收集误报 / 漏报，扩充 test/corpus）
node scripts/rules-doc.mjs             # 生成 docs/RULES.md（规则清单）
xvfb-run -a node test/e2e/layout-audit.mjs   # 界面遮挡审计（4 种窗口尺寸 × 30 余个界面），截图在 /tmp/qf-audit；ONLY=名称1,名称2 只审计指定界面
npm run dist:win                  # 打 Windows 便携版 → dist/PEScape-x.y.z-portable.exe
```

`node test/mock-sshd.js 2222` 可以单独启动一个模拟超算（用户 zhang，密码 secret），用来在界面上手动试用；`node test/mock-sshd.js 2222 - lsf` 启动 LSF（bsub）版本。

## 设计约束（改代码时请保持）

1. **只编排、不分发**：不打包任何商业软件、POTCAR。
2. **POTCAR 永不经过本机与 AI**：本地读取、远程读取、AI 工具、远程命令四处都有拦截；ENCUT 检查只用远端 `grep ENMAX` 的数值。
3. **写入和提交必须确认**：AI 的 `write_files` / `edit_file` 先显示对比；`submit_job`、`remote_command` 先出确认卡片。
4. **AI 生成可追溯**：AI 写的输入文件带 `[AI-generated]` 注释；操作记录写入 `.qforge/provenance.jsonl`。
5. **密钥不进界面**：API 密钥与 SSH 密码只在主进程读取。
6. **向导与 AI 共用 `calc.js`**：保证两条路径生成的文件一致、都经过同一套校验。
7. **巡检只读、只报告**：`patrol.js` 的远程命令只有 grep/awk/tail/stat（有单元测试检查不含 POTCAR、rm、重定向等），不会自动取消、修改或重新提交作业。
8. **输入检查只在规则库里写**（`src/core/rules/gaussian.js`）：新增检查 = 在规则表里加一项（id、level、title、check、examples 正反例），能自动修复时命中里给出 `edit`；不要在别处再写一套。保存 / 接受修改 / 提交 / AI 写入都经过 `renderer/js/gate.js`。
9. **基组覆盖以 Gaussian 官方表为准**（`src/core/basis.js`）：不认识的基组返回 null（不报错），宁可漏报也不误拦。
10. **路由行统一经过 `normalizeRoute`**：Gaussian 关键词（任务类型、额外关键词、参数面板）拼接后都要去重合并，单值关键词冲突时保留后者并提示；校验器同样会报“重复关键词”并给出一键修复。
11. **晶体原型新增后要做配位检查**：`test/v105.test.js` 会对所有材料检查最近原子距离，新原型请补一条键长 / 配位数断言。
12. **不要从 app.asar 里解压文件到源码目录**：1.0.0 曾因此把 package.json 覆盖成精简版；`test/robust.test.js` 会检查 package.json 的 scripts / devDependencies / build 是否完整。

## 扩展新软件（例如 ORCA、CP2K）

1. 在 `src/core/` 新增 `orca.js`：输入生成、校验、输出解析、报错知识库。
2. `scheduler.js` 增加作业脚本函数；`analyze.js` 增加文件类型识别与分析分支。
3. `renderer/js/calc.js` 的 `prepareCalc` 增加分支；`wizard.js` 增加表单；`chat.js` 增加 `make_orca_input` 工具。
4. 在 `test/core.test.js` 加测试，在 `test/mock-sshd.js` 加假程序。
