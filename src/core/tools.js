// 超算上的 xTB / CREST：检测命令、结果解析、安装后的环境设置（纯函数，界面与测试共用）
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const dirname = (p) => String(p || '').replace(/\/+[^/]*$/, '') || '/';

// 自己装的 xTB / CREST 常见的位置（按优先级）：
//   1. 安装目录（默认“登录后进入的目录”）及其下一层：$D/xtb-6.8.0/…、$D/soft/crest-3.0.2/…
//   2. 主目录及其下一层：~/xtb-6.7.1、~/BMZ/xtb-6.8.0、~/soft/crest/…（不再往下找，主目录很大时也很快）
//   3. conda / pip / 手动放的 bin：~/miniconda3/bin、~/miniconda3/envs/*/bin、~/.local/bin、~/bin
// 同一组里按版本号从新到旧排；逐个试运行，取第一个能运行的（GLIBC 不兼容等跳过）。
const DIR_GLOBS = (t) => [`"$D"/${t}-*/ "$D"/${t}/ "$D"/*/${t}-*/`, `"$HOME"/${t}-*/ "$HOME"/${t}/ "$HOME"/*/${t}-*/ "$HOME"/*/${t}/`];
const CONDA = '"$HOME"/{miniconda3,anaconda3,miniforge3,mambaforge,.conda}';
const BIN_DIRS = `${CONDA}/bin ${CONDA}/envs/*/bin "$HOME"/.local/bin "$HOME"/bin`;

export function detectCommand(profile, dir) {
  const p = profile || {};
  const mod = (k) => String(p.modules?.[k] || '').trim();
  const exe = (k) => String(p.exe?.[k] || k).trim();
  const find = (t) => t === 'xtb' ? "-path '*/bin/xtb'" : '-name crest';
  return [
    `D=${shq(dir)}; case "$D" in "~") D="$HOME";; "~/"*) D="$HOME/\${D#\\~/}";; esac`,
    'echo "@@HOME $HOME"; echo "@@DIR $D"; [ -d "$D" ] && echo "@@DIROK 1"',
    // 版本检查在临时目录里进行，避免程序在家目录里写文件
    'T=$(mktemp -d 2>/dev/null) && cd "$T"',
    // ver 路径 → 设置 V（版本行）与 B（无法运行的原因）
    'ver() { V=; B=; [ -n "$1" ] && [ -x "$1" ] || return 1; out=$(timeout 25 "$1" --version </dev/null 2>&1 | head -n 40); V=$(printf "%s\\n" "$out" | grep -m1 -iE "version" | head -c 200); B=$(printf "%s\\n" "$out" | grep -m1 -E "GLIBC|not found|cannot execute|error while loading" | head -c 200); }',
    'say() { [ -n "$V" ] && echo "@@VER $1 $V"; [ -n "$B" ] && echo "@@BAD $1 $B"; true; }',
    ...['xtb', 'crest'].flatMap(t => [
      // 先执行集群配置里的加载命令（module load / export），在同一个子 shell 里查找并试运行
      `( ${mod(t) ? mod(t) + ' >/dev/null 2>&1; ' : ''}p=$(command -v ${shq(exe(t))} 2>/dev/null | head -n 1); echo "@@MOD ${t} $p"; ver "$p"; say ${t}-mod )`,
      // 在常见安装位置里找：每组按版本从新到旧，取第一个能运行的；都不能运行时报告第一个的原因
      `C=$( { ${DIR_GLOBS(t).map(g => `for d in ${g}; do [ -d "$d" ] && find "$d" -maxdepth 4 -type f ${find(t)} 2>/dev/null; done | sort -rV;`).join(' ')} for b in ${BIN_DIRS}; do [ -f "$b/${t}" ] && echo "$b/${t}"; done; } | awk '!s[$0]++' | head -n 6)`,
      `p=; fb=; fv=; fbad=; while IFS= read -r c; do ver "$c" || continue; if [ -z "$B" ]; then p=$c; break; fi; [ -z "$fb" ] && { fb=$c; fv=$V; fbad=$B; }; done <<< "$C"; [ -z "$p" ] && { p=$fb; V=$fv; B=$fbad; }`,
      `echo "@@INST ${t} $p"; [ -n "$p" ] && say ${t}-inst${t === 'xtb' ? '; [ -n "$p" ] && S="$(dirname "$(dirname "$p")")/share/xtb" && [ -d "$S" ] && echo "@@SHARE xtb $S"' : ''}`,
      `n=$(printf "%s\\n" "$C" | grep -c .); [ "$n" -gt 1 ] && echo "@@MORE ${t} $((n-1))"`,
    ]),
    'cd / ; [ -n "$T" ] && [ -d "$T" ] && rm -rf -- "$T"',
    'true',
  ].join('\n');
}
export function parseDetect(text) {
  const r = { home: '', dir: '', dirOk: false, xtb: {}, crest: {} };
  for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
    const m = line.match(/^@@(\w+) ?(.*)$/); if (!m) continue;
    const [, k, rest] = m;
    if (k === 'HOME') r.home = rest.trim();
    else if (k === 'DIR') r.dir = rest.trim();
    else if (k === 'DIROK') r.dirOk = true;
    else if (k === 'MOD' || k === 'INST') { const [t, ...p] = rest.split(' '); if (r[t]) r[t][k === 'MOD' ? 'mod' : 'inst'] = p.join(' ').trim() || null; }
    else if (k === 'SHARE' || k === 'MORE') { const [t, ...p] = rest.split(' '); if (r[t]) r[t][k.toLowerCase()] = k === 'MORE' ? +p[0] || 0 : p.join(' ').trim(); }
    else if (k === 'VER' || k === 'BAD') { const [tag, ...v] = rest.split(' '); const [t, w] = tag.split('-'); if (r[t]) { r[t][(k === 'VER' ? 'ver_' : 'bad_') + w] = v.join(' ').trim(); } }
  }
  for (const t of ['xtb', 'crest']) {
    const x = r[t];
    const okMod = x.mod && !x.bad_mod, okInst = x.inst && !x.bad_inst;
    x.ok = !!(okMod || okInst);
    x.where = okMod ? 'env' : okInst ? 'dir' : null;
    x.path = okMod ? x.mod : okInst ? x.inst : x.mod || x.inst || null;
    x.version = (okMod ? x.ver_mod : okInst ? x.ver_inst : '') || '';
    x.version = x.version.replace(/^[\s*|]+/, '').replace(/\s+/g, ' ').trim();
    x.problem = !x.ok && (x.bad_mod || x.bad_inst) ? (x.bad_mod || x.bad_inst) : '';
  }
  return r;
}
export function describe(x) {
  if (x.ok) return `${x.where === 'env' ? '已在环境中找到' : '已安装在目录中'}：${x.path}${x.version ? '（' + x.version.slice(0, 60) + '）' : ''}`;
  if (x.problem) return '找到了但无法运行：' + x.problem;
  return '没有找到';
}

// 安装后的环境设置：xtb 需要 PATH 与 XTBPATH（参数文件）；crest 运行时会调用 xtb，所以两者都写上
// 路径含空格等特殊字符时加双引号（$PATH 仍要展开，所以不用单引号）
const qv = (v) => /^[\w./+~:$-]+$/.test(v) ? v : `"${String(v).replace(/["\\`]/g, '\\$&')}"`;
export function profilePatch(done, current = {}) {
  const mods = { ...(current.modules || {}) };
  const x = done.xtb, c = done.crest;
  const xtbEnv = x ? `export PATH=${qv(x.dir + ':$PATH')}${x.share ? `; export XTBPATH=${qv(x.share)}` : ''}` : null;
  if (x) mods.xtb = xtbEnv;
  if (c) mods.crest = `${x ? xtbEnv : (mods.xtb || '').trim()}${x || mods.xtb ? '; ' : ''}export PATH=${qv(c.dir + ':$PATH')}`;
  else if (x) mods.crest = `${(mods.crest || '').replace(/export PATH=[^;]*xtb[^;]*(;\s*export XTBPATH=[^;]*)?;?\s*/g, '').trim()}${mods.crest ? '; ' : ''}${xtbEnv}`.replace(/^;\s*/, '');
  return { modules: { xtb: mods.xtb, crest: mods.crest }, exe: { xtb: 'xtb', crest: 'crest' } };
}

// 检测结果 → 集群配置里的加载命令。只处理“装在目录里、但当前加载命令找不到它”的程序：
// 现有加载命令能用的保持不变；返回 null 表示不需要修改。
// 检测、安装窗口、提交前检查、自动探测集群环境共用这一条规则，保证四处结论一致。
export function envFromDetect(det, current = {}) {
  const done = {};
  for (const t of ['xtb', 'crest']) {
    const x = det?.[t];
    if (x?.ok && x.where === 'dir' && x.path) done[t] = { dir: dirname(x.path), share: t === 'xtb' ? x.share || null : null };
  }
  if (!Object.keys(done).length) return null;
  const p = profilePatch(done, current);
  return { ...p, tools: Object.keys(done) };
}

// 已生成的作业脚本里补上环境行（加在切换到工作目录的 cd 之后；没有 cd 时加在调度指令之后）。已包含时原样返回。
export function injectEnv(script, env) {
  const s = String(script || ''), e = String(env || '').trim();
  if (!e || s.includes(e)) return s;
  const L = s.split('\n');
  let i = L.findIndex(l => /^cd\s/.test(l.trim()));
  if (i < 0) { i = 0; while (i + 1 < L.length && (/^#/.test(L[i + 1].trim()) || !L[i + 1].trim())) i++; }
  L.splice(i + 1, 0, e);
  return L.join('\n');
}
