# Gaussian 输入检查规则库

由 `node scripts/rules-doc.mjs` 根据 `src/core/rules/gaussian.js` 生成，共 49 条。
每条规则都带“应命中”和“不应命中”的例子，`npm test` 会逐条验证；`test/corpus/gaussian` 下的真实文件做整体回归。

新增规则：在 `GAUSSIAN_RULES` 里加一项（id、level、title、check、examples），能自动修复时在命中里给出 `edit`。

| 编号 | 级别 | 说明 | 自动修复 | 反例的检查结果 |
|---|---|---|---|---|
| G-PARSE | 错误（保存 / 提交前拦截） | 输入无法解析 |  |  |
| G-ROUTE-HASH | 错误（保存 / 提交前拦截） | 路由行必须以 # 开头 |  | 路由行必须以 # 开头 |
| G-TITLE | 错误（保存 / 提交前拦截） | 缺少标题行 |  | 缺少标题行（路由行与电荷多重度之间需要一行标题，前后各一个空行） |
| G-ZMATRIX | 警告 | Z-矩阵或无法识别的坐标行 |  | 检测到 Z-矩阵或无法识别的坐标行，结构视窗只显示了笛卡尔坐标部分 |
| G-NO-ATOMS | 错误（保存 / 提交前拦截） | 没有原子坐标 |  | 没有读到原子坐标 |
| G-ELEMENT | 错误（保存 / 提交前拦截） | 元素符号无法识别 |  | 第 1 个原子的元素符号“Qq”无法识别 |
| G-NONASCII | 警告 | 路由 / 标题 / Link0 含中文或全角字符 |  | 第 5 行含中文或全角字符（水分子优化），超算上的 Gaussian 可能无法识别 |
| G-CM-FORMAT | 错误（保存 / 提交前拦截） | 电荷多重度行格式错误 |  | 电荷与自旋多重度行格式错误，应为两个整数，如 "0 1" |
| G-MULT-POSITIVE | 错误（保存 / 提交前拦截） | 多重度必须 ≥ 1 |  | 自旋多重度必须 ≥ 1 |
| G-PARITY | 错误（保存 / 提交前拦截） | 电子数与多重度奇偶不匹配 | 电荷多重度改为 0 1 | 电子数 10 与多重度 2 不匹配（偶数电子应为奇数多重度，奇数电子应为偶数多重度） |
| G-SPIN-TOO-HIGH | 错误（保存 / 提交前拦截） | 多重度超过电子数允许的上限 |  | 多重度 13 需要 12 个未成对电子，但体系只有 10 个电子 |
| G-OPEN-SHELL | 提示 | 开壳层体系提示 |  | 开壳层体系：Gaussian 对多重度 > 1 默认使用非限制方法（U），可考虑加 Stable=Opt 检查波函数稳定性 |
| G-DUP-KEYWORD | 错误（保存 / 提交前拦截） | 路由行关键词重复 | 合并重复关键词 | 路由行有重复的关键词：Opt 写了不止一次 |
| G-NO-MODEL | 警告 | 没有“方法/基组” |  | 没有找到 "方法/基组" 写法，请确认方法和基组 |
| G-METHOD-D3 | 错误（保存 / 提交前拦截） | 方法名里写了 -D3（Gaussian 没有这种关键词） | 改为 B3LYP + EmpiricalDispersion=GD3BJ | Gaussian 没有 “B3LYP-D3BJ” 这个方法关键词：色散校正要写成 B3LYP + EmpiricalDispersion=GD3BJ |
| G-DISP-DOUBLE | 警告 | 方法已含色散，又加了 EmpiricalDispersion | 删除 EmpiricalDispersion | wB97XD 已含色散校正，再加 EmpiricalDispersion 会重复计入 |
| G-NO-BJ | 警告 | 方法没有对应的 D3 参数 | 改为 EmpiricalDispersion=GD3 | M062X 不能加 EmpiricalDispersion=GD3BJ：没有 D3(BJ) 参数，需要色散时选 D3(零阻尼)，作业会报错或结果没有依据 |
| G-SP-OPT | 警告 | SP 与 Opt 同时出现 | 删除 SP（保留优化） | 路由行同时写了 SP（单点）和 Opt（优化），两者互相矛盾 |
| G-SOLVENT-NO-SCRF | 错误（保存 / 提交前拦截） | Solvent= 没有写在 SCRF 里 | 改为 SCRF=(…) | “Solvent=Water” 不是独立的关键词，溶剂要写在 SCRF 里：SCRF=(SMD,Solvent=Water) |
| G-SOLVENT-NAME | 警告 | SCRF 溶剂名不在 Gaussian 溶剂表中 | 改为 Solvent=Water | Gaussian 的溶剂表里没有 “Watre”，是不是 Water？ |
| G-BASIS-COVERAGE | 错误（保存 / 提交前拦截） | 基组不覆盖体系中的元素 |  | 基组 6-31G(d) 不覆盖元素：Pt |
| G-LANL2-LN | 警告 | LANL2 对镧系支持有限 |  | LANL2DZ / LANL2MB 不含镧系元素 Ce |
| G-GEN-NO-SECTION | 错误（保存 / 提交前拦截） | Gen / GenECP 缺少基组段 |  | 使用 Gen 时必须在坐标后提供基组（和赝势）段落 |
| G-GEN-MISSING-EL | 错误（保存 / 提交前拦截） | Gen 基组段漏了元素 |  | 基组段里没有给出元素 H 的基组（Gaussian 会报 “Atomic number out of range for … basis set” 之类的错误） |
| G-ECP-MISSING | 错误（保存 / 提交前拦截） | 带赝势的基组没有在赝势段里给出赝势 |  | Ce（SDD） 用的是带赝势的基组，但赝势段里没有它们：Gaussian 不会自动加上赝势，作业能跑完但结果是错的 |
| G-GENECP-NO-ECP | 警告 | GenECP 没有赝势段 |  | GenECP 需要在基组段后空一行给出赝势段；不需要赝势时路由行用 Gen |
| G-BIG-BASIS | 警告 | 四重 ζ 基组做优化 / 频率，计算量过大 | 改用 def2-TZVP | def2QZVP 是很大的基组，10 个原子的优化 / 频率会非常耗时（可能数天甚至内存不足） |
| G-ULTRAFINE | 提示 | Int=UltraFine 是 G16 默认值 |  | Gaussian 16 默认积分格点就是 UltraFine，写不写效果一样 |
| G-TS-CALCFC | 警告 | 过渡态优化没有计算初始 Hessian | 加上 CalcFC | 过渡态优化建议加 CalcFC（或 ReadFC） |
| G-TS-FREQ | 警告 | 过渡态优化后没有频率 | 加上 Freq | 过渡态优化后应做频率分析确认只有一个虚频 |
| G-IRC-FC | 警告 | IRC 没有力常数 | 加上 CalcFC | IRC 需要初始力常数：加 CalcFC，或从 TS 频率计算的 chk 读取（RCFC） |
| G-MODRED-NO-SECTION | 错误（保存 / 提交前拦截） | ModRedundant 缺少坐标定义段 |  | Opt=ModRedundant 需要在坐标后给出扫描/冻结定义，如 "B 1 2 S 10 0.1" |
| G-COUNTERPOISE | 错误（保存 / 提交前拦截） | Counterpoise 的片段标记不完整 |  | Counterpoise=2 需要每个原子都标出所属片段，有 3 个原子没有写 (Fragment=k) |
| G-TD-ROOT | 提示 | 激发态优化默认第 1 激发态 |  | 激发态优化默认优化第 1 激发态；如需其他态请加 Root=n |
| G-ANION-DIFFUSE | 提示 | 阴离子没有用弥散函数 |  | 阴离子（电荷 -1）的外层电子分布弥散，def2SVP 没有弥散函数，能量（尤其电子亲和能、反应能）误差较大 |
| G-TD-CT | 提示 | 电荷转移激发不宜用普通杂化泛函 |  | B3LYP 会明显低估电荷转移激发和里德堡激发的能量 |
| G-NMR-BASIS | 提示 | NMR 用双 ζ 基组偏小 |  | def2SVP 算化学位移偏小，误差较大 |
| G-EXTRA-UNUSED | 提示 | 坐标后有附加段，但路由行没有读取它的关键词 |  | 坐标后还有内容，但路由行里没有需要读取附加段的关键词（如 ModRedundant、Gen、Connectivity）：多余的段落可能被误读或忽略 |
| G-CHK-NEEDED | 错误（保存 / 提交前拦截） | 从 chk 读取几何但没有指定 chk |  | Geom=Check 需要 %chk 或 %OldChk 指向已有的 .chk 文件 |
| G-GUESS-READ | 警告 | Guess=Read 没有指定 chk |  | Guess=Read 需要 %chk 或 %OldChk |
| G-CHK-NAME | 错误（保存 / 提交前拦截） | chk 文件名含空格或中文 |  | 检查点文件名 “my job.chk” 含空格或中文，Gaussian 会读错文件名 |
| G-OLDCHK-SAME | 警告 | %OldChk 与 %Chk 是同一个文件 |  | %OldChk 和 %Chk 指向同一个文件：本步会覆盖要读取的检查点 |
| G-MEM-MISSING | 警告 | 没有设置 %mem | 加上 %mem | 没有设置 %mem，Gaussian 默认内存很小，大体系可能失败 |
| G-MEM-UNIT | 警告 | %mem 没写单位 | 补上单位 | %mem=16 没有单位，Gaussian 按“字”（8 字节）计算，只有 0.0 MB |
| G-NPROC-MISSING | 提示 | 没有设置并行核数 |  | 没有设置 %nprocshared，将只用 1 个核 |
| G-MEM-TOO-BIG | 错误（保存 / 提交前拦截） | %mem 超过节点内存 | 改为 %mem=51GB | %mem=200GB 超过节点可用内存的 90%（节点 64 GB） |
| G-NPROC-TOO-MANY | 错误（保存 / 提交前拦截） | %nprocshared 超过单节点核数 | 改为 32 核 | %nprocshared=128 超过单节点核数 32（Gaussian 共享内存并行只能用单节点） |
| G-CLOSE-CONTACT | 错误（保存 / 提交前拦截） | 原子距离过近 |  | 原子 4（H）与原子 2（H）只相距 0.07 Å，两个原子几乎重合（多半是重复或放错的原子） |
| G-TRAILING-BLANK | 警告 | 文件末尾缺少空行 | 末尾补空行 | 文件末尾应有空行，否则 Gaussian 可能报错 |
