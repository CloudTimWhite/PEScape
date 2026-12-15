// 重元素基组 / 赝势方案选择：SDD、LANL2DZ（Gaussian 内置）、def2-ECP / Stuttgart 小核（联网从 Basis Set Exchange 下载）、镧系 4f 进核大核
// 返回 buildGenEcp 的结果 { keyword, text, heavy, light, notes }，或 null（取消）
import { h, icon } from './dom.js';
import { api } from './state.js';
import { modal, toast } from './ui.js';
import { ECP_CHOICES, buildGenEcp, bseNameFor, parseGaussian94, isLanthanide, lnLargeCore, uncoveredElements } from '../../core/basis.js';
import { Z } from '../../core/elements.js';

export function genEcpDialog({ elements, basis = 'def2SVP', heavy = null, title = '为重元素选择基组和赝势（GenECP）' }) {
  const els = [...new Set(elements)];
  const need = heavy?.length ? heavy : uncoveredElements(basis, els);
  const lns = need.filter(isLanthanide);
  const S = { choice: 'sdd', valence: Object.fromEntries(lns.map(e => [e, 3])), bse: null, bseKey: '', loading: false, err: '' };
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const list = h('div', { class: 'ecp-list' });
    const extra = h('div');
    const status = h('div', { class: 'ecp-status' });
    const pre = h('pre', { class: 'summary mono ecp-pre', 'data-k': 'ecp-preview' });
    const okBtn = h('button', { class: 'btn primary', 'data-k': 'ecp-ok', onclick: () => fin(current()) }, icon('check'), '使用这个方案');
    const current = () => buildGenEcp({ elements: els, lightBasis: basis, choice: S.choice, valence: S.valence, bse: S.bse });
    async function ensureBse() {
      const name = bseNameFor(S.choice, basis);
      if (!name) return;
      const zs = need.map(Z).filter(Boolean);
      const key = name + '|' + zs.join(',');
      if (S.bseKey === key && S.bse) return;
      S.loading = true; S.err = ''; S.bse = null; render();
      try {
        const r = await api.chem.bse({ basis: name, elements: zs });
        S.bse = parseGaussian94(r.text); S.bseKey = key;
        const miss = need.filter(e => !S.bse.basis[e]);
        if (miss.length) S.err = `Basis Set Exchange 的 ${name} 没有 ${miss.join('、')}，这些元素会改用 SDD`;
        status.dataset.cached = r.cached ? '1' : '';
      } catch (e) { S.err = e.message; }
      S.loading = false; render();
    }
    function render() {
      list.innerHTML = '';
      for (const [k, c] of Object.entries(ECP_CHOICES)) {
        if (c.lanthanideOnly && !lns.length) continue;
        const uncovered = need.filter(e => !c.covers.has(Z(e)));
        const id = 'ecp-' + k;
        const r = h('input', { type: 'radio', name: 'ecp', id, value: k, checked: S.choice === k, 'data-k': id });
        r.onchange = () => { S.choice = k; S.err = ''; render(); if (!c.offline) ensureBse(); };
        list.append(h('label', { class: 'ecp-opt' + (S.choice === k ? ' on' : ''), for: id }, r,
          h('div', {}, h('b', {}, c.label), h('div', { class: 'dim' }, c.note), uncovered.length && !c.lanthanideOnly ? h('div', { class: 'warn', style: { fontSize: '12px' } }, `不含 ${uncovered.join('、')}（这些元素会改用 SDD）`) : null)));
      }
      extra.innerHTML = '';
      if (S.choice === 'ln-large' && lns.length) {
        extra.append(h('div', { class: 'ecp-val' }, h('span', { class: 'dim' }, '价态（决定 4f 进核的电子数）：'),
          ...lns.map(e => { const sel = h('select', { 'data-k': 'ecp-val-' + e }, ...[2, 3, 4].map(v => h('option', { value: v, selected: S.valence[e] === v }, `${e}${['', '', '²⁺', '³⁺', '⁴⁺'][v]} → MWB${lnLargeCore(e, v)}`))); sel.onchange = () => { S.valence[e] = +sel.value; render(); }; return sel; })));
        if (lns.includes('Ce')) extra.append(h('div', { class: 'issue warning', style: { marginTop: '6px' } }, h('div', {}, 'Ce(IV) 参与的氧化还原（电子转移到 Ce 的 4f）不能用 4f 进核的大核赝势：反应前后 4f 电子数不同。这类体系请用 SDD 小核或 Stuttgart / def2 小核。')));
      }
      status.textContent = S.loading ? '正在从 Basis Set Exchange 下载…' : S.err ? S.err : (!ECP_CHOICES[S.choice].offline && S.bse ? `已获取 ${bseNameFor(S.choice, basis)}（${need.join('、')}）${status.dataset.cached ? '，来自本机缓存' : ''}` : '');
      status.className = 'ecp-status ' + (S.err ? 'warn' : 'dim');
      const g = current();
      pre.textContent = g.text + (g.notes.length ? '\n\n! ' + g.notes.join('\n! ') : '');
      okBtn.disabled = S.loading;
    }
    const m = modal({ title, width: 'min(860px, 95vw)', className: 'ecp-modal', onClose: () => fin(null),
      body: h('div', { class: 'ecp' },
        h('div', { class: 'ecp-head' }, `${basis} 不覆盖：`, h('b', {}, need.join('、') || '（无）'), h('span', { class: 'dim' }, `　其他元素（${els.filter(e => !need.includes(e)).join(' ') || '无'}）继续用 ${basis}`)),
        h('div', { class: 'ecp-cols' }, h('div', {}, list, extra), h('div', { class: 'ecp-right' }, h('div', { class: 'dim', style: { fontSize: '12px', marginBottom: '4px' } }, '将写入坐标后的基组段 / 赝势段：'), pre, status))),
      footer: [h('span', { class: 'muted', style: { marginRight: 'auto', fontSize: '12px' } }, '路由行的基组会改为 GenECP；写入前仍会显示红绿对比'), h('button', { class: 'btn', onclick: () => fin(null) }, '取消'), okBtn] });
    render();
  }).then((r) => { if (r?.notes?.length) toast(r.notes.join('；'), 'info', 6000); return r; });
}
