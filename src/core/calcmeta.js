// qf_calc.json 与 .qforge/jobs.json 可能来自别人的项目：读进来先清理，只保留类型和字符都合法的内容。
import { SAFE_NAME } from './ascii.js';
import { TOKEN, JOB_ID } from './shell.js';

const SOFTWARES = new Set(['gaussian', 'vasp', 'xtb', 'multiwfn']);
const str = (v, max = 300) => (typeof v === 'string' && v.length <= max && !/[\x00-\x1f]/.test(v) ? v : undefined);
// 输出文件名：允许通配符与一层子目录（grow/cluster.xyz），不允许 ..
const pattern = (v) => (str(v) && !v.split('/').includes('..') && !v.startsWith('/') && /^[\w./*?+-]+$/.test(v) ? v : undefined);
const fileName = (v) => (str(v) && SAFE_NAME.test(v) && !v.startsWith('-') ? v : undefined);

export function cleanMeta(raw) {
  if (!raw || typeof raw !== 'object' || !SOFTWARES.has(raw.software)) return null;
  const m = { ...raw };
  m.name = str(raw.name, 120) || raw.software;
  m.script = fileName(raw.script) || 'job.sh';
  m.mainLog = fileName(raw.mainLog) || { gaussian: 'job.log', vasp: 'OUTCAR', xtb: 'xtb.out', multiwfn: 'multiwfn.out' }[raw.software];
  if ('input' in raw) m.input = fileName(raw.input);
  m.outputs = (Array.isArray(raw.outputs) ? raw.outputs : []).map(pattern).filter(Boolean);
  if ('needs' in raw) m.needs = (Array.isArray(raw.needs) ? raw.needs : []).map(x => str(x)).filter(Boolean);
  m.remoteDir = str(raw.remoteDir, 1000);
  m.charge = Number.isInteger(raw.charge) && Math.abs(raw.charge) < 100 ? raw.charge : 0;
  if (raw.potcar) m.potcar = { order: (raw.potcar.order || []).filter(e => /^[A-Z][a-z]?$/.test(e)), names: (raw.potcar.names || []).filter(n => TOKEN.test(n)) };   // 拼接命令总是提交时重新生成，不读文件里的
  return m;
}
export function cleanJobs(list) {
  return (Array.isArray(list) ? list : []).filter(j => j && typeof j === 'object' && JOB_ID.test(String(j.id)) && str(j.remoteDir, 1000))
    .map(j => ({ ...j, id: String(j.id), mainLog: fileName(j.mainLog) || 'job.log', outputs: (Array.isArray(j.outputs) ? j.outputs : []).map(pattern).filter(Boolean), script: fileName(j.script) || 'job.sh' }));
}
