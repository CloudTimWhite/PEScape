// 生成示例项目中的结构文件（src/assets/samples）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OCLmod from 'openchemlib';
import { moleculeFromSmiles } from '../src/core/molecule.js';
import { buildBulk, buildSurface } from '../src/core/crystal.js';
import { writeXYZ, writePOSCAR } from '../src/core/structure.js';
const OCL = OCLmod.default || OCLmod; OCL.Resources.registerFromNodejs();
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'assets', 'samples');
fs.mkdirSync(out, { recursive: true });
for (const [f, smi, t] of [['water.xyz', 'O', '水 H2O'], ['ethanol.xyz', 'CCO', '乙醇 C2H5OH'], ['benzene.xyz', 'c1ccccc1', '苯 C6H6']]) {
  fs.writeFileSync(path.join(out, f), writeXYZ(moleculeFromSmiles(OCL, smi).structure, t + '（openchemlib 构象 + MMFF94s+ 优化）'));
}
fs.writeFileSync(path.join(out, 'co.xyz'), '2\nCO 一氧化碳（吸附分子，C 端朝下）\nC 0.000000 0.000000 0.000000\nO 0.000000 0.000000 1.128000\n');
fs.writeFileSync(path.join(out, 'cu_fcc.vasp'), writePOSCAR(buildBulk({ material: 'Cu' }), { title: 'Cu fcc 体相（惯用胞 a=3.615）' }).text);
fs.writeFileSync(path.join(out, 'Pt111_slab.vasp'), writePOSCAR(buildSurface({ material: 'Pt', miller: [1, 1, 1], layers: 4, size: [3, 3], vacuum: 15, fixLayers: 2 }), { title: 'Pt(111) 3x3 四层 真空15A 底两层固定' }).text);
fs.writeFileSync(path.join(out, 'README.md'), `# 化境 PEScape 示例项目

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
`);
console.log('samples:', fs.readdirSync(out).join(' '));
