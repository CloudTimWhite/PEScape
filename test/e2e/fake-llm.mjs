// 测试用的假大模型（OpenAI 兼容）：按对话状态返回脚本化的工具调用，用于端到端测试 AI 工作流
import http from 'node:http';

let seq = 0;
const call = (name, args) => ({ id: 'call_' + (++seq), type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (content, tool_calls = null) => ({ id: 'cmpl', object: 'chat.completion', model: 'fake-chem-model',
  choices: [{ index: 0, finish_reason: tool_calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });

function respond(body) {
  const msgs = body.messages;
  const last = msgs[msgs.length - 1];
  const lastUser = [...msgs].reverse().find(m => m.role === 'user')?.content || '';
  const toolsDone = [];
  for (let i = msgs.length - 1; i >= 0 && msgs[i].role !== 'user'; i--) if (msgs[i].role === 'tool') toolsDone.push(msgs[i]);
  const lastAssistantCalls = [...msgs].reverse().find(m => m.role === 'assistant' && m.tool_calls)?.tool_calls || [];
  const lastToolName = last.role === 'tool' ? lastAssistantCalls.find(c => c.id === last.tool_call_id)?.function.name : null;
  if (!body.tools?.length && /巡检/.test(msgs[0]?.content || '')) {
    const step = (lastUser.match(/几何优化第 (\d+) 步/) || [])[1] || '?';
    return reply(`进度：几何优化进行到第 ${step} 步，SCF 正常收敛。\n提醒：无\n建议：继续等待`);
  }
  if (!body.tools?.length) return reply('B3LYP 是一种杂化密度泛函（Becke 三参数交换 + LYP 相关）。');
  if (body.tools.some(t => t.function.name === 'report_element')) return reply(null, [call('report_element', { symbol: 'Fe' })]);
  const lastResult = last.role === 'tool' ? (() => { try { return JSON.parse(last.content); } catch { return {}; } })() : {};
  // 参数表单 / 向导里的“AI 分析”：只给 set_parameters 工具
  if (body.tools.length === 1 && body.tools[0].function.name === 'set_parameters') {
    const props = body.tools[0].function.parameters.properties;
    if (props.method) return reply(null, [call('set_parameters', { job: 'ts', method: 'wB97XD', basis: 'def2TZVP', dispersion: 'none', notes: 'ωB97X-D 自带色散，不再加 D3；过渡态需确认只有一个虚频' })]);
    if (props.task) return reply(null, [call('set_parameters', { task: 'static', encut: 500, ivdw: 12, notes: '静态自洽用于后续 DOS' })]);
    return reply(null, [call('set_parameters', {})]);
  }
  // 新建结构对话框里的“AI 修改”：只给 modify_structure（不需要原子序号的 dope / place_on）
  if (body.tools.length === 1 && body.tools[0].function.name === 'modify_structure') {
    if (!/原子（序号 元素 x y z/.test(lastUser)) return reply('没有收到原子表');
    return reply(null, [call('modify_structure', { ops: [{ op: 'dope', element: 'Ni', host: 'Co' }, { op: 'place_on', atoms: 'adsorbate', target: 'Ni', height: 1.9 }], notes: '再掺一个 Ni，并把吸附分子移到 Ni 上方' })]);
  }
  // 新建结构对话框里的“AI 识别”：只给建模工具（分子 / 晶体 / 表面 / 多组分）
  if (body.tools.length >= 3 && body.tools.every(t => /^build_/.test(t.function.name))) {
    if (/掺杂/.test(lastUser)) return reply(null, [call('build_surface', { material: 'Co3O4', miller: [0, 0, 1], layers: 4, size: [2, 2], adsorbate_name: '苯酚自由基', adsorbate_smiles: '[O]c1ccccc1', dopant_element: 'Cu', dopant_host: 'Co', dopant_count: 1, site: 'dopant', notes: 'Co3O4(001) 顶层一个 Co 换成 Cu，苯氧自由基 O 端吸附在 Cu 上' })]);
    if (/阿司匹林/.test(lastUser)) return reply(null, [call('build_molecule', { smiles: 'CC(=O)Oc1ccccc1C(=O)O', name: 'aspirin' })]);
    if (/Fe3\+|配位/.test(lastUser)) return reply(null, [call('build_complex', { components: [{ name: '苯酚' }, { ion: 'Fe3+' }], mode: 'complex', notes: 'Fe3+ 放在酚羟基 O 的孤对方向' })]);
    if (/LiCoO2/.test(lastUser)) return reply(null, [call('build_crystal', { material: 'LiCoO2', lattice: { a: 2.816, b: 2.816, c: 14.05, alpha: 90, beta: 90, gamma: 120 }, basis: [['Li', 0, 0, 0], ['Li', 2 / 3, 1 / 3, 1 / 3], ['Li', 1 / 3, 2 / 3, 2 / 3], ['Co', 0, 0, 0.5], ['Co', 2 / 3, 1 / 3, 5 / 6], ['Co', 1 / 3, 2 / 3, 1 / 6], ['O', 0, 0, 0.2396], ['O', 0, 0, 0.7604], ['O', 2 / 3, 1 / 3, 0.5729], ['O', 2 / 3, 1 / 3, 0.0938], ['O', 1 / 3, 2 / 3, 0.9063], ['O', 1 / 3, 2 / 3, 0.4271]], notes: 'R-3m 层状结构，六方设定' })]);
    return reply(null, [call('build_surface', { material: 'Cu', miller: [1, 1, 0], layers: 3, size: [2, 2], adsorbate_name: 'CO', site: 'bridge' })]);
  }
  // 结构面板“用一句话修改”：原地编辑（不另存），在编辑器里红绿对比确认
  const sm = lastUser.match(/请修改结构文件 @(\S+)：/);
  if (sm) {
    if (last.role === 'user') return reply(null, [call('edit_structure', { path: sm[1], ops: [{ op: 'delete', atoms: [8] }] })]);
    return reply(lastResult.saved ? '已删除第 8 个原子并保存。' : '没有保存：' + (lastResult.message || lastResult.error));
  }
  // 权限测试：项目外的本地文件、私钥、本项目以外的超算目录
  if (/权限测试/.test(lastUser)) {
    if (last.role === 'user') return reply(null, [call('read_file', { path: '../secret-notes/a.txt' }), call('remote_read', { path: '~/.ssh/id_rsa' }), call('remote_read', { path: '~/other/notes.txt' })]);
    return reply('权限测试完成。');
  }
  if (/故障测试/.test(lastUser)) {
    if (last.role === 'user') return { id: 'x', model: 'fake', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [
      { id: 'bad1', type: 'function', function: { name: 'read_file', arguments: '{not json' } },
      { id: 'bad2', type: 'function', function: { name: 'fly_to_moon', arguments: '{}' } },
      { id: 'bad3', type: 'function', function: { name: 'read_file', arguments: { path: 'POTCAR' } } }] } }] };
    return reply('收到工具错误，已妥善处理。');
  }
  // 写入前检查：第一次写的输入有重复关键词 → 工具把错误退回 → 修正后再写
  if (/规则检查测试/.test(lastUser)) {
    const W = (route) => `%nprocshared=8\n%mem=8GB\n${route}\n\nwater\n\n0 1\nO 0 0 0.1173\nH 0 0.7572 -0.4692\nH 0 -0.7572 -0.4692\n\n`;
    if (lastToolName === 'write_files' && lastResult.blocked_by_checks) return reply(null, [call('write_files', { folder: 'ai_rules', files: { 'h2o.gjf': W('#p B3LYP/def2SVP Opt Freq') } })]);
    if (lastToolName === 'write_files') return reply('已修正重复的 Opt 并写入。');
    return reply(null, [call('write_files', { folder: 'ai_rules', files: { 'h2o.gjf': W('#p B3LYP/def2SVP Opt Freq Opt') } })]);
  }
  if (/限流测试/.test(lastUser)) return reply('限流后重试成功。');
  if (/慢速测试/.test(lastUser)) return reply('这条不应该出现');
  if (/咖啡因/.test(lastUser)) {
    if (last.role === 'user') return reply('先建立咖啡因的三维结构。', [call('build_molecule', { smiles: 'Cn1cnc2c1c(=O)n(C)c(=O)n2C', name: '咖啡因' })]);
    if (lastToolName === 'build_molecule') return lastResult.saved ? reply(null, [call('make_gaussian_input', { structure_path: lastResult.path, job: 'optfreq', method: 'B3LYP', basis: 'def2SVP', dispersion: 'GD3BJ', folder: 'caffeine_opt' })]) : reply('结构没有保存。');
    if (lastToolName === 'make_gaussian_input') return reply('已生成 B3LYP-D3(BJ)/def2-SVP 优化+频率输入，请确认写入。', [call('write_files', { proposal_id: lastResult.proposal_id })]);
    if (lastToolName === 'write_files') return reply('咖啡因的输入已写入 `caffeine_opt/`。');
  }
  if (/Pt\(111\)/.test(lastUser)) {
    if (last.role === 'user') return reply(null, [call('build_surface', { material: 'Pt', miller: [1, 1, 1], layers: 4, size: [3, 3], vacuum: 15, fix_layers: 2, adsorbate_smiles: '[C-]#[O+]', adsorbate_name: 'CO', site: 'fcc', height: 1.9 })]);
    if (lastToolName === 'build_surface') return reply(null, [call('make_vasp_inputs', { structure_path: lastResult.path, task: 'relax-fixcell', ivdw: 12, folder: 'Pt111_CO_fcc' })]);
    if (lastToolName === 'make_vasp_inputs') return reply('表面吸附模型和 VASP 输入已生成。', [call('write_files', { proposal_id: lastResult.proposal_id })]);
    if (lastToolName === 'write_files') return reply(null, [call('submit_job', { folder: 'Pt111_CO_fcc' })]);
    if (lastToolName === 'submit_job') return reply(lastResult.submitted ? `Pt(111)+CO 已提交，作业号 **${lastResult.job_id}**。` : '提交没有完成：' + (lastResult.message || lastResult.error));
  }
  if (/换成 F/.test(lastUser)) {
    if (last.role === 'user') return reply(null, [call('edit_structure', { path: 'water.xyz', ops: [{ op: 'replace', atoms: [2], element: 'F' }], save_as: 'HOF.xyz' })]);
    return reply(lastResult.saved ? '已生成 HOF.xyz。' : '没有保存：' + (lastResult.message || lastResult.error));
  }
  if (/水分子/.test(lastUser)) {
    if (last.role === 'user') return reply('先看一下结构。', [call('structure_info', { path: 'water.xyz' })]);
    if (lastToolName === 'structure_info') return reply(null, [call('make_gaussian_input', { structure_path: 'water.xyz', job: 'optfreq', method: 'B3LYP', basis: 'def2TZVP', dispersion: 'GD3BJ', solvent: 'Water', charge: 0, folder: 'water_opt' })]);
    if (lastToolName === 'make_gaussian_input') {
      const r = JSON.parse(last.content);
      return reply('已生成方案：**B3LYP-D3(BJ)/def2-TZVP**，SMD 水溶剂，优化+频率；水是闭壳层，电荷 0、多重度 1。请确认后写入。', [call('write_files', { proposal_id: r.proposal_id })]);
    }
    if (lastToolName === 'write_files') return reply('文件已写入 `water_opt/`。频率计算完成后检查没有虚频即可确认是极小点。需要提交时告诉我。');
  }
  const em = lastUser.match(/请按要求修改文件 (\S+)：/);
  if (em) {
    if (last.role === 'user') {
      const sys = msgs[0].content; const m = sys.match(/用户正在查看：[^\n]*\n```\n([\s\S]*?)\n```/);
      const content = (m ? m[1] : '').replace(/B3LYP/g, 'M062X').replace(/def2SVP/g, 'def2TZVP');
      return reply(null, [call('edit_file', { path: em[1], content: content + (content.endsWith('\n') ? '' : '\n'), reason: '改用 M06-2X/def2-TZVP' })]);
    }
    if (lastToolName === 'edit_file') return reply('已把泛函改为 **M06-2X**、基组改为 **def2-TZVP**（M06-2X 自带色散近似，已去掉 D3）。');
  }
  if (/提交/.test(lastUser)) {
    if (last.role === 'user') return reply(null, [call('submit_job', { folder: 'water_opt' })]);
    if (lastToolName === 'submit_job') { const r = JSON.parse(last.content); return reply(r.submitted ? `已提交，作业号 **${r.job_id}**。` : '提交没有完成：' + (r.message || r.error)); }
  }
  if (/诊断|日志/.test(lastUser)) {
    if (last.role === 'user') return reply(null, [call('analyze_output', { path: 'opt_freq.log' })]);
    return reply('计算正常结束，没有虚频，结构是能量极小点。下一步可以做更大基组的单点或 Multiwfn 电荷分析。');
  }
  return reply('收到。' + (toolsDone.length ? '' : '（测试模型）'));
}

export function startFakeLLM(port = 0) {
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', d => { data += d; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url.endsWith('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-chem-model' }, { id: 'fake-strong-model' }] })); }
      if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); return res.end('{}'); }
      if (req.headers.authorization !== 'Bearer test-key' && process.env.FAKE_LLM_REQUIRE_KEY) { res.writeHead(401); return res.end(JSON.stringify({ error: { message: 'bad key' } })); }
      let body; try { body = JSON.parse(data); } catch { res.writeHead(400); return res.end('{}'); }
      server.requests.push(body);
      const lu = [...(body.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
      if (/限流测试/.test(lu) && !server.limited) { server.limited = true; res.writeHead(429); return res.end(JSON.stringify({ error: { message: 'rate limit' } })); }
      if (/慢速测试/.test(lu)) { setTimeout(() => { try { res.writeHead(200); res.end(JSON.stringify(respond(body))); } catch { /* */ } }, 15000); return; }
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(respond(body))); }, 300);
    });
  });
  server.requests = [];
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, port: server.address().port, close: () => server.close() })));
}
