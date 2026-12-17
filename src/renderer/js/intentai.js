// “描述需求 → 填写参数”：先用规则解析（离线、即时），可选再让 AI 分析（函数调用 set_parameters）
import { h, icon } from './dom.js';
import { state, api } from './state.js';
import { toast } from './ui.js';
import { parseIntent, PARAM_LABEL } from '../../core/intent.js';
import { COMMON_METHODS, BASIS_SETS, SOLVENTS, JOB_TYPES } from '../../core/gaussian.js';
import { TASKS } from '../../core/vasp.js';
import { XTB_MODES, ALPB_SOLVENTS } from '../../core/xtb.js';
import { VASP_FUNCTIONALS, VASP_FUNCTIONAL_HELP } from '../../core/catalog.js';
import { RECIPES } from '../../core/multiwfn.js';

const SCHEMA = {
  gaussian: {
    job: { type: 'string', enum: Object.keys(JOB_TYPES), description: Object.entries(JOB_TYPES).map(([k, v]) => `${k}=${v.label}`).join('，') },
    method: { type: 'string', description: 'Gaussian 16 方法关键词，如 ' + COMMON_METHODS.join(', ') + '（任何 Gaussian 方法都可以）；开壳层可加 U 前缀' },
    basis: { type: 'string', description: '基组，如 ' + BASIS_SETS.slice(0, 24).join(', ') + ' 等（任何 Gaussian 基组关键词）；PM6、CBS-QB3 等自带基组的方法留空' },
    dispersion: { type: 'string', enum: ['GD3BJ', 'GD3', 'none'] },
    solvent: { type: 'string', description: 'Gaussian 溶剂关键词（如 ' + SOLVENTS.slice(0, 20).join(', ') + ' 等，Gaussian 溶剂表里的都可以），气相填空字符串' },
    solventModel: { type: 'string', enum: ['SMD', 'PCM', 'CPCM'] },
    charge: { type: 'integer' }, multiplicity: { type: 'integer' },
    nproc: { type: 'integer', description: '核数' }, mem: { type: 'string', description: '内存，如 32GB' },
    extraRoute: { type: 'string', description: '额外路由关键词，如 Int=UltraFine Pop=NBO' },
    walltime: { type: 'string', description: 'HH:MM:SS' },
  },
  vasp: {
    task: { type: 'string', enum: Object.keys(TASKS), description: Object.entries(TASKS).map(([k, v]) => `${k}=${v.label}`).join('，') },
    encut: { type: 'number' }, kspacing: { type: 'number', description: 'k 点间距 1/Å；不填时自动（金属 0.2，化合物 0.25，DOS 0.15）' },
    ispin: { type: 'integer', enum: [1, 2] }, ivdw: { type: 'integer', enum: [0, 11, 12, 20, 4], description: '0 不加，11 D3(zero)，12 D3(BJ)，20 TS，4 dDsC' },
    gga: { type: 'string', enum: Object.keys(VASP_FUNCTIONALS), description: '泛函：' + VASP_FUNCTIONAL_HELP() }, ldauText: { type: 'string', description: '如 "Fe:5.3, Co:3.3"' },
    dipole: { type: 'string', enum: ['auto', 'on', 'off'] }, ediffg: { type: 'number' }, aimdT: { type: 'number' }, aimdSteps: { type: 'integer' }, aimdPs: { type: 'number', description: 'AIMD 总时长 ps（给了它就不用给步数，软件按步长换算）' }, aimdPotim: { type: 'number', description: 'AIMD 步长 fs' },
    nodes: { type: 'integer' }, ncore: { type: 'integer' }, walltime: { type: 'string' },
  },
  xtb: {
    mode: { type: 'string', enum: Object.keys(XTB_MODES) }, gfn: { type: 'string', enum: ['2', '1', '0', 'ff'] },
    solvent: { type: 'string', description: 'ALPB 溶剂（' + ALPB_SOLVENTS.join(', ') + '），气相填空' }, solventModel: { type: 'string', enum: ['alpb', 'gbsa'] },
    charge: { type: 'integer' }, uhf: { type: 'integer', description: '未成对电子数' }, optLevel: { type: 'string' }, ewin: { type: 'number' },
    mdTemp: { type: 'number' }, mdTime: { type: 'number' }, nproc: { type: 'integer' }, walltime: { type: 'string' },
  },
  multiwfn: { recipe: { type: 'string', enum: Object.keys(RECIPES), description: Object.entries(RECIPES).map(([k, v]) => `${k}=${v.label}`).join('，') }, nproc: { type: 'integer' } },
};

// AI 分析：返回 { params, notes }；没有配置 AI 时抛出带说明的错误
export async function aiParams(text, software, current = {}, context = '') {
  const props = SCHEMA[software]; if (!props) throw new Error('不支持的软件');
  const tool = { type: 'function', function: { name: 'set_parameters', description: '根据用户需求填写计算参数。只填写需要修改或用户明确要求的参数；不确定的不要填。', parameters: { type: 'object', properties: { ...props, notes: { type: 'string', description: '一两句中文说明：为什么这样选、需要用户注意什么' } } } } };
  const sys = `你是计算化学助手。用户在化境 PEScape 的${software === 'vasp' ? ' VASP' : software === 'xtb' ? ' xTB/CREST' : software === 'multiwfn' ? ' Multiwfn' : ' Gaussian 16'} 参数表单里用一句话描述需求，请调用 set_parameters 填写参数。遵循计算化学常规：开壳层多重度与电子数奇偶一致；色散只加给有参数的泛函（ωB97X-D 等自带色散的不再加，M06-2X 只能用 GD3）；表面/吸附用固定晶胞弛豫；溶剂名必须用该软件支持的写法。`;
  const msg = `需求：${text}\n当前参数：${JSON.stringify(current)}${context ? '\n体系信息：' + context : ''}`;
  const r = await api.llm.chat({ messages: [{ role: 'system', content: sys }, { role: 'user', content: msg }], tools: [tool] });
  const call = (r.message?.tool_calls || []).find(c => c.function?.name === 'set_parameters');
  if (!call) throw new Error('AI 没有返回参数' + (r.message?.content ? '：' + r.message.content.slice(0, 120) : ''));
  let args = {}; try { args = JSON.parse(call.function.arguments || '{}'); } catch { throw new Error('AI 返回的参数不是合法 JSON'); }
  const notes = args.notes ? [args.notes] : []; delete args.notes;
  if (software === 'xtb' && args.gfn != null) args.gfn = args.gfn === 'ff' ? 'ff' : +args.gfn;
  for (const k of Object.keys(args)) if (!(k in props)) delete args[k];
  return { params: args, notes, model: r.model };
}

// 输入框组件：onApply(params, { source, notes }) 由调用方把参数写入表单
export function intentBox({ software, placeholder, current = () => ({}), context = () => '', onApply, onSwitch = null }) {
  const ta = h('textarea', { rows: 2, placeholder: placeholder || '用一句话描述需求，例如：M06-2X/def2-TZVP 优化加频率，SMD 水溶剂，带一个负电荷', spellcheck: false });
  const filled = h('div', { class: 'filled hidden' });
  const show = (params, notes, source) => {
    const keys = Object.keys(params).filter(k => params[k] !== undefined && params[k] !== null);   // 没识别到的项不显示（以前会显示“泛函 undefined”）
    filled.classList.remove('hidden'); filled.innerHTML = '';
    if (!keys.length) { filled.append('没有从描述里识别到参数。', source === '规则' ? '可以试试“AI 分析”。' : ''); return; }
    filled.append(`${source}已填写：`, ...keys.flatMap((k, i) => [i ? '，' : '', h('b', {}, `${PARAM_LABEL[k] || k} ${fmt(params[k])}`)]));
    for (const n of notes || []) filled.append(h('div', {}, '· ' + n));
  };
  const fmt = (v) => (v === '' ? '（气相/无）' : String(v));
  const btnRule = h('button', { class: 'btn sm', title: '离线按关键词识别，立即填写', onclick: () => {
    const t = ta.value.trim(); if (!t) return toast('先写一句需求描述', 'warn');
    const r = parseIntent(t, software());
    // 描述明显属于另一个软件（如在 Gaussian 页写了“Pt(111) 表面吸附”）：可一键切换
    if (onSwitch && r.suggested && r.suggested !== software()) {
      show({}, [], ''); filled.innerHTML = '';
      const name = { gaussian: 'Gaussian', vasp: 'VASP', xtb: 'xTB / CREST', multiwfn: 'Multiwfn' }[r.suggested];
      filled.append(`这段描述更像 ${name} 的计算。`, h('a', { href: '#', onclick: (e) => { e.preventDefault(); onSwitch(r.suggested); const r2 = parseIntent(t, r.suggested); onApply(r2.params, { source: '规则', notes: r2.notes }); show(r2.params, r2.notes, ''); } }, `切换到 ${name} 并填写`),
        '　', h('a', { href: '#', onclick: (e) => { e.preventDefault(); onApply(r.params, { source: '规则', notes: r.notes }); show(r.params, r.notes.filter(n => !/切换软件/.test(n)), ''); } }, '仍按当前软件填写'));
      return;
    }
    onApply(r.params, { source: '规则', notes: r.notes }); show(r.params, r.notes, '');
  } }, '按描述填写');
  const btnAI = h('button', { class: 'btn sm', title: '让 AI 理解描述并填写（需要在设置里配置 AI）', onclick: async () => {
    const t = ta.value.trim(); if (!t) return toast('先写一句需求描述', 'warn');
    btnAI.disabled = true; const old = btnAI.innerHTML; btnAI.textContent = 'AI 分析中…';
    try {
      const r = await aiParams(t, software(), current(), context());
      onApply(r.params, { source: 'AI', notes: r.notes }); show(r.params, r.notes, `AI（${r.model}）`);
    } catch (e) {
      // AI 不可用时自动退回规则解析
      const r = parseIntent(t, software());
      onApply(r.params, { source: '规则', notes: r.notes }); show(r.params, [...r.notes, 'AI 不可用（' + e.message.slice(0, 60) + '），已改用规则识别'], '');
    } finally { btnAI.disabled = false; btnAI.innerHTML = old; }
  } }, icon('sparkle'), 'AI 分析');
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); btnRule.click(); } });
  return h('div', { class: 'intent' }, ta, h('div', { class: 'row3' }, h('span', { class: 'dim grow', style: { fontSize: '11.5px' } }, '描述需求，自动填写下面的参数'), btnRule, btnAI), filled);
}
void state;
