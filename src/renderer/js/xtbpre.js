// GFN2-xTB 预优化：新建结构 / 新建计算前把初始结构快速优化一下，减少 DFT 优化不收敛。
// 运行位置：本机（设置 → 本机程序 → xtb）或超算登录节点（用集群配置里的 xTB 加载命令，几十秒到几分钟，结束后删除临时目录）。
// 过渡态初猜 / 金属配位体系可保持指定的原子间距离（xTB $constrain）。
import { state, api, server, profileOf } from './state.js';
import { mergeProfile } from './calc.js';
import { xtbPreoptJob, readPreoptResult } from '../../core/xtb.js';

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const MAX_CLUSTER_ATOMS = 400;

// 'local' | 'cluster' | null（都不可用）
export function preoptWhere() {
  const pref = state.settings?.local?.xtbWhere || 'auto';
  const local = !!state.settings?.local?.xtb, cluster = !!state.serverId && !!server();
  if (pref === 'local') return local ? 'local' : null;
  if (pref === 'cluster') return cluster ? 'cluster' : null;
  return local ? 'local' : cluster ? 'cluster' : null;
}
export const preoptWhereLabel = (w = preoptWhere()) => (w === 'local' ? '本机 xtb' : w === 'cluster' ? `超算 ${server()?.name || server()?.host || ''} 的登录节点` : '未配置');

// structure：分子；pairs：[{ i, j }] 保持距离的原子对（0 起）；返回 readPreoptResult 的结果 + { where }
export async function xtbPreopt(structure, { charge = structure.charge || 0, uhf = null, pairs = [], solvent = '', onStep = null } = {}) {
  const where = preoptWhere();
  if (!where) throw new Error('还不能运行 xTB：请在“设置 → 本机程序”里选择本机的 xtb，或先添加超算（超算上没有 xTB 时可一键安装）');
  const mult = structure.multiplicity || null;
  const job = xtbPreoptJob(structure, { charge, uhf: uhf ?? (mult ? mult - 1 : null), pairs, solvent, nproc: 4 });
  onStep?.(`GFN2-xTB 预优化（${preoptWhereLabel(where)}${job.constrained ? `，保持 ${job.constrained} 个距离` : ''}）…`);
  let out, xyz;
  if (where === 'local') ({ out, xyz } = await api.local.xtb({ files: job.files, args: job.args }));
  else ({ out, xyz } = await runOnCluster(job, structure.atoms.length));
  const r = readPreoptResult(structure, out, xyz);
  return { ...r, where, constrained: job.constrained, uhf: job.uhf };
}

async function runOnCluster(job, nAtoms) {
  if (nAtoms > MAX_CLUSTER_ATOMS) throw new Error(`原子数 ${nAtoms} 超过 ${MAX_CLUSTER_ATOMS}，不适合在登录节点上运行：请用“新建计算 → xTB 结构优化”提交到队列`);
  const sid = state.serverId;
  const { ensureConnected } = await import('./remote.js');
  if (!(await ensureConnected(sid))) throw new Error('没有连接超算');
  const p = mergeProfile(profileOf(sid));
  const mk = await api.ssh.exec(sid, 'd=$(mktemp -d "$HOME/.qforge_xtb_XXXXXX") && echo "QF_DIR=$d"', { timeout: 30000 });
  const dir = (mk.stdout.match(/QF_DIR=(\S+)/) || [])[1];
  if (!dir) throw new Error('无法在超算上创建临时目录：' + (mk.stderr || mk.stdout).trim().slice(0, 200));
  try {
    for (const [n, t] of Object.entries(job.files)) await api.ssh.write(sid, `${dir}/${n}`, t);
    const run = (load, exe) => {
      const env = [load, 'export OMP_NUM_THREADS=4,1 OMP_STACKSIZE=1G MKL_NUM_THREADS=4', 'ulimit -s unlimited 2>/dev/null || true'].filter(Boolean).join('; ');
      return api.ssh.exec(sid, `cd ${shq(dir)} && { ${env}; } >/dev/null 2>&1; ${exe || 'xtb'} ${job.args.map(shq).join(' ')} > xtb.out 2>&1; echo "QF_CODE=$?"`, { timeout: 15 * 60000 });
    };
    let r = await run(p.modules.xtb, p.exe.xtb);
    if (/QF_CODE=127/.test(r.stdout)) {
      // 加载命令找不到 xtb：看看安装目录 / 主目录里有没有装好的，有就写进集群配置后重试
      const { detectTools, adoptInstalled } = await import('./clustertools.js');
      const d = await detectTools(sid, { quiet: true }).catch(() => null);
      const patch = d ? await adoptInstalled(sid, d).catch(() => null) : null;
      if (patch?.tools.includes('xtb')) r = await run(patch.modules.xtb, 'xtb');
    }
    if (/QF_CODE=127/.test(r.stdout)) throw new Error('超算上找不到 xtb：请在“设置 → 集群配置 → xTB 加载”里填写 module load 命令，或在远程面板目录右键“安装 xTB / CREST”');
    const read = async (n, tail = false) => { try { return (await api.ssh.read(sid, `${dir}/${n}`, { maxBytes: 3 * 1048576, tail })).text; } catch { return null; } };
    return { out: await read('xtb.out', true), xyz: await read('xtbopt.xyz') };
  } finally {
    api.ssh.exec(sid, `rm -rf -- ${shq(dir)}`, { timeout: 30000 }).catch(() => {});
  }
}
