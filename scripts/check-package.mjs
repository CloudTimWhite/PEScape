// 打包后自检：运行时依赖（dependencies 及其传递依赖）必须都进了 app.asar，否则 exe 一启动就报 Cannot find module。
// 用法：node scripts/check-package.mjs [win-unpacked 目录]
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import asar from '@electron/asar';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unpacked = path.resolve(process.argv[2] || path.join(root, 'dist', 'win-unpacked'));
const asarPath = path.join(unpacked, 'resources', 'app.asar');

function runtimeDeps() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const need = new Set(), todo = Object.keys(pkg.dependencies || {});
  while (todo.length) {
    const name = todo.pop();
    if (need.has(name)) continue;
    need.add(name);
    const pj = path.join(root, 'node_modules', name, 'package.json');
    if (!fs.existsSync(pj)) continue;
    todo.push(...Object.keys(JSON.parse(fs.readFileSync(pj, 'utf8')).dependencies || {}));
  }
  return [...need];
}

const files = new Set(asar.listPackage(asarPath).map(f => f.replace(/\\/g, '/')));
const packed = (name) => files.has(`/node_modules/${name}/package.json`)
  || fs.existsSync(path.join(unpacked, 'resources', 'app.asar.unpacked', 'node_modules', name, 'package.json'));
const missing = runtimeDeps().filter(n => !packed(n));
for (const f of ['/package.json', '/src/main/main.js', '/src/renderer/index.html',
  // 许可证文本必须随安装包分发（GPL-3.0 原文、LGPL 原文、第三方声明）
  '/LICENSE', '/THIRD_PARTY_NOTICES.md', '/LICENSES/LGPL-2.1.txt', '/src/renderer/vendor/monaco/ThirdPartyNotices.txt']) if (!files.has(f)) missing.push(f);
if (missing.length) {
  console.error('✗ 安装包缺少运行时文件：', missing.join(', '));
  console.error('  常见原因：node_modules 是符号链接或不完整。请删掉 node_modules 后执行 npm ci 再打包。');
  process.exit(1);
}
console.log('✓ 安装包自检通过：运行时依赖', runtimeDeps().length, '个均已打包');
