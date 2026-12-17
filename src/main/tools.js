// xTB / CREST 安装包：由本机从官方 GitHub 发布页下载（超算通常不能访问外网），之后由界面上传到超算并解压。
// 只允许官方仓库与 GitHub 的下载域名；下载的文件缓存在 userData/tools-cache。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const TOOL_REPOS = { xtb: 'grimme-lab/xtb', crest: 'crest-lab/crest' };
const OK_HOST = /^(github\.com|api\.github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com|github-releases\.githubusercontent\.com|codeload\.github\.com)$/i;
const UA = { 'User-Agent': 'PEScape', Accept: 'application/vnd.github+json' };

// 从发布信息里挑选 Linux x86_64 的预编译包
export function pickAsset(tool, release, variant = '') {
  const assets = (release?.assets || []).filter(a => /\.tar\.(xz|gz)$|\.tgz$/i.test(a.name));
  let pats;
  if (tool === 'xtb') pats = [/linux-x86_64\.tar\.xz$/i, /linux.*x86_64.*\.tar\.(xz|gz)$/i, /linux.*\.tar\.(xz|gz)$/i];
  else pats = variant === 'gnu' ? [/crest-gnu.*\.tar\.xz$/i, /crest-intel.*\.tar\.xz$/i] : [/crest-intel.*\.tar\.xz$/i, /crest-gnu.*\.tar\.xz$/i, /crest.*linux.*\.tar\.(xz|gz)$/i, /crest.*\.tar\.xz$/i];
  for (const re of pats) { const a = assets.find(x => re.test(x.name)); if (a) return a; }
  return null;
}
export async function latest(fetch, tool, variant = '') {
  const repo = TOOL_REPOS[tool]; if (!repo) throw new Error('不支持的程序：' + tool);
  const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: UA });
  if (!r.ok) throw new Error(`无法读取 ${repo} 的发布信息（HTTP ${r.status}）。可以改用“选择已下载的安装包”`);
  const rel = await r.json();
  const a = pickAsset(tool, rel, variant);
  if (!a) throw new Error(`${repo} 的最新发布（${rel.tag_name}）里没有找到 Linux 预编译包`);
  return { tool, repo, version: String(rel.tag_name || '').replace(/^v/i, '') || 'latest', name: a.name, size: a.size, sha256: String(a.digest || '').match(/^sha256:([0-9a-f]{64})$/i)?.[1].toLowerCase() || null, url: a.browser_download_url, page: rel.html_url };
}
const fileHash = (file) => new Promise((res, rej) => { const h = createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
// info.sha256：GitHub 发布页给出的校验值；缓存和新下载的文件都要一致，不一致就删除
export async function download(fetch, cacheDir, info, onProgress) {
  const u = new URL(info.url);
  if (u.protocol !== 'https:' || !OK_HOST.test(u.hostname)) throw new Error('只允许从 GitHub 官方发布页下载');
  if (!/^[\w.+-]+$/.test(info.name)) throw new Error('文件名不合法');
  fs.mkdirSync(cacheDir, { recursive: true });
  const dest = path.join(cacheDir, info.name);
  const intact = async (f) => !info.sha256 || await fileHash(f) === info.sha256;
  try { if (info.size && fs.statSync(dest).size === info.size && await intact(dest)) return { path: dest, cached: true, size: info.size, verified: !!info.sha256 }; } catch { /* 没有缓存 */ }
  const r = await fetch(info.url, { headers: { 'User-Agent': 'PEScape' } });
  if (!r.ok || !r.body) throw new Error(`下载失败（HTTP ${r.status}）`);
  const total = +(r.headers.get('content-length') || info.size || 0);
  const tmp = dest + '.part';
  const ws = fs.createWriteStream(tmp);
  let got = 0, last = 0;
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!ws.write(Buffer.from(value))) await new Promise(res => ws.once('drain', res));
      const now = Date.now(); if (now - last > 300) { last = now; onProgress?.({ file: info.name, transferred: got, total }); }
    }
  } catch (e) { ws.destroy(); try { fs.unlinkSync(tmp); } catch { /* */ } throw new Error('下载中断：' + e.message); }
  await new Promise((res, rej) => ws.end((e) => (e ? rej(e) : res())));
  if (info.size && got !== info.size) { try { fs.unlinkSync(tmp); } catch { /* */ } throw new Error(`下载不完整（${got} / ${info.size} 字节）`); }
  if (!(await intact(tmp))) { try { fs.unlinkSync(tmp); } catch { /* */ } throw new Error(`${info.name} 的 SHA-256 与 GitHub 发布页不一致，文件可能损坏或被替换，已删除。请重试，或手动下载后选择“已下载的安装包”`); }
  fs.renameSync(tmp, dest);
  onProgress?.({ file: info.name, transferred: got, total: total || got });
  return { path: dest, cached: false, size: got, verified: !!info.sha256 };
}
// 用户自己选择的本地安装包：只检查文件名与大小
export function localPackage(file) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('不是文件');
  const name = path.basename(file);
  if (!/\.(tar\.xz|tar\.gz|tgz|txz)$/i.test(name)) throw new Error('请选择 .tar.xz 或 .tar.gz 安装包');
  const tool = /crest/i.test(name) ? 'crest' : /xtb/i.test(name) ? 'xtb' : null;
  // 版本号取程序名后面的数字（crest-intel-2023.1.0-… 里的 2023.1.0 是编译器版本，不算）
  const version = (tool && name.match(new RegExp(tool + '[-_]v?(\\d+\\.\\d+(?:\\.\\d+)?)', 'i')) || [])[1] || 'local';
  return { path: file, name, size: st.size, tool, version };
}
