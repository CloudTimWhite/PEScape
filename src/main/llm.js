import { checkLLMUrl } from '../core/net.js';

// OpenAI 兼容的大模型接口（DeepSeek / 通义千问 / Kimi / 智谱 / 自建 vLLM、Ollama 等）
// 密钥只保存在主进程，渲染进程拿不到明文。
// 预设的模型名会随服务商更新而变化：设置页提供“获取模型列表”（GET /models），不必手动记模型名。
export const PROVIDERS = {
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', strongModel: 'deepseek-v4-pro', keyUrl: 'https://platform.deepseek.com/api_keys' },
  qwen: { label: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', strongModel: 'qwen3.7-max', keyUrl: 'https://bailian.console.aliyun.com/' },
  moonshot: { label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k2.6', strongModel: 'kimi-k2.6', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  zhipu: { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.1', strongModel: 'glm-5.1', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  ollama: { label: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', strongModel: 'qwen3:32b', keyUrl: '', noKey: true },
  vllm: { label: '私有化部署（vLLM 等）', baseUrl: 'http://127.0.0.1:8000/v1', model: 'local-model', strongModel: 'local-model', keyUrl: '', noKey: true },
  custom: { label: '其他 OpenAI 兼容接口', baseUrl: '', model: '', strongModel: '', keyUrl: '' },
};

const root = (baseUrl) => String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const controllers = new Map();
export function abort(reqId) { controllers.get(reqId)?.abort(); controllers.delete(reqId); return true; }

function friendly(status, json, txt) {
  const msg = json?.error?.message || json?.message || txt.slice(0, 300);
  if (status === 401 || status === 403) return `API 密钥无效、已过期或没有该模型的权限（${status}）：${msg}`;
  if (status === 402) return '账户余额不足（402），请到服务商控制台充值';
  if (status === 404) return `接口地址或模型名不存在（404）：${msg}。请检查“接口地址”，或点“获取模型列表”重新选择模型`;
  if (status === 429) return '请求过于频繁或额度用尽（429），稍后再试';
  if (status === 400 && /tool|function/i.test(msg)) return `该模型不支持函数调用（工具），请换一个模型：${msg}`;
  if (status === 400 && /model/i.test(msg)) return `模型名不可用：${msg}。可点“获取模型列表”选择`;
  return `大模型接口错误 ${status}：${msg}`;
}

async function request(fetchImpl, url, { method = 'GET', apiKey, body, timeoutMs = 180000, reqId = null, retries = 1 }) {
  const c = checkLLMUrl(url);
  if (!c.ok) throw new Error(c.reason);
  if (!c.open && !apiKey) throw new Error(`还没有设置 ${c.host} 的 API 密钥（设置 → AI 模型），没有发送任何内容`);
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    if (reqId) controllers.set(reqId, ctrl);
    const t = setTimeout(() => ctrl.abort('timeout'), timeoutMs);
    let res, txt;
    try {
      res = await fetchImpl(url, { method, signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      txt = await res.text();
    } catch (e) {
      clearTimeout(t); if (reqId) controllers.delete(reqId);
      if (ctrl.signal.aborted && ctrl.signal.reason !== 'timeout') throw new Error('已停止');
      if (ctrl.signal.aborted) throw new Error(`大模型请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
      if (attempt < retries) { await sleep(1500); continue; }
      const m = String(e.message || e);
      if (/ENOTFOUND|NAME_NOT_RESOLVED/i.test(m)) throw new Error('无法解析接口域名，请检查网络或接口地址：' + url);
      if (/ECONNREFUSED|CONNECTION_REFUSED/i.test(m)) throw new Error('连接被拒绝：本机服务未启动或端口不对（' + url + '）');
      if (/CERT|SSL/i.test(m)) throw new Error('HTTPS 证书错误（可能是公司/校园网代理拦截）：' + m);
      throw new Error('无法连接大模型接口：' + m);
    }
    clearTimeout(t); if (reqId) controllers.delete(reqId);
    let json = null; try { json = JSON.parse(txt); } catch { /* 非 JSON */ }
    if (res.ok) return json ?? txt;
    if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(res.status === 429 ? 4000 : 1500); continue; }
    throw new Error(friendly(res.status, json, txt || ''));
  }
}

// 统一不同服务商的返回：arguments 可能是对象；content 可能是数组；思考内容字段名不同
function normalizeMessage(m = {}) {
  const out = { role: 'assistant', content: m.content ?? null };
  if (Array.isArray(out.content)) out.content = out.content.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
  const rc = m.reasoning_content ?? m.reasoning ?? null;
  if (rc) out.reasoning_content = typeof rc === 'string' ? rc : JSON.stringify(rc);
  if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
    out.tool_calls = m.tool_calls.map((c, i) => ({
      id: c.id || `call_${Date.now()}_${i}`, type: 'function',
      function: { name: c.function?.name || c.name, arguments: typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? c.arguments ?? {}) },
    }));
  }
  return out;
}

export async function chat(fetchImpl, { baseUrl, apiKey, model, messages, tools, temperature = 0.2, maxTokens = 4096, timeoutMs = 180000, reqId = null }) {
  if (!root(baseUrl)) throw new Error('还没有设置大模型接口地址（设置 → AI 模型）');
  if (!model) throw new Error('还没有设置模型名（设置 → AI 模型 → 获取模型列表）');
  const body = { model, messages, temperature, max_tokens: maxTokens, stream: false };
  if (tools && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
  const json = await request(fetchImpl, root(baseUrl) + '/chat/completions', { method: 'POST', apiKey, body, timeoutMs, reqId });
  if (!json?.choices?.length) throw new Error('大模型返回格式异常：' + JSON.stringify(json).slice(0, 200));
  const c = json.choices[0];
  return { message: normalizeMessage(c.message), usage: json.usage || null, model: json.model || model, finish: c.finish_reason };
}

export async function listModels(fetchImpl, { baseUrl, apiKey }) {
  if (!root(baseUrl)) throw new Error('请先填写接口地址');
  const json = await request(fetchImpl, root(baseUrl) + '/models', { apiKey, timeoutMs: 20000 });
  const arr = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
  return arr.map(m => (typeof m === 'string' ? m : m.id || m.name || m.model)).filter(Boolean).sort();
}

// 连通性 + 函数调用能力测试：要求模型调用一个工具；不支持工具的模型无法驱动本软件的 AI 助手
export async function testConnection(fetchImpl, opts) {
  const t0 = Date.now();
  const tools = [{ type: 'function', function: { name: 'report_element', description: '报告一个元素符号', parameters: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] } } }];
  const r = await chat(fetchImpl, { ...opts, maxTokens: 256, timeoutMs: 60000, tools,
    messages: [{ role: 'system', content: '你是测试助手。必须调用工具 report_element 回答。' }, { role: 'user', content: '原子序数为 26 的元素是什么？请调用 report_element。' }] });
  const call = r.message.tool_calls?.[0];
  let args = null; try { args = JSON.parse(call?.function?.arguments || 'null'); } catch { /* */ }
  return { ok: true, model: r.model, ms: Date.now() - t0, toolCalling: !!call, toolArgs: args, text: r.message.content || '' };
}
