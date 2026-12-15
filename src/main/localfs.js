// 本地项目文件操作
import fs from 'node:fs';
import path from 'node:path';
import { looksBinary } from './ssh.js';

const BLOCKED = /(^|[\\/])POTCAR(\.[^\\/]*)?$/i;
const HIDE = new Set(['.git', 'node_modules', '__pycache__', '.DS_Store']);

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
export function writeText(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return { path: p };
}
export function mkdir(p) { fs.mkdirSync(p, { recursive: true }); return { path: p }; }
export function rename(a, b) { if (fs.existsSync(b)) throw new Error('目标已存在：' + b); fs.renameSync(a, b); return { path: b }; }
export function exists(p) { return fs.existsSync(p); }
export function stat(p) { try { const s = fs.statSync(p); return { size: s.size, mtime: s.mtimeMs, isDir: s.isDirectory() }; } catch { return null; } }
export function copy(src, destDir) {
  const target = path.join(destDir, path.basename(src));
  fs.cpSync(src, target, { recursive: true, errorOnExist: false });
  return { path: target };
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
