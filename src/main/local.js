// 本机程序：Multiwfn（批量运行与交互窗口）、formchk、xtb（结构预优化）。只运行用户在设置里选择的、文件名含相应程序名的可执行文件
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const runs = new Map();   // reqId → child

function checkExe(exe) {
  if (!exe) throw new Error('还没有设置 Multiwfn 程序路径（设置 → 本机程序）');
  if (!path.isAbsolute(exe)) throw new Error('Multiwfn 程序路径必须是完整路径');
  if (!/multiwfn/i.test(path.basename(exe))) throw new Error('程序文件名中应包含 Multiwfn（为安全起见只运行 Multiwfn）');
  let st; try { st = fs.statSync(exe); } catch { throw new Error('找不到程序：' + exe); }
  if (!st.isFile()) throw new Error('不是可执行文件：' + exe);
  return exe;
}
const envFor = (exe) => ({ ...process.env, Multiwfnpath: path.dirname(exe), OMP_STACKSIZE: process.env.OMP_STACKSIZE || '200M' });

// 检测：启动后立即关闭输入，读取开头的版本信息
export function checkMultiwfn(exe) {
  try { checkExe(exe); } catch (e) { return Promise.resolve({ ok: false, error: e.message }); }
  return new Promise((resolve) => {
    let out = '', done = false;
    const fin = (r) => { if (!done) { done = true; clearTimeout(t); try { p.kill(); } catch { /* */ } resolve(r); } };
    let p;
    try { p = spawn(exe, [], { cwd: os.tmpdir(), env: envFor(exe), windowsHide: true }); } catch (e) { resolve({ ok: false, error: e.message }); return; }
    const t = setTimeout(() => fin(out ? { ok: true, version: version(out) } : { ok: false, error: '程序没有响应（10 秒）' }), 10000);
    const on = (d) => { out += d; if (/version/i.test(out) && /\n/.test(out.slice(out.search(/version/i)))) fin({ ok: true, version: version(out) }); };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('error', (e) => fin({ ok: false, error: e.message }));
    p.on('exit', () => fin(out ? { ok: true, version: version(out) } : { ok: false, error: '程序启动后立即退出，没有输出' }));
    try { p.stdin.end(); } catch { /* */ }
  });
}
const version = (s) => { const m = s.match(/Version\s+([^\s,]+)[^\n]*/i); return m ? 'Multiwfn ' + m[0].replace(/\s+/g, ' ').trim().slice(0, 80) : 'Multiwfn 可以运行'; };

// 批量运行：Multiwfn <file> -nt N < 命令序列 > multiwfn.out
export function runMultiwfn({ exe, cwd, file, input, threads = 0, out = 'multiwfn.out', reqId, timeoutMin = 600 }, onProgress) {
  checkExe(exe);
  if (!cwd || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('计算目录不存在');
  // 波函数可以在计算目录或其上级目录（如 ../job.fchk）；不允许以 - 开头（避免被当成命令行选项）
  if (!file || /^-/.test(file) || /[\0\n\r"]/.test(file)) throw new Error('波函数文件名不合法');
  const abs = path.resolve(cwd, file);
  let fst = null; try { fst = fs.statSync(abs); } catch { /* */ }
  if (!fst?.isFile()) throw new Error('找不到波函数文件 ' + file);
  file = path.relative(cwd, abs) || path.basename(abs);
  if (/[\\/]/.test(out)) throw new Error('输出文件名不合法');
  if (String(input || '').length > 200000) throw new Error('命令序列过长');
  const nt = Math.max(1, Math.min(256, +threads || Math.max(1, Math.min(os.cpus().length, 16))));
  const ws = fs.createWriteStream(path.join(cwd, out));
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(exe, [file, '-nt', String(nt)], { cwd, env: envFor(exe), windowsHide: true }); } catch (e) { ws.end(); reject(e); return; }
    if (reqId) runs.set(reqId, p);
    let tail = '', bytes = 0, last = 0, stopped = false, timer = null;
    const push = (d) => {
      ws.write(d); bytes += d.length; tail = (tail + d.toString()).slice(-4000);
      const now = Date.now(); if (now - last > 400) { last = now; onProgress?.({ reqId, bytes, tail: tail.slice(-1500), ms: now - t0 }); }
    };
    p.stdout.on('data', push); p.stderr.on('data', push);
    p.on('error', (e) => { clearTimeout(timer); runs.delete(reqId); ws.end(); reject(e); });
    p.on('close', (code, signal) => {
      clearTimeout(timer); runs.delete(reqId);
      ws.end(() => resolve({ code, signal, stopped, bytes, ms: Date.now() - t0, threads: nt, tail: tail.slice(-3000), out }));
    });
    timer = setTimeout(() => { stopped = 'timeout'; killTree(p); }, timeoutMin * 60000);
    p._stop = () => { stopped = true; killTree(p); };
    p.stdin.on('error', () => { /* 程序提前退出时忽略写入错误 */ });
    p.stdin.end(String(input || '').replace(/\r?\n/g, os.EOL));
  });
}
export function stopRun(reqId) { const p = runs.get(reqId); if (p) { p._stop?.(); return true; } return false; }
function killTree(p) {
  if (process.platform === 'win32') { try { spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch { /* */ } }
  else { try { p.kill('SIGTERM'); setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* */ } }, 3000); } catch { /* */ } }
}

// 交互窗口：在新的命令行窗口中打开 Multiwfn 并载入文件（Windows 用 start；Linux 尝试常见终端）
export function openMultiwfn({ exe, file }) {
  checkExe(exe);
  if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) throw new Error('文件不存在：' + file);
  const dir = path.dirname(file), name = path.basename(file);
  if (process.platform === 'win32') {
    const q = (s) => `"${String(s).replace(/"/g, '')}"`;
    const p = spawn('cmd.exe', ['/d', '/c', `start ${q('Multiwfn')} /D ${q(dir)} ${q(exe)} ${q(name)}`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', env: envFor(exe) });
    p.unref(); return { ok: true };
  }
  const inPath = (b) => String(process.env.PATH || '').split(path.delimiter).some(d => { try { return fs.statSync(path.join(d, b)).isFile(); } catch { return false; } });
  for (const [term, args] of [['x-terminal-emulator', ['-e', exe, name]], ['gnome-terminal', ['--', exe, name]], ['konsole', ['-e', exe, name]], ['xterm', ['-e', exe, name]]]) {
    if (!inPath(term)) continue;
    const p = spawn(term, args, { cwd: dir, detached: true, stdio: 'ignore', env: envFor(exe) }); p.on('error', () => { /* */ }); p.unref(); return { ok: true, terminal: term };
  }
  throw new Error('没有找到可用的终端程序');
}

// 本机 formchk（可选：本机装了 Gaussian 时）：formchk xxx.chk xxx.fchk。只运行文件名含 formchk 的程序
export function runFormchk({ exe, chk, fchk = null }) {
  if (!exe) throw new Error('还没有设置本机 formchk（设置 → 本机程序）');
  if (!path.isAbsolute(exe) || !/formchk/i.test(path.basename(exe))) throw new Error('formchk 路径必须是完整路径，且文件名包含 formchk');
  if (!fs.existsSync(exe)) throw new Error('找不到程序：' + exe);
  if (!chk || !path.isAbsolute(chk) || !fs.existsSync(chk)) throw new Error('找不到 .chk 文件：' + chk);
  const out = fchk || chk.replace(/\.chk$/i, '.fchk');
  return new Promise((resolve, reject) => {
    let log = '';
    const p = spawn(exe, [path.basename(chk), path.basename(out)], { cwd: path.dirname(chk), windowsHide: true, env: { ...process.env, GAUSS_EXEDIR: process.env.GAUSS_EXEDIR || path.dirname(exe) } });
    p.stdout.on('data', d => { log += d; }); p.stderr.on('data', d => { log += d; });
    p.on('error', reject);
    p.on('close', (code) => { if (fs.existsSync(out)) resolve({ ok: true, path: out, code, log: log.slice(-2000) }); else reject(new Error('formchk 没有生成 .fchk：' + (log.trim().split('\n').slice(-2).join(' ') || '退出码 ' + code))); });
  });
}

// ---------- 本机 xTB：结构预优化（只运行文件名含 xtb 的程序，在临时目录里运行，结束后清理） ----------
function checkXtbExe(exe) {
  if (!exe) throw new Error('还没有设置本机 xtb 程序（设置 → 本机程序）');
  if (!path.isAbsolute(exe) || !/xtb/i.test(path.basename(exe))) throw new Error('xtb 路径必须是完整路径，且文件名包含 xtb');
  if (!fs.existsSync(exe) || !fs.statSync(exe).isFile()) throw new Error('找不到程序：' + exe);
  return exe;
}
// 官方发行包的参数文件在 ../share/xtb；设置 XTBPATH 后在任意目录都能运行
const xtbEnv = (exe, threads) => {
  const share = path.join(path.dirname(path.dirname(exe)), 'share', 'xtb');
  const n = String(threads || Math.max(1, Math.min(8, os.cpus().length)));
  return { ...process.env, ...(fs.existsSync(share) ? { XTBPATH: share } : {}), OMP_NUM_THREADS: n + ',1', MKL_NUM_THREADS: n, OMP_STACKSIZE: process.env.OMP_STACKSIZE || '1G' };
};
export function checkXtb(exe) {
  try { checkXtbExe(exe); } catch (e) { return Promise.resolve({ ok: false, error: e.message }); }
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(exe, ['--version'], { env: xtbEnv(exe), windowsHide: true });
    const t = setTimeout(() => { try { p.kill(); } catch { /* */ } resolve({ ok: false, error: '程序没有响应（15 秒）' }); }, 15000);
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message }); });
    p.on('close', () => { clearTimeout(t); const m = out.match(/xtb version\s+(\S+)/i); resolve(m ? { ok: true, version: 'xtb ' + m[1] } : { ok: false, error: out.trim().split('\n').slice(-2).join(' ') || '没有输出版本信息' }); });
  });
}
export function runXtb({ exe, files = {}, args = [], threads = 0, timeoutMin = 15 }) {
  checkXtbExe(exe);
  for (const n of Object.keys(files)) if (!/^[\w.-]+$/.test(n)) throw new Error('文件名无效：' + n);
  if (args.some(a => /[;&|`$<>]/.test(String(a)))) throw new Error('参数无效');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-xtb-'));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t);
  return new Promise((resolve, reject) => {
    let out = '';
    const p = spawn(exe, args.map(String), { cwd: dir, env: xtbEnv(exe, threads), windowsHide: true });
    const t = setTimeout(() => { try { p.kill(); } catch { /* */ } }, timeoutMin * 60000);
    p.stdout.on('data', d => { out += d; if (out.length > 4e6) out = out.slice(-2e6); }); p.stderr.on('data', d => { out += d; });
    p.on('error', (e) => { clearTimeout(t); fs.rmSync(dir, { recursive: true, force: true }); reject(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      let xyz = null; try { xyz = fs.readFileSync(path.join(dir, 'xtbopt.xyz'), 'utf8'); } catch { /* 没有生成 */ }
      fs.rmSync(dir, { recursive: true, force: true });
      resolve({ code, out: out.slice(-200000), xyz });
    });
  });
}
