// Windows 打包（可在 Linux 上运行，无需 Wine）：
// 1) 复制前端第三方库 2) 打出 win-unpacked 3) 用 resedit（纯 JS）写入图标与版本信息 4) 由预打包目录生成便携版 exe
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ResEdit from 'resedit';
import * as PE from 'pe-library';
import { createHash } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const run = (cmd) => { console.log('▶', cmd); execSync(cmd, { cwd: root, stdio: 'inherit' }); };

run('node scripts/copy-vendor.mjs');
fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
run('npx electron-builder --win dir --x64');
run('node scripts/check-package.mjs dist/win-unpacked');

const exePath = path.join(root, 'dist', 'win-unpacked', `${pkg.productName}.exe`);
const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = PE.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'build', 'icon.ico')));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const gid = groups[0]?.id ?? 1, glang = groups[0]?.lang ?? 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, gid, glang, ico.icons.map(i => i.data));
const [major, minor, patch] = pkg.version.split('.').map(Number);
const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const vi = vis[0] || ResEdit.Resource.VersionInfo.createEmpty();
const lang = { lang: 2052, codepage: 1200 };
for (const l of vi.getAllLanguagesForStringValues()) vi.removeAllStringValues(l);
vi.setStringValues(lang, {
  ProductName: pkg.productName, FileDescription: '化境 PEScape 计算化学 AI 工作台', CompanyName: 'PEScape contributors',
  LegalCopyright: '© 2026 CloudTimWhite · GPL-3.0-or-later. Gaussian/VASP 等为各自权利人所有。', OriginalFilename: `${pkg.productName}.exe`, InternalName: pkg.productName,
  FileVersion: pkg.version, ProductVersion: pkg.version,
});
vi.setFileVersion(major, minor, patch, 0, 2052);
vi.setProductVersion(major, minor, patch, 0, 2052);
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('✓ 已写入图标与版本信息：', exePath);

run('npx electron-builder --win portable --x64 --prepackaged dist/win-unpacked');
const out = fs.readdirSync(path.join(root, 'dist')).filter(f => f.endsWith('.exe'));
fs.writeFileSync(path.join(root, 'dist', 'SHA256SUMS.txt'), out.map(f => `${createHash('sha256').update(fs.readFileSync(path.join(root, 'dist', f))).digest('hex')}  ${f}\n`).join(''));
for (const f of out) console.log('✓', f, (fs.statSync(path.join(root, 'dist', f)).size / 1048576).toFixed(1), 'MB');
