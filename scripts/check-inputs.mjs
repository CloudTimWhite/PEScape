#!/usr/bin/env node
// 用规则库批量检查一个文件夹里的 Gaussian 输入（.gjf / .com），用来收集误报 / 漏报、扩充 test/corpus
//   node scripts/check-inputs.mjs <文件夹> [--mem 192] [--cores 64] [--json]
// 例：在超算上对 Gaussian 自带的测试输入跑一遍（这些都是合法输入，报 error 的就是规则误报）
//   node scripts/check-inputs.mjs $g16root/g16/tests/com
import fs from 'node:fs';
import path from 'node:path';
import { validateGaussianInput } from '../src/core/gaussian.js';

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--'));
if (!dir) { console.error('用法：node scripts/check-inputs.mjs <文件夹> [--mem GB] [--cores N] [--json]'); process.exit(2); }
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? +args[i + 1] : null; };
const opts = { nodeMemGB: opt('--mem'), coresPerNode: opt('--cores') };
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(gjf|com)$/i.test(e.name)) files.push(p); } };
walk(dir);
const report = []; const byRule = {};
for (const f of files) {
  let issues;
  try { issues = validateGaussianInput(fs.readFileSync(f, 'latin1'), opts); } catch (e) { issues = [{ level: 'error', rule: 'CRASH', msg: e.message }]; }
  const bad = issues.filter(i => i.level !== 'info');
  for (const i of bad) byRule[i.rule] = (byRule[i.rule] || 0) + 1;
  if (bad.length) report.push({ file: path.relative(dir, f), issues: bad.map(i => ({ level: i.level, rule: i.rule, line: i.line, msg: i.msg })) });
}
if (args.includes('--json')) { console.log(JSON.stringify({ files: files.length, report, byRule }, null, 2)); process.exit(0); }
for (const r of report) { console.log(`\n${r.file}`); for (const i of r.issues) console.log(`  ${i.level === 'error' ? '✗' : '!'} [${i.rule}]${i.line ? ` 第 ${i.line} 行` : ''} ${i.msg}`); }
console.log(`\n共检查 ${files.length} 个文件，${report.length} 个有问题`);
for (const [k, v] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(22)} ${v}`);
