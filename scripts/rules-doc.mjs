#!/usr/bin/env node
// 由规则表生成 docs/RULES.md（规则清单 + 每条规则的反例 / 正例），并运行自检
import fs from 'node:fs';
import { GAUSSIAN_RULES, gaussianSelfTestCtx } from '../src/core/rules/gaussian.js';
import { selfTest } from '../src/core/rules/engine.js';

const fails = selfTest(GAUSSIAN_RULES, gaussianSelfTestCtx);
if (fails.length) { console.error('规则自检失败：\n' + fails.join('\n')); process.exit(1); }
const LV = { error: '错误（保存 / 提交前拦截）', warning: '警告', info: '提示' };
let md = `# Gaussian 输入检查规则库\n\n由 \`node scripts/rules-doc.mjs\` 根据 \`src/core/rules/gaussian.js\` 生成，共 ${GAUSSIAN_RULES.length} 条。\n` +
  '每条规则都带“应命中”和“不应命中”的例子，`npm test` 会逐条验证；`test/corpus/gaussian` 下的真实文件做整体回归。\n\n' +
  '新增规则：在 `GAUSSIAN_RULES` 里加一项（id、level、title、check、examples），能自动修复时在命中里给出 `edit`。\n\n| 编号 | 级别 | 说明 | 自动修复 | 反例的检查结果 |\n|---|---|---|---|---|\n';
for (const r of GAUSSIAN_RULES) {
  const bad = r.examples?.bad?.[0];
  const hit = bad ? [].concat(r.check(gaussianSelfTestCtx(bad)) || []).find(Boolean) : null;
  const cell = (x) => String(x || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  md += `| ${r.id} | ${LV[r.level]} | ${r.title} | ${cell(hit?.edit?.label)} | ${cell(hit?.msg).slice(0, 90)} |\n`;
}
fs.writeFileSync(new URL('../docs/RULES.md', import.meta.url), md);
console.log(`已生成 docs/RULES.md（${GAUSSIAN_RULES.length} 条规则）`);
