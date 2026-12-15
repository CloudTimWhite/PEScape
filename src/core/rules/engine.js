// 输入检查规则引擎：规则是一张数据表，每条规则 { id, level, title, check(ctx) → 命中, examples: { bad, good } }
// 命中：{ msg, fix?, line?, lines?, atoms?, edit?, ... }；edit = { line, count, text, label } 为可自动应用的修改（1 起的行号，替换 count 行；count 为 0 时插入）
// 引擎保证：单条规则出错不影响其他规则（结果里给出一条 info，方便发现规则本身的问题）

export function runRules(rules, ctx) {
  const out = [];
  for (const r of rules) {
    if (r.when && !r.when(ctx)) continue;
    let hits;
    try { hits = r.check(ctx); } catch (e) { out.push({ level: 'info', rule: r.id, msg: `检查规则 ${r.id} 运行出错（已跳过）：${e.message}` }); continue; }
    if (!hits) continue;
    for (const hit of [].concat(hits)) if (hit) out.push({ level: r.level, rule: r.id, ...hit });
  }
  return out;
}

// 应用一处修改（edit 来自规则命中）
export function applyEdit(text, edit) {
  const L = String(text).replace(/\r/g, '').split('\n');
  if (edit.append != null) return String(text).replace(/\s*$/, '') + edit.append;
  const i = Math.max(0, (edit.line || 1) - 1);
  L.splice(i, edit.count ?? 1, ...(edit.text == null ? [] : String(edit.text).split('\n')));
  return L.join('\n');
}
// 依次应用多条修改：每次修改后重新检查，直到没有可自动修复的命中（最多 10 轮，防止规则之间来回改）
export function autoFixAll(text, validate, { only = null } = {}) {
  let t = text; const applied = [];
  for (let k = 0; k < 10; k++) {
    const hit = validate(t).find(i => i.edit && (!only || only.includes(i.rule)));
    if (!hit) break;
    const next = applyEdit(t, hit.edit);
    if (next === t) break;
    applied.push(hit.edit.label || hit.msg); t = next;
  }
  return { text: t, applied };
}

// 规则自检：每条规则的反例必须命中、正例不能命中（单元测试与 scripts/rules-doc.mjs 使用）
export function selfTest(rules, makeCtx) {
  const fails = [];
  for (const r of rules) {
    if (r.noSelfTest) continue;
    const ex = r.examples || {};
    if (!ex.bad?.length || !ex.good?.length) { fails.push(`${r.id}：缺少正例或反例`); continue; }
    for (const [k, t] of ex.bad.entries()) if (!runRules([r], makeCtx(t)).some(i => i.rule === r.id)) fails.push(`${r.id}：反例 ${k + 1} 没有命中`);
    for (const [k, t] of ex.good.entries()) { const hit = runRules([r], makeCtx(t)).find(i => i.rule === r.id); if (hit) fails.push(`${r.id}：正例 ${k + 1} 被误报：${hit.msg}`); }
  }
  return fails;
}
