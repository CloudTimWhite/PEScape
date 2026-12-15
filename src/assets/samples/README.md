# 化境 PEScape 示例项目

| 文件 | 内容 | 可以试试 |
|---|---|---|
| water.xyz / ethanol.xyz / benzene.xyz | 小分子（已用力场预优化） | 新建 Gaussian 优化+频率，或 xTB 预优化 |
| co.xyz | CO 分子 | 作为吸附分子放到 Pt(111) 上 |
| cu_fcc.vasp | Cu 体相 | VASP 晶格弛豫 |
| Pt111_slab.vasp | Pt(111) 3×3 四层表面，底两层已固定 | VASP 表面弛豫，或放 CO 做吸附 |

也可以直接对右侧 AI 说：
- “帮我建一个咖啡因分子，生成 B3LYP-D3/def2-SVP 优化+频率输入”
- “在 Pt111_slab.vasp 的 fcc 空位上放一个 CO，生成 VASP 弛豫输入”
- “用 CREST 搜一下乙醇的构象”
