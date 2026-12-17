// SSH / SFTP 连接管理：密码、密钥、键盘交互（动态口令）、跳板机、主机指纹确认、交互式终端
import { Client } from 'ssh2';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { shQuote, safeLocalName } from '../core/shell.js';

const BLOCKED = /(^|\/)POTCAR(\.[^/]*)?$/i; // 受许可保护，不读取内容

// 键盘交互里哪些提示可以自动填登录密码：只有普通的密码提示。动态口令 / 验证码 / Duo 等一律问用户
const OTP = /one[-\s]?time|\botp\b|passcode|token|verif|authenticator|duo|second|2fa|mfa|动态|验证码|口令码|短信/i;
export const isPasswordPrompt = (p) => /password|密码/i.test(p) && !OTP.test(p);

export class SSHManager extends EventEmitter {
  constructor({ getServer, getSecret, askPrompt, askHostKey, knownHosts, saveKnownHost }) {
    super();
    this.getServer = getServer; this.getSecret = getSecret;
    this.askPrompt = askPrompt; this.askHostKey = askHostKey;
    this.knownHosts = knownHosts; this.saveKnownHost = saveKnownHost;
    this.conns = new Map();
    this.shells = new Map();
    this.shellSeq = 0;
  }

  status(id) { const c = this.conns.get(id); return c ? { connected: c.ready, home: c.home } : { connected: false }; }

  async #connectClient(cfg, label, sock = null, oncePassword = null) {
    const client = new Client();
    const key = `${cfg.host}:${cfg.port || 22}`;
    const password = cfg.auth === 'password' ? (oncePassword || this.getSecret(`ssh:${cfg.id || label}:password`)) : null;
    const passphrase = cfg.auth === 'key' ? this.getSecret(`ssh:${cfg.id || label}:passphrase`) : null;
    const opts = {
      host: cfg.host, port: +cfg.port || 22, username: cfg.username, readyTimeout: 30000, keepaliveInterval: 20000,
      tryKeyboard: true, hostHash: 'sha256',
      hostVerifier: (hex, cb) => {
        // 与 OpenSSH 一致的指纹格式：SHA256:<base64>，便于与管理员提供的指纹核对
        const hash = 'SHA256:' + Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '');
        const known = this.knownHosts()[key];
        if (known === hash) return cb(true);
        Promise.resolve(this.askHostKey({ host: key, fingerprint: hash, changed: !!known }))
          .then(ok => { if (ok) this.saveKnownHost(key, hash); cb(!!ok); }).catch(() => cb(false));
      },
    };
    if (sock) opts.sock = sock;
    if (cfg.auth === 'key') {
      const kp = (cfg.keyPath || '').replace(/^~(?=$|[\\/])/, os.homedir());
      try { opts.privateKey = fs.readFileSync(kp); } catch (e) { throw new Error(`读取私钥失败：${kp}（${e.message}）`); }
      if (passphrase) opts.passphrase = passphrase;
    } else if (cfg.auth === 'agent') {
      opts.agent = process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : process.env.SSH_AUTH_SOCK;
      if (!opts.agent) throw new Error('没有找到 ssh-agent（SSH_AUTH_SOCK 未设置）');
    } else if (cfg.auth === 'pageant') {
      opts.agent = 'pageant';
    } else if (password) opts.password = password;
    let autoFilled = false;
    client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
      // 普通密码提示用已保存的密码自动填写，但一次连接只填一次：服务器再问说明密码不对或要的是别的，交给用户，避免反复失败被锁
      const auto = prompts.map(p => (!autoFilled && password && isPasswordPrompt(`${instructions || ''} ${p.prompt}`) ? password : null));
      if (auto.some(a => a != null)) autoFilled = true;
      if (auto.length && auto.every(a => a != null)) return finish(auto);
      Promise.resolve(this.askPrompt({ server: label, name, instructions, prompts: prompts.map((p, i) => ({ prompt: p.prompt, echo: p.echo, prefilled: auto[i] != null })) }))
        .then(ans => finish(prompts.map((p, i) => auto[i] ?? (ans?.[i] ?? '')))).catch(() => finish([]));
    });
    await new Promise((resolve, reject) => {
      client.once('ready', resolve);
      client.once('error', (e) => reject(friendlyError(e, cfg)));
      client.connect(opts);
    });
    return client;
  }

  // 并发调用只建立一条连接；once = { password, jumpPassword } 为本次输入、不保存的密码
  connect(id, once = {}) {
    if (this.conns.get(id)?.ready) return Promise.resolve(this.conns.get(id));
    this.connecting = this.connecting || new Map();
    if (this.connecting.has(id)) return this.connecting.get(id);
    const p = this.#connect(id, once).finally(() => this.connecting.delete(id));
    this.connecting.set(id, p);
    return p;
  }
  needsPassword(id) {
    const cfg = this.getServer(id);
    if (!cfg) return {};
    return { main: cfg.auth === 'password' && !this.getSecret(`ssh:${id}:password`), jump: !!(cfg.jump?.host && cfg.jump.auth === 'password' && !this.getSecret(`ssh:${id}:jump:password`)) };
  }
  async #connect(id, once) {
    const cfg = this.getServer(id);
    if (!cfg) throw new Error('未找到服务器配置：' + id);
    let jump = null, sock = null;
    if (cfg.jump && cfg.jump.host) {
      jump = await this.#connectClient({ ...cfg.jump, id: `${id}:jump` }, `${cfg.name} 跳板机`, null, once.jumpPassword);
      sock = await new Promise((res, rej) => jump.forwardOut('127.0.0.1', 0, cfg.host, +cfg.port || 22, (e, s) => (e ? rej(e) : res(s))));
    }
    let client;
    try { client = await this.#connectClient(cfg, cfg.name || cfg.host, sock, once.password); } catch (e) { try { jump?.end(); } catch { /* */ } throw e; }
    const sftp = await new Promise((res, rej) => client.sftp((e, s) => (e ? rej(e) : res(s))));
    const home = await new Promise((res) => sftp.realpath('.', (e, p) => res(e ? '/' : p)));
    const c = { client, sftp, jump, ready: true, home, cfg };
    this.conns.set(id, c);
    client.on('close', () => { c.ready = false; this.conns.delete(id); this.emit('status', { id, connected: false }); });
    client.on('error', () => {});
    this.emit('status', { id, connected: true, home });
    return c;
  }
  async disconnect(id) {
    const c = this.conns.get(id);
    if (!c) return;
    for (const [sid, s] of this.shells) if (s.server === id) this.closeShell(sid);
    try { c.client.end(); } catch { /* */ }
    try { c.jump?.end(); } catch { /* */ }
    this.conns.delete(id);
    this.emit('status', { id, connected: false });
  }
  disconnectAll() { for (const id of [...this.conns.keys()]) this.disconnect(id); }

  resolve(c, p) {
    if (!p || p === '~') return c.home;
    if (p.startsWith('~/')) return path.posix.join(c.home, p.slice(2));
    if (!p.startsWith('/')) return path.posix.join(c.home, p);
    return path.posix.normalize(p);
  }

  async exec(id, cmd, { timeout = 120000, login = true, cwd = null } = {}) {
    const c = await this.connect(id);
    let full = cwd ? `cd ${shQuote(this.resolve(c, cwd))} && ${cmd}` : cmd;
    if (login) full = `bash -lc ${shQuote(full)}`;
    return new Promise((resolve, reject) => {
      c.client.exec(full, (err, stream) => {
        if (err) return reject(err);
        let stdout = '', stderr = '', done = false;
        const t = setTimeout(() => { if (!done) { done = true; try { stream.close(); } catch { /* */ } resolve({ stdout, stderr: stderr + '\n[超时]', code: -1 }); } }, timeout);
        stream.on('data', d => { stdout += d; if (stdout.length > 4e6) stdout = stdout.slice(-4e6); });
        stream.stderr.on('data', d => { stderr += d; });
        stream.on('close', (code) => { if (done) return; done = true; clearTimeout(t); resolve({ stdout, stderr, code }); });
      });
    });
  }

  async list(id, p) {
    const c = await this.connect(id);
    const dir = this.resolve(c, p || '~');
    const items = await new Promise((res, rej) => c.sftp.readdir(dir, (e, l) => (e ? rej(sftpErr(e, dir)) : res(l))));
    const entries = items.filter(i => i.filename !== '.' && i.filename !== '..').map(i => ({
      name: i.filename, type: i.attrs.isDirectory() ? 'dir' : i.attrs.isSymbolicLink() ? 'link' : 'file',
      size: i.attrs.size, mtime: i.attrs.mtime * 1000, mode: i.attrs.mode, perm: permString(i.attrs.mode),
    }));
    // 解析符号链接是否指向目录
    await Promise.all(entries.filter(e => e.type === 'link').map(e => new Promise(r => c.sftp.stat(path.posix.join(dir, e.name), (er, st) => { if (!er && st.isDirectory()) e.type = 'dir'; r(); }))));
    entries.sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1);
    return { path: dir, entries };
  }
  // 真实路径（展开 ~、.. 和符号链接）；不存在时返回 null
  async realpath(id, p) {
    const c = await this.connect(id);
    return new Promise((res) => c.sftp.realpath(this.resolve(c, p), (e, r) => res(e ? null : r)));
  }
  async stat(id, p) {
    const c = await this.connect(id);
    const fp = this.resolve(c, p);
    return new Promise((res) => c.sftp.stat(fp, (e, st) => res(e ? null : { size: st.size, mtime: st.mtime * 1000, isDir: st.isDirectory() })));
  }
  async readText(id, p, { maxBytes = 5 * 1024 * 1024, tail = false } = {}) {
    const c = await this.connect(id);
    const fp = this.resolve(c, p);
    if (BLOCKED.test(fp)) throw new Error('POTCAR 受 VASP 许可保护，本软件不读取其内容');
    const st = await this.stat(id, fp);
    if (!st) throw new Error('文件不存在：' + fp);
    if (st.isDir) throw new Error('这是目录：' + fp);
    const start = tail && st.size > maxBytes ? st.size - maxBytes : 0;
    const len = Math.min(st.size - start, maxBytes);
    const buf = await new Promise((res, rej) => {
      c.sftp.open(fp, 'r', (e, h) => {
        if (e) return rej(sftpErr(e, fp));
        const b = Buffer.alloc(len);
        let off = 0;
        const step = () => {
          if (off >= len) return c.sftp.close(h, () => res(b));
          c.sftp.read(h, b, off, Math.min(65536, len - off), start + off, (er, n) => {
            if (er) return c.sftp.close(h, () => rej(er));
            if (!n) return c.sftp.close(h, () => res(b.subarray(0, off)));
            off += n; step();
          });
        };
        step();
      });
    });
    return { path: fp, text: buf.toString('utf8'), truncated: st.size > len, size: st.size, binary: looksBinary(buf) };
  }
  async writeText(id, p, text) {
    const c = await this.connect(id);
    const fp = this.resolve(c, p);
    await this.mkdirp(id, path.posix.dirname(fp));
    await new Promise((res, rej) => c.sftp.writeFile(fp, text, (e) => (e ? rej(sftpErr(e, fp)) : res())));
    return { path: fp };
  }
  async mkdirp(id, p) {
    const c = await this.connect(id);
    const fp = this.resolve(c, p);
    const isDir = (q) => new Promise(r => c.sftp.stat(q, (e, st) => r(!e && st.isDirectory())));
    if (await isDir(fp)) return { path: fp };
    // 从最深的已存在目录往下建，减少高延迟网络上的往返次数
    const parts = fp.split('/').filter(Boolean);
    let k = parts.length - 1;
    // eslint-disable-next-line no-await-in-loop
    while (k > 0 && !(await isDir('/' + parts.slice(0, k).join('/')))) k--;
    for (let i = k + 1; i <= parts.length; i++) {
      const cur = '/' + parts.slice(0, i).join('/');
      // eslint-disable-next-line no-await-in-loop
      await new Promise((res, rej) => c.sftp.mkdir(cur, (e) => (e && e.code !== 4 ? rej(sftpErr(e, cur)) : res())));
    }
    return { path: fp };
  }
  // 一次上传若干个文件到同一个远程目录（提交作业用）：只建一次目录
  async uploadMany(id, items, remoteDir, onProgress) {
    const c = await this.connect(id);
    const dest = this.resolve(c, remoteDir);
    await this.mkdirp(id, dest);
    let i = 0;
    for (const it of items) {
      if (BLOCKED.test(it.name)) throw new Error('POTCAR 不经本软件传输');
      const target = path.posix.join(dest, it.name);
      // eslint-disable-next-line no-await-in-loop
      await fastPut(c.sftp, it.path, target, (t, tot) => onProgress?.({ file: it.name, transferred: t, total: tot, index: i, count: items.length }));
      i++;
    }
    return { path: dest, count: items.length };
  }
  async rename(id, from, to) {
    const c = await this.connect(id);
    const a = this.resolve(c, from), b = this.resolve(c, to);
    await new Promise((res, rej) => c.sftp.rename(a, b, (e) => (e ? rej(sftpErr(e, a)) : res())));
    return { path: b };
  }
  async remove(id, p) {
    const c = await this.connect(id);
    const fp = this.resolve(c, p);
    if (['/', c.home, path.posix.dirname(c.home)].includes(fp)) throw new Error('拒绝删除根目录或主目录');
    const r = await this.exec(id, `rm -rf -- ${shQuote(fp)}`, { login: false });
    if (r.code !== 0) throw new Error(r.stderr || '删除失败');
    return { path: fp };
  }
  async upload(id, local, remote, onProgress) {
    const c = await this.connect(id);
    const dest = this.resolve(c, remote);
    const st = fs.statSync(local);
    if (st.isDirectory()) {
      await this.mkdirp(id, dest);
      const files = walkLocal(local);
      let done = 0;
      for (const f of files) {
        const rel = path.relative(local, f).split(path.sep).join('/');
        const target = path.posix.join(dest, rel);
        // eslint-disable-next-line no-await-in-loop
        await this.mkdirp(id, path.posix.dirname(target));
        // eslint-disable-next-line no-await-in-loop
        await fastPut(c.sftp, f, target, (t, tot) => onProgress?.({ file: rel, transferred: t, total: tot, index: done, count: files.length }));
        done++;
      }
      return { path: dest, count: files.length };
    }
    await this.mkdirp(id, path.posix.dirname(dest));
    await fastPut(c.sftp, local, dest, (t, tot) => onProgress?.({ file: path.basename(local), transferred: t, total: tot, index: 0, count: 1 }));
    return { path: dest, count: 1 };
  }
  async download(id, remote, local, onProgress, { skip = /^(WAVECAR|CHGCAR|CHG|WAVEDER|vaspwave\.h5|.*\.chk|.*\.rwf)$/i, maxFileMB = 2048 } = {}) {
    const c = await this.connect(id);
    const src = this.resolve(c, remote);
    const st = await this.stat(id, src);
    if (!st) throw new Error('远程文件不存在：' + src);
    if (st.isDir) {
      const files = [], seen = new Set();
      const real = (d) => new Promise(r => c.sftp.realpath(d, (e, p) => r(e ? d : p)));
      const walk = async (d, rel, depth = 0) => {
        // 目录里的符号链接可能指回上级：每个真实目录只进一次，并限制深度
        const key = await real(d); if (seen.has(key) || depth > 30) return; seen.add(key);
        const { entries } = await this.list(id, d);
        for (const e of entries) {
          const name = safeLocalName(e.name), r = rel ? rel + '/' + name : name;
          if (e.type === 'dir') await walk(path.posix.join(d, e.name), r, depth + 1);
          else if (!BLOCKED.test(e.name) && !(skip && skip.test(e.name)) && e.size <= maxFileMB * 1048576) files.push({ remote: path.posix.join(d, e.name), rel: r, size: e.size });
        }
      };
      await walk(src, '');
      let i = 0;
      for (const f of files) {
        const target = path.join(local, ...f.rel.split('/'));
        if (!path.resolve(target).startsWith(path.resolve(local) + path.sep)) throw new Error('文件名不合法，已停止下载：' + f.rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // eslint-disable-next-line no-await-in-loop
        await fastGet(c.sftp, f.remote, target, (t, tot) => onProgress?.({ file: f.rel, transferred: t, total: tot, index: i, count: files.length }));
        i++;
      }
      return { path: local, count: files.length, skipped: true };
    }
    fs.mkdirSync(path.dirname(local), { recursive: true });
    await fastGet(c.sftp, src, local, (t, tot) => onProgress?.({ file: path.posix.basename(src), transferred: t, total: tot, index: 0, count: 1 }));
    return { path: local, count: 1 };
  }

  // ---- 交互式终端 ----
  async openShell(id, cols = 120, rows = 30) {
    const c = await this.connect(id);
    const sid = ++this.shellSeq;
    await new Promise((res, rej) => c.client.shell({ term: 'xterm-256color', cols, rows }, (e, stream) => {
      if (e) return rej(e);
      this.shells.set(sid, { stream, server: id });
      stream.on('data', d => this.emit('shell-data', { id: sid, data: d.toString('utf8') }));
      stream.stderr?.on('data', d => this.emit('shell-data', { id: sid, data: d.toString('utf8') }));
      stream.on('close', () => { this.shells.delete(sid); this.emit('shell-exit', { id: sid }); });
      res();
    }));
    return sid;
  }
  writeShell(sid, data) { this.shells.get(sid)?.stream.write(data); }
  resizeShell(sid, cols, rows) { try { this.shells.get(sid)?.stream.setWindow(rows, cols, 0, 0); } catch { /* */ } }
  closeShell(sid) { try { this.shells.get(sid)?.stream.end('exit\n'); } catch { /* */ } this.shells.delete(sid); }
}

function fastPut(sftp, local, remote, step) {
  return new Promise((res, rej) => sftp.fastPut(local, remote, { step: (t, _c, tot) => step?.(t, tot) }, (e) => (e ? rej(sftpErr(e, remote)) : res())));
}
function fastGet(sftp, remote, local, step) {
  return new Promise((res, rej) => sftp.fastGet(remote, local, { step: (t, _c, tot) => step?.(t, tot) }, (e) => (e ? rej(sftpErr(e, remote)) : res())));
}
function walkLocal(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.qforge' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkLocal(p)); else if (e.isFile()) out.push(p);
  }
  return out;
}
function permString(mode) {
  const t = ['---', '--x', '-w-', '-wx', 'r--', 'r-x', 'rw-', 'rwx'];
  return t[(mode >> 6) & 7] + t[(mode >> 3) & 7] + t[mode & 7];
}
export function looksBinary(buf) {
  const n = Math.min(buf.length, 4096);
  let bad = 0;
  for (let i = 0; i < n; i++) { const b = buf[i]; if (b === 0) return true; if (b < 7 || (b > 13 && b < 32)) bad++; }
  return n > 0 && bad / n > 0.1;
}
function sftpErr(e, p) {
  const map = { 2: '文件或目录不存在', 3: '没有权限', 4: '操作失败' };
  return new Error(`${map[e.code] || e.message}：${p}`);
}
function friendlyError(e, cfg) {
  const m = String(e.message || e);
  if (/All configured authentication methods failed/i.test(m)) return new Error(`认证失败（${cfg.username}@${cfg.host}）：请检查用户名、密码/密钥或动态口令`);
  if (/ENOTFOUND|getaddrinfo/i.test(m)) return new Error(`找不到主机 ${cfg.host}：请检查地址，或先连接学校/超算中心 VPN`);
  if (/ECONNREFUSED/i.test(m)) return new Error(`连接被拒绝（${cfg.host}:${cfg.port || 22}）：端口错误或 SSH 服务未开放`);
  if (/ETIMEDOUT|Timed out while waiting for handshake/i.test(m)) return new Error(`连接超时（${cfg.host}）：网络不通，可能需要 VPN 或跳板机`);
  if (/host key|Host denied/i.test(m)) return new Error('主机指纹未被信任，已取消连接');
  return new Error(m);
}
