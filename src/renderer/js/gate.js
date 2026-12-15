// 保存 / 提交前的强制检查：向导、AI、参数面板生成的输入文件，以及提交到超算的输入，都先经过规则库。
// 有错误时弹出窗口：逐条“一键修复”或“全部自动修复”；修好后继续。确实是误报时，勾选确认才能“仍然继续”。
import { h, icon } from './dom.js';
import { profileOf } from './state.js';
import { modal } from './ui.js';
import { mergeProfile } from './calc.js';
import { validateGaussianInput } from '../../core/gaussian.js';
import { validateVaspInputs } from '../../core/vasp.js';
import { applyEdit, autoFixAll } from '../../core/rules/engine.js';
import { applyGenEcpToGjf } from '../../core/basis.js';

// 节点内存 / 核数只在配置了超算时参与检查（没有服务器时不按默认值误报）
export const inputCheckOpts = () => { const raw = profileOf(); if (!raw || !Object.keys(raw).length) return {}; const p = mergeProfile(raw); return { nodeMemGB: p.memPerNodeGB, coresPerNode: p.coresPerNode }; };
const profileOpts = inputCheckOpts;
export const checkable = (name) => /\.(gjf|com)$/i.test(name) || /^(INCAR|KPOINTS|POSCAR)$/.test(name);
const key = (i) => `${i.file}|${i.rule || ''}|${i.msg}`;

// 检查一组文件 { 名称: 文本 }，返回带 file 字段的问题列表
export function checkFiles(files, opts = profileOpts()) {
  const out = [];
  for (const [n, t] of Object.entries(files)) if (t != null && /\.(gjf|com)$/i.test(n)) out.push(...validateGaussianInput(t, opts).map(i => ({ ...i, file: n })));
  const v = {}; for (const n of ['INCAR', 'KPOINTS', 'POSCAR']) if (files[n] != null) v[n] = files[n];
  if (Object.keys(v).length) out.push(...validateVaspInputs(v).map(i => ({ ...i, file: i.file || 'INCAR' })).filter(i => v[i.file] != null));
  return out;
}

// 只看这次新引入的错误（baseline 为修改前的文本）
export function newErrors(files, baseline = null, opts = profileOpts()) {
  const base = new Set(baseline ? checkFiles(baseline, opts).filter(i => i.level === 'error').map(key) : []);
  return checkFiles(files, opts).filter(i => i.level === 'error' && !base.has(key(i)));
}

// files：{ 名称: 文本 }；baseline：修改前的文本（只拦截这次新引入的错误）；返回 { ok, files（可能已修复）, changed: [名称] }
export async function gateFiles(files, { action = '保存', baseline = null, title = null } = {}) {
  const cur = { ...files };
  const opts = profileOpts();
  const errorsOf = () => newErrors(cur, baseline, opts);
  if (!errorsOf().length) return { ok: true, files: cur, changed: [] };
  const changed = new Set();
  return new Promise((resolve) => {
    let done = false;
    const fin = (ok) => { if (done) return; done = true; m.close(); resolve({ ok, files: cur, changed: [...changed] }); };
    const listBox = h('div', { class: 'gate-list' });
    const head = h('div', { class: 'gate-head' });
    const okBtn = h('button', { class: 'btn primary', 'data-k': 'gate-ok', onclick: () => fin(true) }, icon('check'), `继续${action}`);
    const force = h('input', { type: 'checkbox', 'data-k': 'gate-force' });
    const forceBtn = h('button', { class: 'btn danger', 'data-k': 'gate-force-go', disabled: true, onclick: () => fin(true) }, `仍然${action}`);
    force.onchange = () => { forceBtn.disabled = !force.checked; };
    const fixAllBtn = h('button', { class: 'btn', 'data-k': 'gate-fixall', onclick: () => {
      // 只自动修复窗口里列出的问题（原来就有、这次没拦的问题不动）
      const shown = errorsOf();
      for (const n of Object.keys(cur)) if (checkable(n)) { const only = shown.filter(i => i.file === n).map(i => i.rule); if (!only.length) continue; const r = autoFixAll(cur[n], (t) => checkFiles({ [n]: t }, opts), { only }); if (r.applied.length) { cur[n] = r.text; changed.add(n); } }
      render();
    } }, icon('sparkle'), '全部自动修复');
    const apply = (n, text) => { cur[n] = text; changed.add(n); render(); };
    function render() {
      const errs = errorsOf();
      head.textContent = errs.length ? `${action}前检查发现 ${errs.length} 个错误（这些错误会让作业失败或结果不对）：` : '错误都已修好，可以继续。';
      head.className = 'gate-head ' + (errs.length ? 'err' : 'ok');
      listBox.innerHTML = '';
      for (const i of errs) {
        const acts = [];
        if (i.edit) acts.push(h('button', { class: 'btn sm', 'data-k': 'gate-fix', onclick: () => apply(i.file, applyEdit(cur[i.file], i.edit)) }, icon('check'), i.edit.label || '一键修复'));
        if (i.genecp) acts.push(h('button', { class: 'btn sm', 'data-k': 'gate-genecp', onclick: async () => {
          const { genEcpDialog } = await import('./basisdlg.js');
          const g = await genEcpDialog(i.genecp); if (g) apply(i.file, applyGenEcpToGjf(cur[i.file], g));
        } }, icon('atom'), '改为 GenECP…'));
        listBox.append(h('div', { class: 'issue error' }, h('div', {}, h('div', {}, h('span', { class: 'gate-file mono' }, i.file), i.line ? h('span', { class: 'dim' }, ` 第 ${i.line} 行`) : null, i.rule ? h('span', { class: 'gate-rule', title: '规则编号（docs/RULES.md）' }, i.rule) : null),
          h('div', {}, i.msg), i.fix ? h('div', { class: 'fix' }, '建议：' + i.fix) : null, acts.length ? h('div', { class: 'acts' }, ...acts) : null)));
      }
      const anyFix = errs.some(i => i.edit);
      fixAllBtn.style.display = anyFix ? '' : 'none';
      okBtn.disabled = errs.length > 0;
      force.closest('label').style.display = errs.length ? '' : 'none';
      forceBtn.style.display = errs.length ? '' : 'none';
      okBtn.style.display = errs.length ? 'none' : '';
    }
    const m = modal({ title: title || `${action}前检查`, width: 'min(760px, 94vw)', className: 'gate-modal', onClose: () => fin(false),
      body: h('div', { class: 'gate' }, head, listBox,
        h('div', { class: 'dim small', style: { marginTop: '8px' } }, '修复只改这次要保存 / 提交的内容；修完会重新检查。')),
      footer: [h('label', { class: 'check', style: { marginRight: 'auto', fontSize: '12.5px' } }, force, '我确认这些不是问题（例如规则误报）'), h('button', { class: 'btn', onclick: () => fin(false) }, '取消'), fixAllBtn, forceBtn, okBtn] });
    render();
  });
}

// 批量检查一个文件夹（含子文件夹）里的输入文件：用来对一批旧输入 / 课题组的输入做体检
export async function checkFolder(dir) {
  const { listProjectFiles } = await import('./explorer.js');
  const { api } = await import('./state.js');
  const { openFile } = await import('./editor.js');
  const { relPath } = await import('./dom.js');
  const files = await listProjectFiles({ dir, depth: 6, max: 800, filter: (n) => /\.(gjf|com)$/i.test(n) || /^(INCAR|KPOINTS|POSCAR)$/.test(n) });
  const rows = [];
  const byDir = {};
  for (const f of files) (byDir[f.path.replace(/[\\/][^\\/]+$/, '')] ||= []).push(f);
  for (const group of Object.values(byDir)) {
    const texts = {};
    for (const f of group) { try { texts[f.name] = (await api.fs.read(f.path, { maxBytes: 8 * 1048576 })).text; } catch { /* */ } }
    const iss = checkFiles(texts).filter(i => i.level !== 'info');
    for (const f of group) { const mine = iss.filter(i => i.file === f.name); rows.push({ f, err: mine.filter(i => i.level === 'error'), warn: mine.filter(i => i.level === 'warning') }); }
  }
  rows.sort((a, b) => b.err.length - a.err.length || b.warn.length - a.warn.length);
  const bad = rows.filter(r => r.err.length || r.warn.length);
  const list = h('div', { class: 'gate-list', style: { maxHeight: '60vh', overflow: 'auto' } });
  if (!rows.length) list.append(h('div', { class: 'muted' }, '这个文件夹里没有 Gaussian / VASP 输入文件。'));
  for (const r of rows) {
    const tone = r.err.length ? 'error' : r.warn.length ? 'warning' : 'ok';
    list.append(h('div', { class: 'issue ' + tone, 'data-k': 'chk-row' }, h('div', {},
      h('div', {}, h('a', { href: '#', class: 'mono', onclick: (e) => { e.preventDefault(); m.close(); openFile(r.f.path); } }, relPath(dir, r.f.path) || r.f.name),
        h('span', { class: 'dim' }, r.err.length || r.warn.length ? `　${r.err.length} 个错误 · ${r.warn.length} 条警告` : '　通过')),
      ...[...r.err, ...r.warn].slice(0, 6).map(i => h('div', { class: 'fix' }, `${i.level === 'error' ? '✕' : '!'} ${i.rule ? '[' + i.rule + '] ' : ''}${i.msg}`)))));
  }
  const m = modal({ title: `检查输入文件 · ${dir.split(/[\\/]/).pop()}`, width: 'min(820px, 94vw)', className: 'gate-modal',
    body: h('div', { class: 'gate' }, h('div', { class: 'gate-head ' + (bad.some(r => r.err.length) ? 'err' : 'ok') }, `共 ${rows.length} 个输入文件，${bad.length} 个有问题（点文件名打开，在“问题”面板里可一键修复）`), list),
    footer: [h('button', { class: 'btn primary', onclick: () => m.close() }, '关闭')] });
  return { files: rows.length, bad: bad.length };
}
