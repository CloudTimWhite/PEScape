// AI 接口地址的判断：本机 / 内网 / 公网、密钥按服务商域名分开存。主进程与界面共用。
const LOCAL = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i;
const LAN = /^(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|[a-z0-9-]+|.+\.(local|lan|internal))$/i;
const parse = (u) => { try { const x = new URL(String(u || '').trim()); return /^https?:$/.test(x.protocol) && x.hostname ? x : null; } catch { return null; } };

// { ok, reason, open }：open 表示本机或内网自建服务，可以不填密钥、可以用 http
export function checkLLMUrl(baseUrl) {
  const u = parse(baseUrl);
  if (!u) return { ok: false, open: false, reason: String(baseUrl || '').trim() ? '接口地址格式不对，应以 https:// 开头' : '还没有设置大模型接口地址（设置 → AI 模型）' };
  const local = LOCAL.test(u.hostname), lan = !local && LAN.test(u.hostname);
  if (u.protocol === 'http:' && !local && !lan) return { ok: false, open: false, reason: `接口地址 ${u.host} 用的是 http://，密钥和对话会明文传输：请改成 https://` };
  return { ok: true, open: local || lan, lan, plain: u.protocol === 'http:' && lan, host: u.host.toLowerCase() };
}
// 每个服务商（域名）各存各的密钥：换服务商时不会把旧密钥发给新服务商
export const LLM_KEY = 'llm:apiKey';
export const llmKeyName = (baseUrl) => `${LLM_KEY}@${parse(baseUrl)?.host.toLowerCase() || 'none'}`;
// 现在能不能用 AI：null 表示可以，否则返回原因。hasKey(name)：某个名称的密钥有没有保存
export function llmBlocked(llm, hasKey) {
  if (llm?.enabled === false) return 'AI 功能已关闭（设置 → AI 模型）';
  const c = checkLLMUrl(llm?.baseUrl);
  if (!c.ok) return c.reason;
  if (!c.open && !hasKey(llmKeyName(llm.baseUrl))) return `还没有设置 ${c.host} 的 API 密钥（设置 → AI 模型）`;
  return null;
}
