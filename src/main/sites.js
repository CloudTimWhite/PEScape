// 从 WinSCP / PuTTY / OpenSSH 配置导入站点（只导入主机、端口、用户名、私钥路径、跳板机、远程目录）
// 不读取、不解密任何已保存的密码：首次连接时由用户输入一次，可选择用系统钥匙串加密保存。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const dec = (s) => { try { return decodeURIComponent(String(s).replace(/\+/g, '%20')); } catch { return String(s); } };
const num = (v) => { if (v == null) return null; const t = String(v).trim(); return /^0x/i.test(t) ? parseInt(t, 16) : parseInt(t, 10); };

// WinSCP 会话的键值 → 站点
function fromWinSCP(name, kv, source) {
  if (/^Default Settings$/i.test(name)) return null;
  if (kv.FSProtocol != null && ![0, 1, 2].includes(num(kv.FSProtocol))) return null;   // 0 SCP / 1 SFTP(SCP 回退) / 2 SFTP；跳过 FTP/WebDAV/S3
  let host = kv.HostName || ''; let user = dec(kv.UserName || '');
  if (!host) return null;
  if (/@/.test(host) && !user) [user, host] = host.split('@');
  const site = { name: dec(name).split('/').pop(), folder: dec(name).includes('/') ? dec(name).split('/').slice(0, -1).join('/') : '', host: dec(host), port: num(kv.PortNumber) || 22, username: user,
    keyPath: kv.PublicKeyFile ? dec(kv.PublicKeyFile) : '', remoteDir: kv.RemoteDirectory ? dec(kv.RemoteDirectory) : '', source, jump: null };
  if (num(kv.Tunnel) === 1 && kv.TunnelHostName) site.jump = { host: dec(kv.TunnelHostName), port: num(kv.TunnelPortNumber) || 22, username: dec(kv.TunnelUserName || user), keyPath: kv.TunnelPublicKeyFile ? dec(kv.TunnelPublicKeyFile) : '' };
  site.hadPassword = !!(kv.Password || kv.TunnelPassword);
  return site;
}
// `reg query ... /s` 的输出
export function parseRegQuery(text, prefixRe) {
  const out = new Map(); let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (/^HKEY_/i.test(line)) { const m = line.match(prefixRe); cur = m ? m[1] : null; if (cur != null && !out.has(cur)) out.set(cur, {}); continue; }
    const m = line.match(/^\s{2,}(\S.*?)\s{2,}(REG_\w+)\s{2,}(.*)$/) || line.match(/^\s{2,}(\S.*?)\s{2,}(REG_\w+)\s*$/);
    if (cur != null && m) out.get(cur)[m[1]] = m[3] ?? '';
  }
  return out;
}
export function parseWinSCPRegistry(text) {
  const m = parseRegQuery(text, /\\Sessions\\([^\\]+)$/i);
  return [...m].map(([n, kv]) => fromWinSCP(n, kv, 'WinSCP')).filter(Boolean);
}
export function parseWinSCPIni(text) {
  const sites = []; let name = null, kv = null;
  const flush = () => { if (name != null) { const s = fromWinSCP(name, kv, 'WinSCP.ini'); if (s) sites.push(s); } };
  for (const raw of String(text).split(/\r?\n/)) {
    const sec = raw.match(/^\s*\[Sessions\\(.+)\]\s*$/i);
    if (sec) { flush(); name = sec[1]; kv = {}; continue; }
    if (/^\s*\[/.test(raw)) { flush(); name = null; continue; }
    const m = raw.match(/^\s*([^=]+?)\s*=\s*(.*)$/); if (name != null && m) kv[m[1]] = m[2];
  }
  flush();
  return sites;
}
export function parsePuTTYRegistry(text) {
  const m = parseRegQuery(text, /\\PuTTY\\Sessions\\([^\\]+)$/i);
  const out = [];
  for (const [n, kv] of m) {
    if (/^Default%20Settings$/i.test(n) || (kv.Protocol && kv.Protocol !== 'ssh')) continue;
    let host = kv.HostName || ''; let user = kv.UserName || '';
    if (!host) continue;
    if (host.includes('@')) [user, host] = [host.split('@')[0], host.split('@')[1]];
    out.push({ name: dec(n), host, port: num(kv.PortNumber) || 22, username: user, keyPath: kv.PublicKeyFile || '', source: 'PuTTY', jump: null, remoteDir: '' });
  }
  return out;
}
export function parseSSHConfig(text, home = os.homedir()) {
  const out = []; let cur = null;
  const tilde = (p) => String(p || '').replace(/^~(?=$|[\\/])/, home).replace(/^"|"$/g, '');
  const push = () => { if (cur && cur.host) out.push(cur); };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim(); if (!line) continue;
    const m = line.match(/^(\S+)\s*=?\s*(.*)$/); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'host') {
      push();
      const alias = v.split(/\s+/).find(x => !/[*?!]/.test(x));
      cur = alias ? { name: alias, host: alias, port: 22, username: '', keyPath: '', source: 'OpenSSH', jump: null, remoteDir: '' } : null;
      continue;
    }
    if (k === 'match') { push(); cur = null; continue; }
    if (!cur) continue;
    if (k === 'hostname') cur.host = v;
    else if (k === 'port') cur.port = +v || 22;
    else if (k === 'user') cur.username = v;
    else if (k === 'identityfile' && !cur.keyPath) cur.keyPath = tilde(v);
    else if (k === 'proxyjump' && v.toLowerCase() !== 'none') {
      const first = v.split(',')[0]; const mm = first.match(/^(?:([^@]+)@)?([^:]+)(?::(\d+))?$/);
      if (mm) cur.jump = { host: mm[2], port: +mm[3] || 22, username: mm[1] || '', keyPath: '' };
    }
  }
  push();
  // ProxyJump 写的是另一个 Host 别名时，展开成真实主机
  for (const s of out) if (s.jump) { const ref = out.find(x => x.name === s.jump.host); if (ref) s.jump = { host: ref.host, port: ref.port, username: s.jump.username || ref.username, keyPath: ref.keyPath }; }
  return out;
}

const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, stdout) => res(e ? '' : stdout)));
// kind: winscp | putty | openssh | winscp-ini（file 为 ini 路径）
export async function importSites(kind, file = null) {
  if (kind === 'winscp') {
    let sites = [], where = [];
    if (process.platform === 'win32') {
      const t = await run('reg', ['query', 'HKCU\\Software\\Martin Prikryl\\WinSCP 2\\Sessions', '/s']);
      if (t) { sites = parseWinSCPRegistry(t); where.push('注册表'); }
    }
    // 便携版或设置了“存储到 INI 文件”的 WinSCP
    const ini = [process.env.APPDATA && path.join(process.env.APPDATA, 'WinSCP.ini'), path.join(os.homedir(), 'AppData', 'Roaming', 'WinSCP.ini')].filter(Boolean).find(p => fs.existsSync(p));
    if (ini) { sites.push(...parseWinSCPIni(fs.readFileSync(ini, 'utf8'))); where.push(ini); }
    return { sites: dedupe(sites), where: where.join('、'), found: !!where.length };
  }
  if (kind === 'winscp-ini') {
    if (!file) throw new Error('请选择 WinSCP.ini');
    return { sites: dedupe(parseWinSCPIni(fs.readFileSync(file, 'utf8'))), where: file, found: true };
  }
  if (kind === 'putty') {
    if (process.platform !== 'win32') return { sites: [], where: '', found: false };
    const t = await run('reg', ['query', 'HKCU\\Software\\SimonTatham\\PuTTY\\Sessions', '/s']);
    return { sites: dedupe(parsePuTTYRegistry(t)), where: '注册表', found: !!t };
  }
  if (kind === 'openssh') {
    const p = file || path.join(os.homedir(), '.ssh', 'config');
    if (!fs.existsSync(p)) return { sites: [], where: p, found: false };
    return { sites: dedupe(parseSSHConfig(fs.readFileSync(p, 'utf8'))), where: p, found: true };
  }
  throw new Error('未知的导入来源：' + kind);
}
function dedupe(list) {
  const seen = new Set();
  return list.filter(s => { const k = `${s.username}@${s.host}:${s.port}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
