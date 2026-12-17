// 设置持久化：settings.json（普通配置）+ 加密的密钥（Electron safeStorage，基于系统钥匙串）
import fs from 'node:fs';
import path from 'node:path';
import { LLM_KEY, llmKeyName } from '../core/net.js';

const DEFAULTS = {
  version: 2,
  recentProjects: [],
  servers: [],            // [{id,name,host,port,username,auth:'password'|'key'|'agent',keyPath,jump:{host,port,username,auth,keyPath}|null, profile:{...}}]
  knownHosts: {},         // {"host:port": "sha256..."}
  llm: { enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', strongModel: 'deepseek-v4-pro', temperature: 0.2, maxTokens: 8192 },
  potcarSet: '',          // 赝势推荐表：'' 为内置表，'2026' 为 VASP 2026-10 的推荐
  potcarMap: {},          // 在推荐表之上逐个覆盖 POTCAR 名称
  ui: { theme: 'dark', fontSize: 13.5, autoValidate: true, confirmLevel: 'always' },
  patrol: { enabled: true, interval: 10, ai: 'off', notify: true },       // 运行中巡检（只读、只报告）；AI 解读会把日志末尾发给 AI 服务商，默认关闭
  local: { multiwfn: { mode: 'local', exe: '', threads: 0 } },            // 本机程序（Multiwfn 默认在本机运行）
};

export class Store {
  constructor(dir, safeStorage) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.secretFile = path.join(dir, 'secrets.json');
    this.safe = safeStorage;
    fs.mkdirSync(dir, { recursive: true });
    this.data = this.#load(this.file, DEFAULTS);
    this.data = deepMerge(structuredClone(DEFAULTS), this.data);
    this.secrets = this.#load(this.secretFile, {});
    this.#migrate();
  }
  #migrate() {
    // v0.0.3 及以前所有服务商共用一个密钥：归到当时使用的那个服务商名下
    if (this.secrets[LLM_KEY]) { this.secrets[llmKeyName(this.data.llm.baseUrl)] ||= this.secrets[LLM_KEY]; delete this.secrets[LLM_KEY]; this.#save(this.secretFile, this.secrets); }
    // v0.0.3 默认开启的“AI 解读巡检结果”会外发日志：升级后关闭，需要时在设置里打开
    if (this.data.version < 2) { this.data.version = 2; this.data.patrol.ai = 'off'; this.#save(this.file, this.data); }
  }
  #load(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return structuredClone(def); } }
  #save(f, obj) { const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 2)); fs.renameSync(tmp, f); }
  get() { return structuredClone(this.data); }
  set(patch) { this.data = deepMerge(this.data, patch); this.#save(this.file, this.data); return this.get(); }
  replace(key, value) { this.data[key] = value; this.#save(this.file, this.data); return this.get(); }
  canEncrypt() { try { return !!this.safe?.isEncryptionAvailable(); } catch { return false; } }
  setSecret(key, value) {
    if (value == null || value === '') { delete this.secrets[key]; this.#save(this.secretFile, this.secrets); return true; }
    if (!this.canEncrypt()) { this.memSecrets = this.memSecrets || {}; this.memSecrets[key] = value; return false; } // 仅本次运行有效
    this.secrets[key] = this.safe.encryptString(String(value)).toString('base64');
    this.#save(this.secretFile, this.secrets);
    return true;
  }
  getSecret(key) {
    if (this.memSecrets?.[key]) return this.memSecrets[key];
    const v = this.secrets[key];
    if (!v) return null;
    try { return this.safe.decryptString(Buffer.from(v, 'base64')); } catch { return null; }
  }
  secretNames() { return [...new Set([...Object.keys(this.secrets), ...Object.keys(this.memSecrets || {})])]; }
  hasSecret(key) { return !!(this.secrets[key] || this.memSecrets?.[key]); }
}

function deepMerge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b;
  const out = { ...(a && typeof a === 'object' && !Array.isArray(a) ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? deepMerge(out[k], v) : v;
  return out;
}
