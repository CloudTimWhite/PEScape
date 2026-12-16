// 提交被调度系统拒绝（申请的核数超过队列 / 节点上限）：在超算上查询队列限制，给出建议核数，
// 用户确认后由调用方改写作业脚本并重新提交；可选保存为这台服务器的默认核数
import { h, icon } from './dom.js';
import { state, api, emit } from './state.js';
import { modal } from './ui.js';
import { limitsProbeScript, parseLimits, suggestCores, totalCap } from '../../core/limits.js';

// 把若干字段写进某台服务器的集群配置
export async function saveProfilePatch(serverId, patch) {
  const servers = (state.settings.servers || []).map(x => (x.id === serverId ? { ...x, profile: { ...(x.profile || {}), ...patch } } : x));
  await api.settings.replace('servers', servers);
  state.settings.servers = servers;
}

export async function probeLimits(serverId, sched, queue) {
  const r = await api.ssh.exec(serverId, limitsProbeScript(sched, queue), { timeout: 60000 });
  return parseLimits(sched, r.stdout);
}

const SCHED_WORD = { lsf: { q: '队列', n: '#BSUB -n' }, slurm: { q: '分区', n: '#SBATCH -N / --ntasks-per-node' }, pbs: { q: '队列', n: '#PBS -l nodes=…:ppn=…' } };

// 返回 { nodes, cores, queue, save } 或 null（取消）
export function resolveCores({ serverId, sched, output, nodes = 1, cores = 1, queue = '' }) {
  return new Promise((resolve) => {
    let done = false, lim = null;
    const fin = (v) => { if (!done) { done = true; resolve(v); m.close(); } };
    const W = SCHED_WORD[sched] || SCHED_WORD.lsf;
    const num = (v, max) => h('input', { type: 'number', min: 1, max, step: 1, value: v, class: 'mono', style: { width: '88px' }, oninput: () => update() });
    const nIn = num(nodes, 64), cIn = num(cores, 1024);
    const qSel = h('select', { class: 'cf-queue', onchange: () => probe(qSel.value) }, h('option', { value: queue }, queue || '（默认）'));
    const total = h('b', { class: 'cf-total mono' });
    const warn = h('div', { class: 'small cf-warn', style: { minHeight: '20px', marginTop: '6px' } });
    const info = h('div', { class: 'cf-info', style: { lineHeight: 1.8, margin: '6px 0 2px' } }, h('span', { class: 'muted' }, `正在超算上查询${W.q}的核数限制…`));
    const save = h('input', { type: 'checkbox', checked: true });
    const ok = h('button', { class: 'btn primary', onclick: () => go() });
    const val = () => ({ nodes: Math.max(1, parseInt(nIn.value, 10) || 1), cores: Math.max(1, parseInt(cIn.value, 10) || 1) });
    function update() {
      const v = val(); const t = v.nodes * v.cores;
      total.textContent = `= ${t} 核`;
      ok.textContent = `按 ${t} 核重新提交`;
      const cap = lim ? totalCap(lim) : null;
      const over = [];
      if (cap && t > cap) over.push(`总核数 ${t} 仍超过上限 ${cap}`);
      if (lim?.hostSlotsMax && v.cores > lim.hostSlotsMax) over.push(`每节点 ${v.cores} 核超过节点实际可用的 ${lim.hostSlotsMax} 核`);
      if (lim?.maxNodes && v.nodes > lim.maxNodes) over.push(`节点数超过上限 ${lim.maxNodes}`);
      warn.textContent = over.length ? '⚠ ' + over.join('；') + '，大概率还会被拒绝' : '';
      warn.style.color = over.length ? 'var(--amber)' : '';
    }
    function showInfo() {
      info.innerHTML = '';
      const row = (k, ...v) => h('div', {}, h('span', { class: 'muted' }, k + '：'), ...v);
      const L = lim || {};
      const any = L.taskMax || L.userMax || L.queueMax || L.hostSlotsMax;
      if (!any) {
        info.append(h('div', { class: 'muted' }, `没有查到${W.q} ${L.queue || queue || ''} 的核数限制。下面先按常见配置降了一档，不确定可以问管理员。`));
        return;
      }
      if (L.taskMax) info.append(row(`${W.q} ${L.queue} 每个作业最多`, h('b', {}, `${L.taskMax} 核`)));
      if (L.userMax) info.append(row('每人同时最多', `${L.userMax} 核`));
      if (L.queueMax) info.append(row(`整个${W.q}最多`, `${L.queueMax} 核`));
      if (L.hostSlotsMax) info.append(row('每个节点实际可用', h('b', {}, L.hostSlots === L.hostSlotsMax ? `${L.hostSlots} 核` : `${L.hostSlots} 核（最多 ${L.hostSlotsMax}）`), L.hostCount ? h('span', { class: 'muted' }, `，共 ${L.hostCount} 个可用节点`) : ''));
      if (L.maxNodes) info.append(row('每个作业最多', `${L.maxNodes} 个节点`));
    }
    async function probe(q) {
      info.innerHTML = ''; info.append(h('span', { class: 'muted' }, `正在查询${W.q} ${q || ''} 的核数限制…`));
      try { lim = await probeLimits(serverId, sched, q); } catch (e) { lim = null; info.innerHTML = ''; info.append(h('span', { class: 'muted' }, '查询失败：' + e.message + '。可以直接改下面的核数。')); }
      if (done) return;
      if (lim) {
        showInfo();
        const cur = lim.queue || q;
        qSel.innerHTML = '';
        for (const name of lim.queues.includes(cur) ? lim.queues : [cur, ...lim.queues]) qSel.append(h('option', { value: name, selected: name === cur }, name || '（默认）'));
        const s = suggestCores(lim, { nodes, cores });
        nIn.value = s.nodes; cIn.value = s.cores;
      }
      update();
    }
    function go() {
      const v = val();
      fin({ ...v, queue: qSel.value || queue, save: save.checked });
    }
    const errLine = String(output || '').trim().split('\n').filter(Boolean).slice(-2).join('\n');
    const body = h('div', { class: 'cores-fix' },
      h('div', { style: { lineHeight: 1.7 } }, '超算拒绝了这个作业：申请的核数超过了', W.q, '或节点允许的上限。'),
      h('pre', { class: 'mono small', style: { margin: '6px 0 10px', padding: '6px 10px', background: 'var(--bg2)', borderRadius: 'var(--r)', color: 'var(--red)', whiteSpace: 'pre-wrap' } }, errLine),
      h('div', {}, h('span', { class: 'muted' }, '这次申请：'), h('span', { class: 'mono' }, `${nodes} 个节点 × ${cores} 核 = ${nodes * cores} 核`), queue ? h('span', { class: 'muted' }, `（${W.q} ${queue}）`) : ''),
      info,
      h('div', { class: 'cf-form', style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginTop: '12px', padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 'var(--r)' } },
        h('label', {}, W.q + ' ', qSel), h('label', {}, '节点数 ', nIn), h('span', {}, '×'), h('label', {}, '每节点核数 ', cIn), total),
      warn,
      h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '4px' } }, save, '同时保存为这台超算的默认设置（以后新建计算都按这个核数）'),
      h('div', { class: 'small muted', style: { marginTop: '8px', lineHeight: 1.6 } },
        `确认后会改写作业脚本里的 ${W.n} 和 mpirun -np，重新上传并提交。`));
    const m = modal({ title: '核数超过超算上限', body, width: 620, className: 'cores-modal', onClose: () => fin(null),
      footer: [h('button', { class: 'btn', onclick: () => fin(null) }, '取消'),
        h('button', { class: 'btn', onclick: () => { fin(null); emit('open-settings', 'servers'); } }, icon('settings'), '打开集群配置'), h('span', { class: 'grow' }), ok] });
    update();
    probe(queue);
  });
}
