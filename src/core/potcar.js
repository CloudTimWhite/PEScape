// POTCAR 库查找与修复（纯函数，便于单元测试）
import { shellPath, TOKEN } from './shell.js';
// 只在超算上列目录、判断 <库>/<元素>/POTCAR 是否存在；从不读取、显示或传回 POTCAR 内容（受 VASP 许可保护）

// 兜底搜索的起点（限深度、限时，避免在大型共享盘上卡住）
export const POTCAR_SEARCH_ROOTS = ['$HOME', '/share', '/public', '/opt', '/data', '/software', '/apps', '/usr/local', '/home/software'];

// 在超算上执行的只读脚本：先查 ①vaspkit 配置 ②环境变量 ③常见位置；都没有时才 ④在共享目录里搜索含 H/POTCAR 的目录。
// 输出：每行 "<来源> <路径>"，来源为 vaspkit / env / glob / find；只输出确实含有元素 POTCAR 的目录。
export function potcarFindScript({ timeout = 25 } = {}) {
  return [
    '_qf_pot() { while read -r src p; do [ -n "$p" ] && { [ -f "$p/H/POTCAR" ] || [ -f "$p/C/POTCAR" ] || [ -f "$p/O/POTCAR" ]; } && echo "$src $p"; done; }',
    'R=$({',
    `  [ -f "$HOME/.vaspkit" ] && sed -n 's/^[[:space:]]*PBE_PATH[[:space:]]*=[[:space:]]*//p' "$HOME/.vaspkit" | awk '{print $1}' | sed "s#^~#$HOME#" | sed 's/^/vaspkit /';`,
    '  [ -n "$VASP_PP_PATH" ] && for s in potpaw_PBE potpaw_PBE.64 potpaw_PBE.54 potpaw_PBE.52 .; do echo "env $VASP_PP_PATH/$s"; done;',
    '  [ -n "$PMG_VASP_PSP_DIR" ] && for d in "$PMG_VASP_PSP_DIR"/POT_GGA_PAW_PBE*; do echo "env $d"; done;',
    '  for d in $HOME/potpaw* $HOME/*/potpaw* $HOME/*/*/potpaw* /opt/*/potpaw* /public/*/potpaw* /share/*/potpaw* /share/*/*/potpaw* /data/*/potpaw* /software/*/potpaw* /apps/*/potpaw*; do echo "glob $d"; done;',
    "} 2>/dev/null | _qf_pot | awk '!seen[$2]++' | head -20)",
    `[ -z "$R" ] && R=$(timeout ${timeout} find ${POTCAR_SEARCH_ROOTS.join(' ')} -maxdepth 6 -type f -path "*/H/POTCAR" 2>/dev/null | head -40 | sed 's#/H/POTCAR$##; s/^/find /' | _qf_pot | awk '!seen[$2]++' | head -20)`,
    '[ -n "$R" ] && printf "%s\\n" "$R"; true',
  ].join('\n');
}

export const POTCAR_SOURCE_LABEL = {
  vaspkit: 'vaspkit 配置（~/.vaspkit 的 PBE_PATH）',
  env: '环境变量（VASP_PP_PATH / PMG_VASP_PSP_DIR）',
  glob: '常见位置',
  find: '在共享目录中搜索到',
};
const SRC_RANK = { vaspkit: 0, env: 1, glob: 2, find: 3 };

// 解析 potcarFindScript 的输出，按可信度排序：vaspkit > 环境变量 > 常见位置 > 搜索；
// 同一来源里优先 PBE 库（名字带 LDA / PW91 / GW 的排到最后），PBE.64 > PBE.54 > 其他
export function rankPotcarLibs(text) {
  const seen = new Set(), list = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(vaspkit|env|glob|find)\s+(\S.*)$/);
    if (!m) continue;
    const path = m[2].trim().replace(/\/+$/, '').replace(/\/\.$/, '');
    if (!path || seen.has(path)) continue;
    seen.add(path);
    list.push({ path, source: m[1], i: list.length });
  }
  const score = (c) => {
    let s = SRC_RANK[c.source] * 10;
    if (c.source === 'vaspkit') return s;                      // 用户自己在 vaspkit 里写的 PBE_PATH，直接信任
    const tail = c.path.split('/').slice(-2).join('/');
    if (/LDA|PW91|(^|[_./-])GW([_./-]|$)|_GW\b/i.test(tail)) s += 100;
    if (/PBE/i.test(tail)) s -= 5;
    if (/64/.test(tail)) s -= 2; else if (/54/.test(tail)) s -= 1;
    return s;
  };
  return list.sort((a, b) => score(a) - score(b) || a.i - b.i)
    .map(({ path, source }) => ({ path, source, label: POTCAR_SOURCE_LABEL[source] }));
}

// 从 cat 的报错里取出缺少的 POTCAR：[{ file, name }]
export function missingPotcarFiles(stderr) {
  return [...String(stderr || '').matchAll(/(\S+\/([^/\s]+)\/POTCAR):?\s*No such file/g)].map(m => ({ file: m[1], name: m[2] }));
}

// 检查某个库里是否有所需的各个 POTCAR（在超算上执行，只判断文件是否存在）
export function potcarCheckScript(root, names) {
  const r = shellPath(root, 'POTCAR 库路径');
  return names.filter(n => TOKEN.test(n)).map(n => `[ -f ${r}/${n}/POTCAR ] || echo "MISSING ${n}"`).join('; ') + '; true';
}
export const parseMissing = (text) => [...String(text || '').matchAll(/^MISSING\s+(\S+)/gm)].map(m => m[1]);

// 作业脚本里的 POTCAR 拼接行改成新命令（库路径或元素对照改了之后用）
export function retargetPotcar(script, command) {
  const line = `[ -s POTCAR ] || ${command}`;
  const re = /^\[ -s POTCAR \] \|\| .*$/m;
  return re.test(script) ? script.replace(re, () => line) : script;
}
