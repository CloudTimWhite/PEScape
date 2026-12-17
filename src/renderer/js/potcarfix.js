// 提交 VASP 作业时找不到 POTCAR：在超算上查找 POTCAR 库，让用户选一个（或手动填写），保存到集群配置后继续提交
// 只判断 <库>/<元素>/POTCAR 是否存在，从不读取 POTCAR 内容
import { h, icon } from './dom.js';
import { state, api, emit } from './state.js';
import { modal } from './ui.js';
import { findPotcarLibs } from './cluster.js';
import { potcarCheckScript, parseMissing } from '../../core/potcar.js';

// 把 POTCAR 库路径写进某台服务器的集群配置
export async function savePotcarRoot(serverId, root) {
  const servers = (state.settings.servers || []).map(x => (x.id === serverId ? { ...x, profile: { ...(x.profile || {}), potcarRoot: root } } : x));
  await api.settings.replace('servers', servers);
  state.settings.servers = servers;
}

// 某个库里缺哪些所需的 POTCAR（names 为对照后的名称，如 C、H、Ti_sv）
export async function missingIn(serverId, root, names) {
  let cmd; try { cmd = potcarCheckScript(root, names); } catch { return names; }        // 路径含不允许的字符：当作不可用
  return parseMissing((await api.ssh.exec(serverId, cmd, { timeout: 30000 })).stdout);
}

// 返回选定的库路径（已保存到集群配置）；用户取消返回 null
export function resolvePotcar({ serverId, currentRoot, names, missing = [] }) {
  return new Promise((resolve) => {
    let done = false, chosen = null;
    const fin = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    const miss = missing.length ? missing.map(x => x.name) : names;
    const status = h('div', { class: 'pf-status muted', style: { margin: '10px 0 6px' } }, '正在超算上查找 POTCAR 库（只检查文件是否存在，不读取内容）…');
    const list = h('div', { class: 'pf-list', style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const manual = h('input', { type: 'text', class: 'mono pf-manual', placeholder: '或手动填写，如 /share/apps/vasp/potpaw_PBE.54', style: { flex: 1 } });
    const manualNote = h('div', { class: 'small pf-manual-note', style: { minHeight: '18px', marginTop: '4px' } });
    const ok = h('button', { class: 'btn primary', disabled: true, onclick: () => use() }, '使用此路径并继续提交');
    const rows = [];
    const select = (row) => { rows.forEach(r => r.el.classList.toggle('sel', r === row)); chosen = row; ok.disabled = !row || row.missing.length > 0; };
    const addRow = (path, label, missingNames) => {
      const good = !missingNames.length;
      const row = { path, missing: missingNames, el: null };
      row.el = h('label', { class: 'pf-row' + (good ? '' : ' bad'), style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 'var(--r)', cursor: 'pointer' } },
        h('input', { type: 'radio', name: 'pf', style: { marginTop: '3px' }, onchange: () => select(row) }),
        h('div', { style: { minWidth: 0 } },
          h('div', { class: 'mono', style: { wordBreak: 'break-all' } }, path),
          h('div', { class: 'small muted' }, label),
          h('div', { class: 'small', style: { color: good ? 'var(--green)' : 'var(--amber)' } },
            good ? `✓ 包含所需的 ${names.join('、')}` : `缺少 ${missingNames.join('、')}（可在“设置 → VASP POTCAR 选择”改成这个库里有的版本）`)));
      rows.push(row); list.append(row.el);
      return row;
    };
    const use = async () => {
      if (!chosen || chosen.missing.length) return;
      ok.disabled = true;
      await savePotcarRoot(serverId, chosen.path);
      fin(chosen.path);
    };
    const checkManual = async () => {
      const p = manual.value.trim().replace(/\/+$/, '');
      if (!p) return;
      manualNote.textContent = '检查中…'; manualNote.style.color = '';
      try {
        const mm = await missingIn(serverId, p, names);
        if (mm.length === names.length) { manualNote.textContent = `这个目录下没有找到 ${names.map(n => n + '/POTCAR').join('、')}，请确认路径`; manualNote.style.color = 'var(--red)'; return; }
        manualNote.textContent = '';
        select(addRow(p, '手动填写', mm));
        rows[rows.length - 1].el.querySelector('input').checked = true;
      } catch (e) { manualNote.textContent = '检查失败：' + e.message; manualNote.style.color = 'var(--red)'; }
    };
    manual.addEventListener('keydown', (e) => { if (e.key === 'Enter') checkManual(); });
    const body = h('div', { class: 'potcar-fix' },
      h('div', { style: { lineHeight: 1.7 } },
        '超算上找不到 ', h('b', {}, miss.join('、')), ' 的 POTCAR。', h('br'),
        '当前“POTCAR 库路径”：', h('span', { class: 'mono' }, currentRoot || '（未填写）')),
      status, list,
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '12px' } }, manual, h('button', { class: 'btn', onclick: checkManual }, '检查')),
      manualNote,
      h('div', { class: 'small muted', style: { marginTop: '6px', lineHeight: 1.6 } },
        '选好后会保存到这台服务器的集群配置，以后提交都会用它。POTCAR 受 VASP 许可保护，只能从课题组持有的 VASP 许可下载；本软件只在超算上拼接，不下载、不显示其内容。'));
    const m = modal({ title: '找不到 POTCAR', body, width: 640, className: 'potcar-modal', onClose: () => fin(null),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'),
        h('button', { class: 'btn', onclick: () => { fin(null); emit('open-settings', 'servers'); } }, icon('settings'), '打开集群配置'), ok] });
    (async () => {
      try {
        const libs = (await findPotcarLibs(serverId)).filter(l => l.path.replace(/\/+$/, '') !== String(currentRoot || '').replace(/\/+$/, ''));
        if (done) return;
        if (!libs.length) {
          status.innerHTML = '';
          status.append('没有自动找到 POTCAR 库。可以在终端里试试 ', h('span', { class: 'mono' }, 'grep PBE_PATH ~/.vaspkit'),
            '，或问课题组跑过 VASP 的同学 POTCAR 放在哪个目录，然后填在下面。');
          return;
        }
        status.textContent = `找到 ${libs.length} 个 POTCAR 库，正在核对是否包含 ${names.join('、')}…`;
        for (const l of libs) addRow(l.path, l.label, await missingIn(serverId, l.path, names).catch(() => names));
        const firstGood = rows.find(r => !r.missing.length);
        if (firstGood) { firstGood.el.querySelector('input').checked = true; select(firstGood); }
        status.textContent = firstGood ? '已选中最可能的一个，确认后继续提交：' : '找到的库都缺少部分元素，请检查元素对照或手动填写：';
      } catch (e) {
        if (!done) status.textContent = '查找失败：' + e.message + '。可以手动填写路径。';
      }
    })();
  });
}
