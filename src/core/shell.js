// 拼进超算命令的内容：只接受安全字符或加引号。项目文件可能来自别人，里面的名称与路径一律按不可信处理。
export const TOKEN = /^[A-Za-z0-9._-]+$/;                  // 文件名、赝势名、作业号
export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// 由用户填写、需要在超算上展开 $HOME、~、$USER 的路径：只允许普通路径字符与这几个变量
export function shellPath(p, what = '路径') {
  const t = String(p || '').trim().replace(/\/+$/, '');
  if (!t || !/^(~\w*|\$\{?\w+\}?|)(\/|$)/.test(t) || /[^\w./+@:~,=%一-龥${}-]/.test(t.replace(/\$\{?\w+\}?/g, '')) || /\$(?!\{?\w)/.test(t)) throw new Error(`${what}“${t.slice(0, 80)}”含有不允许的字符：请用 / 或 ~ 或 $HOME 开头的普通路径，不要有空格、引号、分号`);
  return t;
}
// 文件名：安全字符原样，否则加引号（以 - 开头的加 ./，避免被当成选项）
export const shFile = (name) => { const t = String(name).startsWith('-') ? './' + name : String(name); return /^[\w./+-]+$/.test(t) ? t : shQuote(t); };
// 项目里保存的作业号只留下合法字符组成的（调度系统的作业号：123、123.pbs01、123[4]）
export const JOB_ID = /^[A-Za-z0-9][\w.[\]-]{0,63}$/;

// ---------- 敏感文件与本地文件名 ----------
// 私钥、登录凭据、密码库：AI 一律不能读取，也不会自动附带到对话里
export const SENSITIVE = /(^|[\\/])(\.ssh|\.gnupg|\.aws|\.kube)([\\/]|$)|(^|[\\/])(id_(rsa|dsa|ecdsa|ed25519)[^\\/]*|[^\\/]*\.(pem|ppk|key|pfx|p12|kdbx)|\.env(\.[^\\/]*)?|\.netrc|\.git-credentials|\.pgpass|secrets\.json|credentials(\.json)?)$/i;
// 超算上的文件名 → 能安全写到 Windows / Linux 本地的文件名：去掉路径分隔符、盘符冒号等，..\..\x 不会写到文件夹外面
export function safeLocalName(name) {
  const t = String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  return !t || /^\.+$/.test(t) ? '_' : /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(t) ? '_' + t : t;
}
