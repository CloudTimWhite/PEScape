// 本地项目文件操作
import fs from 'node:fs';
import path from 'node:path';
import { looksBinary } from './ssh.js';
import { SENSITIVE } from '../core/shell.js';

const BLOCKED = /(^|[\\/])POTCAR(\.[^\\/]*)?$/i;
const HIDE = new Set(['.git', 'node_modules', '__pycache__', '.DS_Store']);

// 把项目内的相对 / 绝对路径解析成真实路径；指向项目外面（..、前缀相同的另一个文件夹、符号链接）或敏感文件时抛错。AI 的文件操作都经过这里
export function inside(root, p) {
  const base = fs.realpathSync(root), full = path.resolve(root, String(p || '.'));
  // 文件可能还不存在：取最近的已存在的上级目录的真实路径
  let dir = full; const rest = [];
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) { rest.unshift(path.basename(dir)); dir = path.dirname(dir); }
  const real = path.join(fs.realpathSync(dir), ...rest), fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  if (fold(real) !== fold(base) && !fold(real).startsWith(fold(base) + path.sep)) throw new Error('只能访问项目文件夹内的文件：' + p);
  if (SENSITIVE.test(real.slice(base.length))) throw new Error('这是私钥或凭据类文件，AI 不能读取或修改：' + p);
  return full;
}
// 会被系统直接执行的文件：不从软件里打开
export const EXECUTABLE = /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|pif|lnk|hta|cpl|reg|jar|app|desktop)$/i;
export function list(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => !HIDE.has(e.name))
    .map(e => {
      const p = path.join(dir, e.name);
      let st = null; try { st = fs.statSync(p); } catch { /* 断开的链接 */ }
      return { name: e.name, path: p, type: st?.isDirectory() ? 'dir' : 'file', size: st?.size ?? 0, mtime: st?.mtimeMs ?? 0 };
    });
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return { path: dir, entries };
}
export function readText(p, { maxBytes = 8 * 1024 * 1024, tail = false } = {}) {
  if (BLOCKED.test(p)) throw new Error('POTCAR 受 VASP 许可保护，本软件不读取其内容');
  const st = fs.statSync(p);
  if (st.isDirectory()) throw new Error('这是目录：' + p);
  const len = Math.min(st.size, maxBytes);
  const start = tail && st.size > maxBytes ? st.size - maxBytes : 0;
  const fd = fs.openSync(p, 'r');
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, start);
  fs.closeSync(fd);
  return { path: p, text: buf.toString('utf8'), truncated: st.size > len, size: st.size, binary: looksBinary(buf) };
}
// 界面永远不需要写这些位置：软件自己的设置与密钥、SSH 目录、开机启动目录
const NO_WRITE = /[\\/]\.ssh[\\/]|[\\/]Start Menu[\\/]Programs[\\/]Startup[\\/]/i;
let privateDir = null;
export function protect(dir) { privateDir = path.resolve(dir); }
const assertWritable = (p) => { const f = path.resolve(p); if (NO_WRITE.test(f) || (privateDir && [path.join(privateDir, 'settings.json'), path.join(privateDir, 'secrets.json')].includes(f))) throw new Error('不允许写入这个位置：' + p); };
export function writeText(p, text) {
  assertWritable(p);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return { path: p };
}
export function mkdir(p) { fs.mkdirSync(p, { recursive: true }); return { path: p }; }
export function rename(a, b) { assertWritable(a); assertWritable(b); if (fs.existsSync(b)) throw new Error('目标已存在：' + b); fs.renameSync(a, b); return { path: b }; }
export function exists(p) { return fs.existsSync(p); }
export function stat(p) { try { const s = fs.statSync(p); return { size: s.size, mtime: s.mtimeMs, isDir: s.isDirectory() }; } catch { return null; } }
export function copy(src, destDir) {
  const target = path.join(destDir, path.basename(src));
  assertWritable(target);
  fs.cpSync(src, target, { recursive: true, errorOnExist: false });
  return { path: target };
}
// 导出干净的项目副本：不带软件记录（对话、服务器、作业）、Git 记录和 POTCAR，并去掉 qf_calc.json 里的服务器信息
export function exportCopy(root, destDir) {
  const target = path.join(destDir, path.basename(root) + '_share');
  if (fs.existsSync(target)) throw new Error('目标文件夹已存在：' + target);
  if (path.resolve(target).startsWith(path.resolve(root) + path.sep)) throw new Error('请选择项目文件夹以外的位置');
  let count = 0;
  fs.cpSync(root, target, { recursive: true, filter: (src) => { const n = path.basename(src); const keep = !['.qforge', '.git', 'node_modules'].includes(n) && !BLOCKED.test(src) && !SENSITIVE.test(src.slice(root.length)) && !fs.lstatSync(src).isSymbolicLink(); if (keep && fs.statSync(src).isFile()) count++; return keep; } });
  const clean = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) clean(f); else if (e.name === 'qf_calc.json') { try { const { server, remoteDir, profile, ...m } = JSON.parse(fs.readFileSync(f, 'utf8')); fs.writeFileSync(f, JSON.stringify(m, null, 2) + '\n'); } catch { /* 不是 JSON 就保留原样 */ } } } };
  clean(target);
  return { path: target, count };
}
// 读取同目录下的若干兄弟文件（用于结果分析时组合 OUTCAR + OSZICAR + INCAR 等）
export function siblings(p, names, maxBytes = 4 * 1024 * 1024) {
  const dir = path.dirname(p);
  const out = {};
  for (const n of names) {
    const f = path.join(dir, n);
    if (fs.existsSync(f) && !BLOCKED.test(f)) { try { out[n] = readText(f, { maxBytes, tail: true }).text; } catch { /* */ } }
  }
  return out;
}
