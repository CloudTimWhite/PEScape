// 提交前在超算上按作业脚本加载环境（module load / source …），确认要运行的程序（vasp_std、g16 …）存在。
// 找不到时弹窗列出加载后实际可用的同类程序（例如 module vasp-5.3.5 提供的是 vasp / vasp-gamma），选一个改写作业脚本后继续提交。
import { h, icon } from './dom.js';
import { state, api, emit } from './state.js';
import { modal } from './ui.js';
import { programOf, envLinesOf, envCheckScript, parseEnvCheck, exeCandidates, replaceExe } from '../../core/runcheck.js';

const okCache = new Set();   // 本次运行中已确认存在的 服务器 + 环境 + 程序

async function saveExe(serverId, key, name) {
  const servers = (state.settings.servers || []).map(x => (x.id === serverId ? { ...x, profile: { ...(x.profile || {}), exe: { ...(x.profile?.exe || {}), [key]: name } } } : x));
  await api.settings.replace('servers', servers);
  state.settings.servers = servers;
}

// 返回 { script }（可能已改写程序名）；用户取消返回 null；auto 时找不到直接抛出带说明的错误
export async function checkProgram({ serverId, software, script, profile, cwd = null, auto = false }) {
  const prog = programOf(script, software, profile.exe || {});
  if (!prog) return { script };
  const envLines = envLinesOf(script, software);
  const exes = [prog.exe, prog.launcher].filter(Boolean);
  const key = `${serverId}\n${envLines.join('\n')}\n${exes.join(' ')}`;
  if (okCache.has(key)) return { script };
  let env;
  try {
    const r = await api.ssh.exec(serverId, envCheckScript(envLines, exes, { software }), { timeout: 90000, cwd });
    env = parseEnvCheck(r.stdout + '\n' + (r.stderr || ''));
  } catch { return { script }; }   // 检查本身失败（网络等）不阻止提交
  const missExe = env.missing.includes(prog.exe.replace(/[^\w./+-]/g, ''));
  const missMpi = prog.launcher && env.missing.includes(prog.launcher);
  if (!missExe && !missMpi) { okCache.add(key); return { script }; }
  const what = missExe ? `程序 ${prog.exe}` : `MPI 启动命令 ${prog.launcher}`;
  const envDesc = envLines.length ? envLines.join('；') : '（脚本里没有 module load / source，用登录后的默认环境）';
  if (auto) throw new Error(`超算上找不到${what}：按作业脚本加载环境（${envDesc}）后没有这个命令。请到“设置 → 超算服务器”检查“软件环境”里的加载命令和“可执行文件”`);
  const pick = await exeDialog({ serverId, software, prog, env, envLines, envDesc, missExe, missMpi });
  if (!pick) return null;
  let s = replaceExe(script, software, pick.name);
  if (pick.save) await saveExe(serverId, prog.key, pick.name);
  return { script: s, picked: pick.name, saved: pick.save, key: prog.key, from: prog.exe };
}

function exeDialog({ serverId, software, prog, env, envLines, envDesc, missExe, missMpi }) {
  return new Promise((resolve) => {
    let done = false, chosen = null;
    const fin = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    const c = missExe ? exeCandidates(prog.key, env) : { list: [], alts: [], recommended: null };
    const save = h('input', { type: 'checkbox', checked: true });
    const ok = h('button', { class: 'btn primary', disabled: true, onclick: () => chosen && fin({ name: chosen, save: save.checked }) }, '使用这个程序并继续提交');
    const rows = [];
    const select = (r) => { rows.forEach(x => x.el.classList.toggle('sel', x === r)); chosen = r?.name || null; ok.disabled = !chosen; if (r) r.el.querySelector('input').checked = true; };
    const row = (it, note = '') => {
      const r = { name: it.name, el: null };
      r.el = h('label', { class: 'pf-row' + (it.fits ? '' : ' bad'), 'data-exe': it.name, style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 'var(--r)', cursor: 'pointer' } },
        h('input', { type: 'radio', name: 'exe', style: { marginTop: '3px' }, onchange: () => select(r) }),
        h('div', { style: { minWidth: 0 } },
          h('div', {}, h('span', { class: 'mono', style: { wordBreak: 'break-all' } }, it.name), h('span', { class: 'muted' }, `　${it.role}`), it.name === c.recommended ? h('b', { style: { color: 'var(--green)' } }, '　推荐') : ''),
          note ? h('div', { class: 'small', style: { color: 'var(--amber)', lineHeight: 1.5 } }, note) : null));
      rows.push(r); return r;
    };
    const manual = h('input', { type: 'text', class: 'mono ef-manual', placeholder: '或手动填写程序名 / 绝对路径', style: { flex: 1 } });
    const useManual = () => { const v = manual.value.trim(); if (!v) return; const r = row({ name: v, role: '手动填写', fits: true }); list.append(r.el); select(r); };
    manual.addEventListener('keydown', (e) => { if (e.key === 'Enter') useManual(); });
    const list = h('div', { class: 'ef-list', style: { display: 'flex', flexDirection: 'column', gap: '6px', margin: '8px 0' } });
    for (const it of c.list) list.append(row(it).el);
    if (c.alts.length) {
      list.append(h('div', { class: 'small muted', style: { marginTop: '6px' } }, '不在当前加载的环境里、但在其他位置找到的：'));
      for (const it of c.alts) list.append(row(it, '用它需要同时加载它编译时用的 Intel / MKL / MPI 环境（和上面的 module 不一定一致），否则可能报“找不到运行库”。不确定就选上面的。').el);
    }
    if (c.recommended) select(rows.find(r => r.name === c.recommended));
    const body = h('div', { class: 'exe-fix' },
      h('div', { style: { lineHeight: 1.7 } }, '按作业脚本加载环境后，超算上找不到 ', h('b', { class: 'mono' }, missExe ? prog.exe : prog.launcher), '，作业一启动就会失败。'),
      h('div', { class: 'small muted', style: { lineHeight: 1.6, margin: '4px 0 6px' } }, '加载环境：', h('span', { class: 'mono' }, envDesc),
        env.envOut.length ? h('div', { class: 'mono', style: { color: 'var(--amber)', whiteSpace: 'pre-wrap' } }, env.envOut.slice(0, 4).join('\n')) : null),
      missMpi && !missExe ? h('div', { style: { color: 'var(--red)', lineHeight: 1.7 } },
        `找不到 ${prog.launcher}：加载命令里缺少 MPI 环境（例如 module load intel/mpi 或 openmpi）。请到“设置 → 超算服务器 → 软件环境 → VASP 加载”里补上，或问管理员。`) : null,
      missExe ? (c.list.length || c.alts.length
        ? h('div', {}, h('div', { class: 'ef-status' }, c.recommended ? `加载后可用的程序（已选中最可能的一个；不同超算的 VASP 程序名不一样）：` : '没有找到同一类的程序，可以从下面选或手动填写：'), list)
        : h('div', { class: 'ef-status', style: { color: 'var(--red)', lineHeight: 1.7 } }, '加载这个环境后没有找到任何 VASP 程序。可能是 module 名称不对，或需要先加载编译器 / MPI 模块。')) : null,
      missExe && missMpi ? h('div', { class: 'small', style: { color: 'var(--amber)', marginTop: '4px' } }, `另外也找不到 ${prog.launcher}，可能还需要在“软件环境 → VASP 加载”里补上 MPI 环境。`) : null,
      env.mods.length ? h('div', { class: 'small muted', style: { marginTop: '6px', lineHeight: 1.6 } }, '超算上可用的 VASP 模块：', h('span', { class: 'mono' }, env.mods.slice(0, 8).join('、')), '（要换模块，到“设置 → 超算服务器 → 软件环境 → VASP 加载”修改）') : null,
      missExe ? h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } }, manual, h('button', { class: 'btn', onclick: useManual }, '使用')) : null,
      missExe ? h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '10px' } }, save, `保存到集群配置（以后生成的脚本里 ${prog.key} 都用这个程序名）`) : null,
      h('div', { class: 'small muted', style: { marginTop: '8px', lineHeight: 1.6 } }, '确认后会改写作业脚本里的程序名，再上传并提交。'));
    const m = modal({ title: missExe ? `找不到 ${software === 'gaussian' ? 'Gaussian' : 'VASP'} 程序 ${prog.exe}` : `找不到 ${prog.launcher}`, body, width: 660, className: 'exe-modal', onClose: () => fin(null),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'),
        h('button', { class: 'btn', onclick: () => { fin(null); emit('open-settings', 'servers'); } }, icon('settings'), '打开集群配置'), h('span', { class: 'grow' }), missExe ? ok : null].filter(Boolean) });
  });
}
