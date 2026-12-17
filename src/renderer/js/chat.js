// AI 助手（Cursor 式）：对话 + 工具调用（读文件、生成四种软件的输入、写文件需确认、提交需确认、读远程日志、诊断）
import { h, $, icon, md, esc, basename, dirname, joinPath, relPath, debounce } from './dom.js';
import { state, api, emit, on, server, profileOf, log, potcarMap } from './state.js';
import { toast, confirmDialog, promptDialog } from './ui.js';
import { activeTab, openFile, confirmDiff, languageFor, getEditor, setText, runValidation, markSaved, reviewChange } from './editor.js';
import { rewriteStructureFile, canRewrite } from '../../core/inputedit.js';
import { listProjectFiles, refresh as refreshExplorer, expand } from './explorer.js';
import { isConnected, ensureConnected } from './remote.js';
import { submitDir, refreshJobs, remoteDirFor, submitRoot } from './jobs.js';
import { multiwfnLocal, runMultiwfnLocal } from './localrun.js';
import { prepareCalc, transformStructure, mergeProfile, SOFTWARE } from './calc.js';
import { parseStructure, formula, latticeParams, electronCount, closeContacts, elementCounts, writeXYZ } from '../../core/structure.js';
import { Z } from '../../core/elements.js';
import { guessSpin } from '../../core/spin.js';
import { systemOf, systemLabel } from '../../core/system.js';
import { SENSITIVE } from '../../core/shell.js';
import { analyzeFile, detectKind } from '../../core/analyze.js';
import { validateGaussianInput, JOB_TYPES, COMMON_METHODS } from '../../core/gaussian.js';
import { validateVaspInputs, TASKS } from '../../core/vasp.js';
import { XTB_MODES } from '../../core/xtb.js';
import { RECIPES } from '../../core/multiwfn.js';
import { buildMolecule, buildCrystal, buildSlab, buildComplex, saveStructure, describe, defaultName, BUILD_TOOL_DEFS } from './build.js';
import { applyEdits, EDIT_OPS_DOC } from '../../core/molecule.js';
import { VASP_FUNCTIONAL_HELP, VASP_IVDW } from '../../core/catalog.js';
import { dangersIn } from '../../core/ascii.js';
import { MATERIALS } from '../../core/crystal.js';
import { miniViewer } from './viewer.js';

let history = [];
let busy = false, stopFlag = false, currentReq = null;
let mode = 'fast';
const proposals = new Map(); let propSeq = 0;
const MAX_ROUNDS = 12;
const clip = (s, n = 7000) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + `\n…（已截断，共 ${s.length} 字符）` : s; };
const headTail = (s, n = 2500) => (s.length > 2 * n ? s.slice(0, n) + `\n\n…（中间省略 ${s.length - 2 * n} 字符）…\n\n` + s.slice(-n) : s);

// 当前打开的文件默认随消息附带片段；在对话框上方的标签上点 × 可以不附带，私钥类文件从不附带
const detached = new Set();
const attachOk = (t) => !SENSITIVE.test(t.path || t.title) && !detached.has(t.id);

// ---------- 系统提示 ----------
function systemPrompt() {
  const srv = server(); const p = mergeProfile(profileOf());
  const t = activeTab();
  let ctx = `项目文件夹：${state.root || '（未打开）'}\n`;
  ctx += srv ? `当前超算：${srv.name || srv.host}（${isConnected() ? '已连接' : '未连接'}），调度系统 ${p.scheduler}，默认分区 ${p.partition || '默认'}，每节点 ${p.coresPerNode} 核 / ${p.memPerNodeGB} GB，默认提交目录 ${submitRoot(p)}\n` : '当前超算：未配置\n';
  if (t && attachOk(t)) {
    const text = t.model.getValue();
    ctx += `\n用户正在查看：${t.remote ? '远程文件 remote:' + t.path : relPath(state.root, t.path)}（类型 ${t.fileKind}${t.dirty ? '，有未保存修改' : ''}）\n`;
    if (!/^POTCAR/i.test(t.title)) ctx += '```\n' + headTail(text, t.kind === 'result' ? 2000 : 3000) + '\n```\n';
    const ed = getEditor(); const sel = ed?.getSelection();
    if (sel && !sel.isEmpty() && ed.getModel() === t.model) ctx += `\n用户选中的内容（第 ${sel.startLineNumber}-${sel.endLineNumber} 行）：\n\`\`\`\n${clip(t.model.getValueInRange(sel), 3000)}\n\`\`\`\n`;
    if (state.problems?.length) ctx += `\n该文件当前校验结果：\n${state.problems.slice(0, 12).map(i => `- [${i.level}] ${i.msg}`).join('\n')}\n`;
  }
  const running = state.jobs.filter(j => ['queued', 'running'].includes(j.state)).slice(0, 8);
  if (running.length) ctx += `\n进行中的作业：${running.map(j => `${j.id} ${j.name} ${j.state}`).join('；')}\n`;
  return `你是化境 PEScape 内置的计算化学 AI 助手，帮助科研人员用 Gaussian 16、VASP、xTB/CREST、Multiwfn 完成计算：建模、生成输入、提交到超算、读取结果、诊断报错、建议下一步。

工作规则：
1. 需要生成计算输入时，必须调用 make_gaussian_input / make_vasp_inputs / make_xtb_job / make_multiwfn_job。它们会生成格式正确的输入和作业脚本并自动校验。不要自己手写整份输入文件。
2. 工具返回后，用几句话说明关键参数的选择理由（方法/基组、电荷与多重度、k 点、ENCUT、溶剂等），列出校验警告，提醒用户核对；然后调用 write_files 把方案写入项目（界面会让用户确认）。
3. 修改已有文件用 edit_file（给出完整的新内容；界面会显示对比让用户确认）。
4. 只有用户明确要求提交时才调用 submit_job；提交前文件必须已写入项目。
5. 不知道文件内容时先用 list_files / read_file / structure_info / remote_read 查看，不要猜测。读取远程日志优先用 tail。超算上只能直接读本项目的作业目录，其他位置会先请用户允许，不要为了试探而读取无关目录；私钥、凭据类文件一律不读。
6. 用户没有结构文件时，先建模再生成输入：分子用 build_molecule（优先给准确的 SMILES，注意电荷与立体化学）；晶体用 build_crystal（材料库没有的化合物给 lattice + basis 全部原子分数坐标）；表面/吸附用 build_surface（用户给 Å 尺寸时用 target_size / target_c；掺杂 / 元素替换用 dopant_element、dopant_host、dopant_count，吸附在掺杂原子上 site 设为 "dopant"）；两个或更多反应物、金属离子 + 分子、水合离子用 build_complex（例如“咖啡因与 Ce4+ 反应”必须同时包含两者，并说明选择的反应位点）；修改已有结构用 edit_structure（表面掺杂用 dope，把吸附分子移到某原子上方用 place_on，不必先查原子序号）。多组分 / 金属配位 / 显式溶剂体系建好后，先用 preoptimize_structure 做 GFN2-xTB 预优化（过渡态初猜用 keep_pairs 保持反应距离），再用预优化后的文件生成 DFT 输入。保存后再把 structure_path 指向该文件调用 make_*。只有 SMILES 无法描述的体系（金属配合物、过渡态猜测、团簇）才直接写 XYZ，并提醒用户先用 xTB 预优化。
7. POTCAR 受 VASP 许可保护：绝不读取、索取或输出 POTCAR 内容；软件会在超算上自动拼接。
8. 涉及具体数值（如 U 值、实验数据、文献结论）时，若无可靠依据就说明需要用户查证，不要编造。
9. 建模细节：吸附分子会自动让配位原子（羰基/自由基 O、sp² N、CO 的 C）朝下，可用 orient 改为 flat / upright；板层放在晶胞底部、真空在上方；表面默认 4 层、3×3、真空 15 Å、固定底两层；过渡态搜索先用 build_complex(ts=true) 搭反应前复合物，再建议 xTB 约束扫描 → Gaussian Opt=(TS,CalcFC,NoEigenTest) + Freq → IRC；晶格常数为实验值，正式计算前建议先做体相晶格弛豫。
10. 推荐的常见流程：CREST 构象搜索 → xTB 预优化 → Gaussian DFT 优化+频率 → 单点/激发态 → Multiwfn 分析；表面体系：体相弛豫 → 切表面加真空 → 固定底层弛豫（relax-fixcell，偶极修正）→ 吸附能 → 自洽后 DOS/能带；AIMD 用 Γ 点、含 H 步长 ≤ 0.5 fs。
11. 软件已自动处理：展宽、k 点间距、自旋与初始磁矩、色散是否有参数、能带路径、POTCAR 顺序与 NELECT。除非用户明确要求，不要用 extra_tags 覆盖它们；校验结果里的 error 要先解决或向用户说明。含过渡金属的分子，多重度要请用户从候选自旋态里确认。
12. 写进输入文件和作业脚本的内容只用英文/ASCII（标题、注释、文件名、文件夹名、作业名都不要用中文），超算上的程序和调度系统不一定能处理中文。
13. 当前集群的调度系统是 ${p.scheduler}${p.scheduler === 'lsf' ? '（LSF：脚本用 #BSUB 指令，提交命令是 bsub < job.sh，查询用 bjobs）' : p.scheduler === 'pbs' ? '（PBS：#PBS 指令，qsub 提交）' : p.scheduler === 'slurm' ? '（Slurm：#SBATCH 指令，sbatch 提交）' : ''}；不要写其他调度系统的指令。
14. edit_file / edit_structure 修改用户打开的文件时，改动会在编辑器里以红绿对比显示，用户点“接受”才会写入；修改结构文件时不要另存，除非用户要求（gjf 会保留路由行，只换坐标与电荷多重度）。
15. 使用中文回答，简洁专业，使用 Markdown；路径一律用相对项目根目录的写法。

当前环境：
${ctx}`;
}

// ---------- 工具定义 ----------
const S = (type, description, extra = {}) => ({ type, description, ...extra });
const TOOLS = [
  ['list_files', '列出项目中的文件（相对路径、大小）', { path: S('string', '相对项目根目录的子目录，默认根目录'), depth: S('integer', '递归深度，默认 3') }],
  ['read_file', '读取项目内文本文件。大文件可用 tail 只读末尾', { path: S('string', '相对路径'), tail: S('boolean', '只读末尾'), max_chars: S('integer', '最多字符数，默认 6000') }, ['path']],
  ['structure_info', '读取结构文件（xyz/gjf/POSCAR/CONTCAR/cif/Gaussian log）并返回化学式、原子数、电子数、默认多重度、晶胞、是否表面、近距离接触', { path: S('string', '相对路径') }, ['path']],
  ['edit_structure', '编辑项目中的结构文件（原子序号从 1 开始），保存前请用户确认。' + EDIT_OPS_DOC, {
    path: S('string', '结构文件（相对路径）'), ops: S('array', '编辑操作列表', { items: { type: 'object' } }), save_as: S('string', '另存为（默认覆盖原文件）') }, ['path', 'ops']],
  ['preoptimize_structure', '用 GFN2-xTB 预优化项目中的分子结构（本机 xtb 或超算登录节点，几十秒到几分钟），结果另存为 *_xtbopt.xyz（用户确认）。DFT 优化前、尤其是多组分 / 配位体系建议先做；过渡态初猜用 keep_pairs 保持反应位点距离', {
    path: S('string', '结构文件（相对路径，xyz / gjf / log 等）'), charge: S('integer', '总电荷（默认取文件中的值）'), multiplicity: S('integer', '多重度（默认取文件中的值）'),
    keep_pairs: S('array', '需要保持距离的原子对（从 1 开始），如 [[1,5],[2,8]]', { items: { type: 'array', items: { type: 'integer' } } }), solvent: S('string', 'ALPB 隐式溶剂，如 water；带电体系建议加'), save_as: S('string', '保存路径，默认 原文件名_xtbopt.xyz') }],
  ['make_gaussian_input', '生成 Gaussian 16 计算方案（输入文件 + 作业脚本），返回 proposal_id 与文件内容，尚未写入', {
    structure_path: S('string', '项目中的结构文件'), structure_xyz: S('string', '没有结构文件时，直接给 XYZ 格式坐标（第一行原子数）'),
    job: S('string', '任务类型', { enum: Object.keys(JOB_TYPES) }), method: S('string', `泛函/方法，如 ${COMMON_METHODS.join('、')}；开壳层可写 UB3LYP`), basis: S('string', '基组，如 def2SVP、def2TZVP、6-31G(d)'),
    dispersion: S('string', 'GD3BJ / GD3 / none'), solvent: S('string', 'SMD 溶剂名，如 Water；留空为气相'), charge: S('integer', '总电荷'), multiplicity: S('integer', '自旋多重度；不填自动。含过渡金属时返回候选自旋态，先向用户确认再写入'),
    nproc: S('integer', '核数'), mem: S('string', '内存，如 32GB'), extra_route: S('string', '附加关键词'), extra_sections: S('string', '附加输入段（ModRedundant 等；重元素基组不用自己写）'),
    heavy_ecp: S('string', '基组不覆盖的重元素（如 def2 不含的 Ce–Lu、Pople 基组不含的过渡金属）自动改 GenECP 时用的方案：sdd（默认）、lanl2dz、def2（联网下载 def2-ECP）、stuttgart-rsc、ln-large（镧系 4f 进核大核，不能用于 4f 电子数变化的氧化还原）', { enum: ['sdd', 'lanl2dz', 'def2', 'stuttgart-rsc', 'ln-large'] }),
    ln_valence: S('integer', 'heavy_ecp=ln-large 时镧系的价态（2/3/4，默认 3）'),
    name: S('string', '计算名称'), folder: S('string', '保存文件夹（相对项目根目录）') }],
  ['make_vasp_inputs', '生成 VASP 计算方案（INCAR/KPOINTS/POSCAR/作业脚本；POTCAR 在超算上拼接），可同时做结构处理', {
    structure_path: S('string', '项目中的结构文件（POSCAR/CONTCAR/cif/xyz）'), task: S('string', '任务', { enum: Object.keys(TASKS) }),
    gga: S('string', '泛函：' + VASP_FUNCTIONAL_HELP() + '（杂化与非局域 vdW 会自动写好整组标签）'), ivdw: S('integer', VASP_IVDW.map(([k, l]) => `${k}(${l})`).join(' / ')), encut: S('number', 'ENCUT（eV），不填自动'), kspacing: S('number', 'k 点间距 1/Å，不填时自动（金属 0.2，化合物 0.25，DOS 0.15）'),
    ispin: S('string', 'auto / 1 / 2'), ldau: S('object', 'DFT+U，如 {"Fe":5.3}'), dipole: S('string', 'auto / on / off'), ediffg: S('number', '默认 -0.02'),
    supercell: S('array', '扩胞 [a,b,c]', { items: { type: 'integer' } }), vacuum: S('number', '设置 c 方向真空层厚度（Å）'), fix_layers: S('integer', '固定底部层数'),
    adsorbate_path: S('string', '吸附分子结构文件'), adsorbate_xyz: S('string', '吸附分子 XYZ 坐标'), height: S('number', '吸附高度 Å，默认 2.0'), box: S('number', '分子放入立方盒子的边长'),
    aimd_temperature: S('number', 'AIMD 温度 K'), aimd_ps: S('number', 'AIMD 总时长 ps（给了它就不用给步数，软件按步长换算）'), aimd_steps: S('integer', 'AIMD 步数'), aimd_potim: S('number', 'AIMD 步长 fs'), thermostat: S('string', 'nose / andersen / langevin'),
    band_path: S('string', '不填时按晶胞自动识别；可选 fcc / bcc / sc / hex / hex2d'), chgcar_from: S('string', 'DOS/能带：超算上静态自洽的目录（复制 CHGCAR；杂化泛函复制 WAVECAR）'), nodes: S('integer', '节点数'), ncore: S('integer', 'NCORE'),
    extra_tags: S('object', '其他 INCAR 标签，如 {"NELM":200}'), name: S('string', '计算名称'), folder: S('string', '保存文件夹') }, ['structure_path']],
  ['make_xtb_job', '生成 xTB / CREST 计算方案', {
    structure_path: S('string', '结构文件'), structure_xyz: S('string', 'XYZ 坐标'), mode: S('string', '任务', { enum: Object.keys(XTB_MODES) }), gfn: S('string', '2 / 1 / 0 / ff'),
    charge: S('integer', '电荷'), uhf: S('integer', '未成对电子数'), solvent: S('string', 'ALPB 溶剂名，如 water、toluene'), opt_level: S('string', 'crude…normal…tight…extreme'),
    ewin: S('number', 'CREST 能量窗口 kcal/mol'), md_temp: S('number', 'MD 温度 K'), md_time: S('number', 'MD 时长 ps'), nproc: S('integer', '线程数'), name: S('string', '名称'), folder: S('string', '保存文件夹'),
    qcg_solvent: S('string', 'mode=crest_qcg 时的溶剂分子（中文名，如 水、甲醇、乙腈），结构文件为溶质'), nsolv: S('integer', 'crest_qcg 加入的溶剂分子数'), qcg_ensemble: S('boolean', 'crest_qcg 生长后做团簇系综采样') }],
  ['make_multiwfn_job', '生成 Multiwfn 波函数分析作业。通常放在某个 Gaussian 计算目录的子目录中，读取其 .fchk', {
    recipe: S('string', '分析', { enum: Object.keys(RECIPES) }), gaussian_calc_dir: S('string', '项目中的 Gaussian 计算目录（含 qf_calc.json）'),
    wavefunction: S('string', '或直接给波函数文件名/远程路径'), custom_seq: S('array', '自定义菜单输入序列', { items: { type: 'string' } }), nproc: S('integer', '线程数'), folder: S('string', '保存文件夹') }, ['recipe']],
  ['write_files', '把方案（proposal_id）或给定文件写入项目文件夹。界面会请用户确认。输入文件（.gjf / INCAR 等）会先过检查规则库，有错误时返回 errors，请修正后再写', { proposal_id: S('string', 'make_* 返回的 id'), folder: S('string', '目标文件夹（相对路径）'), files: S('object', '额外文件 {文件名: 内容}'), reviewed_errors: S('boolean', '仅当你确认返回的检查错误是误报时设为 true（由用户最终决定）') }],
  ['edit_file', '修改项目中（或超算上，用 remote: 前缀）的文本文件，给出完整新内容，界面会显示对比请用户确认。输入文件会先过检查规则库，新引入错误时返回 errors', { path: S('string', '相对路径，或 remote:绝对路径'), content: S('string', '完整的新内容'), reason: S('string', '修改说明'), reviewed_errors: S('boolean', '仅当你确认检查错误是误报时设为 true') }, ['path', 'content']],
  ['validate_inputs', '校验项目中某个计算文件夹或输入文件', { path: S('string', '文件或文件夹（相对路径）') }, ['path']],
  ['analyze_output', '解析计算输出（Gaussian log、OUTCAR/OSZICAR、xtb.out、crest.out、multiwfn.out），返回摘要和诊断。远程文件用 remote: 前缀加绝对路径', { path: S('string', '路径') }, ['path']],
  ['submit_job', '提交项目中的计算文件夹到当前超算（会请用户确认）', { folder: S('string', '计算文件夹（相对路径）') }, ['folder']],
  ['job_status', '刷新并返回本项目作业列表与状态', {}],
  ['remote_list', '列出超算上的目录', { path: S('string', '远程路径，默认主目录') }],
  ['remote_read', '读取超算上的文本文件（默认只读末尾）', { path: S('string', '远程绝对路径'), max_chars: S('integer', '默认 6000'), head: S('boolean', '读开头而不是末尾') }, ['path']],
  ['remote_command', '在超算上执行一条 shell 命令（每次都需要用户确认）。用于查看队列、配额、模块等', { command: S('string', '命令'), cwd: S('string', '工作目录') }, ['command']],
  ['open_in_editor', '在编辑器中为用户打开文件', { path: S('string', '相对路径，或 remote:绝对路径') }, ['path']],
].map(([name, description, props, required = []]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: props, required } } }));
TOOLS.splice(3, 0, ...BUILD_TOOL_DEFS);
export const BUILD_TOOLS = BUILD_TOOL_DEFS;
// AI 写入的输入文件先过规则库：有新引入的错误时不打扰用户，直接把错误交回给 AI 修正
async function inputPrecheck(items, reviewed) {
  const { checkable, newErrors, gateFiles } = await import('./gate.js');
  const files = {}, base = {};
  for (const it of items) if (checkable(it.name)) { files[it.name] = it.text; if (it.old != null) base[it.name] = it.old; }
  if (!Object.keys(files).length) return null;
  const errs = newErrors(files, base);
  if (!errs.length) return null;
  if (!reviewed) return { written: false, blocked_by_checks: true, message: '写入前检查发现错误，文件没有写入。请修正后重新调用；如果确认是检查规则误报，重新调用时设置 reviewed_errors=true 并向用户说明理由（会由用户最终决定）。',
    errors: errs.map(i => `[${i.rule || i.level}] ${i.file}${i.line ? ' 第 ' + i.line + ' 行' : ''}：${i.msg}${i.fix ? '（建议：' + i.fix + '）' : ''}`) };
  const g = await gateFiles(files, { action: '写入', baseline: base, title: 'AI 认为以下检查结果是误报：请确认' });
  if (!g.ok) return { written: false, message: '用户没有通过写入前检查（取消了写入）' };
  for (const it of items) if (g.files[it.name] != null) it.text = g.files[it.name];
  return null;
}
const TOOL_LABEL = { preoptimize_structure: 'xTB 预优化', build_molecule: '建立分子', build_crystal: '建立晶体', build_surface: '切表面 / 放吸附分子', build_complex: '组装多组分体系', edit_structure: '编辑结构', list_files: '列出文件', read_file: '读取文件', structure_info: '分析结构', make_gaussian_input: '生成 Gaussian 输入', make_vasp_inputs: '生成 VASP 输入',
  make_xtb_job: '生成 xTB/CREST 作业', make_multiwfn_job: '生成 Multiwfn 分析', write_files: '写入文件', edit_file: '修改文件', validate_inputs: '校验输入',
  analyze_output: '解析结果', submit_job: '提交作业', job_status: '查询作业', remote_list: '浏览远程目录', remote_read: '读取远程文件', remote_command: '执行远程命令', open_in_editor: '打开文件' };

// ---------- 路径 ----------
async function localPath(p) {
  if (!state.root) throw new Error('还没有打开项目文件夹');
  if (!p || p === '.' || p === '/') return state.root;
  const norm = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
  const full = /^([a-zA-Z]:|\/)/.test(norm) ? p : joinPath(state.root, ...norm.split('/').filter(Boolean));
  await api.fs.inside(state.root, full);          // 主进程按真实路径判断：..、相邻的同名前缀文件夹、符号链接、私钥类文件都会被拒绝
  return full;
}
// AI 在超算上可以直接读的位置：本项目的提交目录和作业目录。其他位置先问用户，同意后这个目录在本次运行里不再问
const allowedRemote = new Set();
async function remotePath(p, what = '读取') {
  if (!(await ensureConnected())) throw new Error('未连接超算');
  const sid = state.serverId, real = async (x) => (await api.ssh.realpath(sid, x).catch(() => null)) || x;
  const path = await real(p || '~');
  if (SENSITIVE.test(String(p)) || SENSITIVE.test(path)) throw new Error('这是私钥或凭据类文件，AI 不能读取：' + p);
  const under = (dir) => path === dir || path.startsWith(dir.replace(/\/+$/, '') + '/');
  const own = [remoteDirFor(state.root || '', mergeProfile(profileOf())), ...state.jobs.filter(j => j.server === sid).map(j => j.remoteDir)];
  let ok = [...allowedRemote].some(k => k.startsWith(sid + '|') && under(k.slice(sid.length + 1)));
  for (const d of new Set(state.root ? own : own.slice(1))) { if (ok) break; ok = under(await real(d)); }
  if (!ok) {
    const yes = await confirmCard(`AI 请求${what}超算上本项目以外的位置`, h('div', {}, h('pre', {}, path), h('div', { class: 'muted' }, '内容会发给你配置的 AI 服务商。同意后，这个位置在本次运行中不再询问')), { ok: '允许', cancel: '不允许' });
    if (!yes) throw new Error('用户不允许访问这个位置');
    allowedRemote.add(`${sid}|${path}`);
  }
  log(`AI ${what}：${path}`);
  return path;
}
const rel = (p) => relPath(state.root, p);
async function loadStructureArg(a, key = 'structure') {
  if (a[key + '_path']) { const p = await localPath(a[key + '_path']); return { s: parseStructure(basename(p), (await api.fs.read(p)).text), src: rel(p) }; }
  if (a[key + '_xyz']) return { s: parseStructure('ai.xyz', a[key + '_xyz']), src: 'AI 给出的初始坐标', ai: true };
  const t = activeTab();
  if (key === 'structure' && t && ['xyz', 'gjf', 'poscar', 'cif', 'gaussian-log'].includes(t.fileKind)) return { s: parseStructure(t.title, t.model.getValue()), src: t.remote ? t.path : rel(t.path) };
  throw new Error('请提供 structure_path（项目中的结构文件）或 structure_xyz');
}
function proposalResult(r, folder, extra = {}) {
  const id = 'p' + (++propSeq);
  proposals.set(id, { files: r.files, folder, meta: r.meta, issues: r.issues });
  return { proposal_id: id, folder, files: Object.fromEntries(Object.entries(r.files).filter(([n]) => n !== 'qf_calc.json').map(([n, t]) => [n, clip(t, 4000)])),
    issues: r.issues.map(i => `[${i.level}] ${i.file ? i.file + '：' : ''}${i.msg}${i.fix ? '（建议：' + i.fix + '）' : ''}`), ...extra, note: '尚未写入。确认参数后调用 write_files({proposal_id}) 写入项目。' };
}

// ---------- 工具实现 ----------
const IMPL = {
  async list_files(a) {
    const dir = await localPath(a.path || '');
    const files = await listProjectFiles({ dir, depth: a.depth || 3, max: 300 });
    return { root: state.root, files: files.map(f => (f.type === 'dir' ? f.rel : `${f.rel}  (${f.size} B)`)) };
  },
  async read_file(a) {
    if (/(^|\/)POTCAR/i.test(a.path)) throw new Error('POTCAR 受 VASP 许可保护，不能读取');
    const p = await localPath(a.path); const n = a.max_chars || 6000;
    const r = await api.fs.read(p, { maxBytes: Math.max(n * 3, 20000), tail: !!a.tail });
    if (r.binary) return { error: '二进制文件，无法读取' };
    return { path: rel(p), size: r.size, truncated: r.truncated || r.text.length > n, content: a.tail ? r.text.slice(-n) : r.text.slice(0, n) };
  },
  async structure_info(a) {
    const { s, src } = await loadStructureArg({ structure_path: a.path });
    const ne = electronCount(s, s.charge || 0), spin = guessSpin(s, s.charge || 0);
    const out = { source: src, formula: formula(s), natoms: s.atoms.length, elements: elementCounts(s).cnt, electrons_neutral: electronCount(s, 0), charge_in_file: s.charge ?? null, multiplicity_in_file: s.multiplicity ?? null, default_multiplicity: spin.multiplicity, ...(spin.note ? { spin_note: spin.note } : {}), ...(spin.options.length ? { spin_candidates: spin.options } : {}), electrons: ne };
    if (s.lattice) { const lp = latticeParams(s.lattice); out.lattice = Object.fromEntries(Object.entries(lp).map(([k, v]) => [k, +v.toFixed(4)])); const sys = systemOf(s); out.system = systemLabel(sys); out.is_slab = sys.slab; if (sys.vacuum.some(Boolean)) out.vacuum = sys.gaps.map(g => +g.toFixed(2)); out.fixed_atoms = s.atoms.filter(x => x.fix?.some(Boolean)).length; }
    const cc = closeContacts(s); if (cc.length) out.close_contacts = cc.slice(0, 10);
    if (s.atoms.length <= 40) out.coordinates = s.atoms.map((x, i) => `${i + 1} ${x.el} ${x.x.toFixed(4)} ${x.y.toFixed(4)} ${x.z.toFixed(4)}`);
    return out;
  },
  async build_molecule(a) {
    const r = await buildMolecule({ smiles: a.smiles || null, name: a.name || null, xyz: a.xyz || null });
    return confirmStructure(r, a.save_as || 'structures/' + defaultName(r.structure));
  },
  async build_crystal(a) {
    const r = buildCrystal({ material: a.material || null, prototype: a.prototype || null, elements: a.elements || null, a: a.a ?? null, c: a.c ?? null, u: a.u ?? null, x: a.x ?? null, h: a.h ?? null, primitive: !!a.primitive, supercell: a.supercell || null, lattice: a.lattice || null, basis: a.basis || null, title: a.material || null });
    if (a.notes) r.info = a.notes;
    return confirmStructure(r, a.save_as || `structures/${(a.material || r.structure.atoms.map(x => x.el).filter((e, i, arr) => arr.indexOf(e) === i).join(''))}_bulk.vasp`);
  },
  async build_surface(a) {
    const pickTermination = async (x, bulk) => {
      if (x.termination == null || x.termination === '') return 0;
      if (x.termination !== 'symmetric') return +x.termination || 0;
      const { surfaceTerminations } = await import('../../core/crystal.js');
      try { const t = surfaceTerminations({ material: bulk ? null : x.material, bulk, miller: x.miller || [1, 1, 1], layers: x.layers || 4 }); return (t.find(o => o.symmetric) || t[0] || { termination: 0 }).termination; } catch { return 0; }
    };
    let bulkStructure = null;
    if (a.bulk_path) { const p = await localPath(a.bulk_path); bulkStructure = parseStructure(basename(p), (await api.fs.read(p)).text); }
    const ads = a.adsorbate_smiles ? { smiles: a.adsorbate_smiles } : a.adsorbate_name ? { name: a.adsorbate_name } : null;
    const r = await buildSlab({ material: bulkStructure ? null : a.material, bulkStructure, miller: a.miller || [1, 1, 1], layers: a.layers || 4, size: a.size || [3, 3], targetSize: a.target_size || null, targetC: a.target_c || null,
      vacuum: a.vacuum ?? 15, fixLayers: a.fix_layers ?? 2, adsorbate: ads, site: a.site || 'top', height: a.height ?? 2.0, orient: a.orient || null, anchor: 'auto', termination: await pickTermination(a, bulkStructure),
      dopant: a.dopant_element ? { element: a.dopant_element, host: a.dopant_host || null, count: a.dopant_count || 1 } : null });
    if (a.notes) r.info = (r.info ? r.info + '；' : '') + a.notes;
    const tag = `${a.material || 'slab'}${(a.miller || [1, 1, 1]).join('')}${a.dopant_element ? '_' + a.dopant_element + 'doped' : ''}${ads ? '_' + (a.adsorbate_name || 'ads').replace(/[^\w]/g, '') + '_' + (a.site === 'dopant' ? 'on' + a.dopant_element : a.site || 'top') : ''}`;
    return confirmStructure(r, a.save_as || `structures/${tag}.vasp`);
  },
  async build_complex(a) {
    const comps = (a.components || []).map(c => (typeof c === 'string' ? { name: c } : c));
    const r = await buildComplex({ components: comps, mode: a.mode || 'complex', ts: !!a.ts, distance: a.distance || null }, (t) => setStatus?.(t));
    if (a.notes) r.info = (r.info ? r.info + '；' : '') + a.notes;
    return confirmStructure(r, a.save_as || 'structures/' + defaultName(r.structure));
  },
  async preoptimize_structure(a) {
    const p = await localPath(a.path);
    const s0 = parseStructure(basename(p), (await api.fs.read(p)).text);
    const { xtbPreopt } = await import('./xtbpre.js');
    const q = a.charge ?? s0.charge ?? 0, mult = a.multiplicity ?? s0.multiplicity ?? null;
    const r = await xtbPreopt(Object.assign(s0, { charge: q, multiplicity: mult }), { charge: q, solvent: a.solvent || '', pairs: (a.keep_pairs || []).map(([i, j]) => ({ i: i - 1, j: j - 1 })), onStep: (t) => setStatus?.(t) });
    const res = { structure: r.structure, source: `${rel(p)} → GFN2-xTB 预优化（${r.where === 'local' ? '本机' : '超算登录节点'}）`, info: `E = ${r.energy} Eh，原子平均移动 ${r.rmsd.toFixed(2)} Å${r.constrained ? `，保持 ${r.constrained} 个距离` : ''}`, warnings: r.converged ? [] : ['xTB 优化未完全收敛'] };
    const out = await confirmStructure(res, a.save_as || rel(p).replace(/\.[^./]+$/, '') + '_xtbopt.xyz');
    return { ...out, energy_Eh: r.energy, rmsd_A: +r.rmsd.toFixed(3), converged: r.converged, where: r.where };
  },
  async edit_structure(a) {
    const p = await localPath(a.path);
    const open0 = state.tabs.find(t => !t.remote && t.path === p);
    const text0 = open0 ? open0.model.getValue() : (await api.fs.read(p)).text;
    const s0 = parseStructure(basename(p), text0);
    const r = applyEdits(s0, a.ops || []);
    // 原地修改：按原格式写回（gjf 只换坐标段与电荷多重度），在编辑器里以红绿对比请用户确认
    if ((!a.save_as || a.save_as === rel(p)) && canRewrite(basename(p), text0)) {
      const q = (a.ops || []).find(o => o.op === 'set_charge')?.value, mu = (a.ops || []).find(o => o.op === 'set_multiplicity')?.value;
      const next = rewriteStructureFile(basename(p), text0, r.structure, { charge: q ?? null, multiplicity: mu ?? null });
      const tab = open0 || await openFile(p);
      if (!tab) throw new Error('无法打开 ' + rel(p));
      const ok = await reviewChange(tab, next, { title: r.log.join('；').slice(0, 160), by: 'ai' });
      if (!ok) return { saved: false, message: '用户放弃了这次修改' };
      await api.provenance.append(state.root, { action: 'ai-edit-structure', by: 'ai', model: lastModel, file: rel(p), ops: a.ops });
      return { saved: true, path: rel(p), formula: formula(r.structure), natoms: r.structure.atoms.length, log: r.log };
    }
    const target = a.save_as || rel(p);
    return confirmStructure({ structure: r.structure, warnings: r.log.filter(x => x.startsWith('⚠')), info: r.log.filter(x => !x.startsWith('⚠')).join('；'), source: `编辑 ${rel(p)}` }, target, { before: s0 });
  },
  async make_gaussian_input(a) {
    const { s, src, ai } = await loadStructureArg(a);
    const o = { job: a.job || 'optfreq', method: a.method || 'B3LYP', basis: a.basis || 'def2SVP', dispersion: a.dispersion || 'GD3BJ', solvent: a.solvent || '', charge: a.charge ?? s.charge ?? 0,
      multiplicity: a.multiplicity || s.multiplicity || null, extraRoute: a.extra_route || '', extraSections: a.extra_sections || '', name: a.name, aiGenerated: true, source: src };
    if (a.nproc) o.nproc = a.nproc; if (a.mem) o.mem = a.mem;
    // 基组不覆盖的元素：自动改为 GenECP（默认 SDD；def2 / Stuttgart 联网下载）
    const { uncoveredElements, buildGenEcp, bseNameFor, parseGaussian94, isGenBasis } = await import('../../core/basis.js');
    const els = [...new Set(s.atoms.map(x => x.el))];
    const miss = isGenBasis(o.basis) ? [] : uncoveredElements(o.basis, els);
    const extra = {};
    if (miss.length) {
      const choice = a.heavy_ecp || 'sdd';
      let bse = null;
      if (bseNameFor(choice, o.basis)) { try { bse = parseGaussian94((await api.chem.bse({ basis: bseNameFor(choice, o.basis), elements: miss.map(e => Z(e)) })).text); } catch (e) { extra.bse_error = e.message; } }
      const g = buildGenEcp({ elements: els, lightBasis: o.basis, choice, valence: Object.fromEntries(miss.map(e => [e, a.ln_valence || 3])), bse });
      o.basis = g.keyword; o.extraSections = [o.extraSections, g.text].filter(Boolean).join('\n\n');
      extra.genecp = `${a.basis || 'def2SVP'} 不覆盖 ${miss.join('、')}：已改为 ${g.keyword}（${choice}）${g.notes.length ? '；' + g.notes.join('；') : ''}`;
    }
    const r = prepareCalc('gaussian', s, o, profileOf());
    return proposalResult(r, a.folder || r.name, { ...(ai ? { warning: '结构来自 AI 估计坐标，请先预优化或核对' } : {}), ...extra });
  },
  async make_vasp_inputs(a) {
    const { s } = await loadStructureArg(a);
    let ads = null;
    if (a.adsorbate_path || a.adsorbate_xyz) ads = (await loadStructureArg(a, 'adsorbate')).s;
    const t = transformStructure(s, { box: !s.lattice ? (a.box || 15) : null, supercell: s.lattice ? a.supercell : null, vacuum: s.lattice ? a.vacuum ?? '' : '', adsorbate: ads, height: a.height || 2.0, fixLayers: s.lattice ? a.fix_layers || 0 : 0 });
    const o = { task: a.task || 'relax-fixcell', gga: a.gga || 'PE', ivdw: a.ivdw ?? 12, kspacing: a.kspacing || null, ispin: a.ispin ? String(a.ispin) : 'auto', ediffg: a.ediffg ?? -0.02,
      dipole: a.dipole === 'on' ? true : a.dipole === 'off' ? false : 'auto', bandPath: a.band_path || 'auto', chgcarFrom: a.chgcar_from || '', aiGenerated: true, source: 'AI 助手', name: a.name, potcarMap: potcarMap(), extra: a.extra_tags || {} };
    if (a.encut) o.encut = a.encut; if (a.nodes) o.nodes = a.nodes; if (a.ncore) o.ncore = a.ncore;
    if (a.ldau && Object.keys(a.ldau).length) o.ldau = { enabled: true, U: a.ldau };
    if (o.task === 'aimd') o.aimd = { temperature: a.aimd_temperature || 300, steps: a.aimd_steps || 5000, ps: a.aimd_ps || null, potim: a.aimd_potim ?? null, thermostat: a.thermostat || 'nose' };
    const r = prepareCalc('vasp', t.structure, o, profileOf());
    r.issues = [...t.notes.map(n => ({ level: 'info', msg: '结构：' + n })), ...r.issues];
    return proposalResult(r, a.folder || r.name);
  },
  async make_xtb_job(a) {
    const { s, ai } = await loadStructureArg(a);
    const o = { mode: a.mode || 'opt', gfn: a.gfn === 'ff' ? 'ff' : +(a.gfn || 2), charge: a.charge ?? s.charge ?? 0, uhf: a.uhf ?? null, solvent: a.solvent || '', optLevel: a.opt_level || 'normal', ewin: a.ewin || 6, mdTemp: a.md_temp || 298.15, mdTime: a.md_time || 50, name: a.name, aiGenerated: true };
    if (o.mode === 'crest_qcg') {
      const { QCG_SOLVENTS, WATER_XYZ } = await import('../../core/xtb.js');
      const sv = /^(水|water|h2o)$/i.test(String(a.qcg_solvent || '水').trim()) ? '水' : String(a.qcg_solvent).trim();
      Object.assign(o, { nsolv: a.nsolv || 10, qcgEnsemble: !!a.qcg_ensemble, qcgSolventXyz: sv === '水' ? WATER_XYZ : writeXYZ((await buildMolecule({ name: sv })).structure, sv), solvent: o.solvent || QCG_SOLVENTS[sv] || '' });
    }
    if (a.nproc) o.nproc = a.nproc;
    const r = prepareCalc('xtb', s, o, profileOf());
    return proposalResult(r, a.folder || r.name, ai ? { warning: '结构来自 AI 估计坐标' } : {});
  },
  async make_multiwfn_job(a) {
    const o = { recipe: a.recipe || 'adch', aiGenerated: true };
    let folder = a.folder;
    if (a.gaussian_calc_dir) {
      const d = await localPath(a.gaussian_calc_dir);
      let meta = null; try { meta = JSON.parse((await api.fs.read(joinPath(d, 'qf_calc.json'))).text); } catch { /* */ }
      o.wavefunction = '../' + (meta?.input ? meta.input.replace(/\.(gjf|com)$/i, '.fchk') : 'job.fchk');
      folder = folder || (rel(d) ? rel(d) + '/' : '') + 'mwfn_' + o.recipe;
    } else if (a.wavefunction) o.wavefunction = a.wavefunction;
    if (a.custom_seq) o.customSeq = a.custom_seq; if (a.nproc) o.nproc = a.nproc;
    const r = prepareCalc('multiwfn', null, o, profileOf());
    return proposalResult(r, folder || 'mwfn_' + o.recipe);
  },
  async write_files(a) {
    let files = {}, folder = a.folder, meta = null;
    if (a.proposal_id) { const p = proposals.get(a.proposal_id); if (!p) throw new Error('找不到方案 ' + a.proposal_id); files = { ...p.files }; folder = folder || p.folder; meta = p.meta; }
    if (a.files) Object.assign(files, a.files);
    if (!Object.keys(files).length) throw new Error('没有要写入的文件');
    if (!folder) throw new Error('需要 folder');
    for (const n of Object.keys(files)) if (/POTCAR/i.test(n) || /[\\/]/.test(n) && n.split(/[\\/]/).includes('..')) throw new Error('不允许写入：' + n);
    files = Object.fromEntries(Object.entries(files).map(([n, t]) => [n, tagAI(n, t)]));
    const dir = await localPath(folder);
    const items = [];
    for (const [n, t] of Object.entries(files)) {
      const p = joinPath(dir, ...n.split('/')); await api.fs.inside(state.root, p);
      let old = null; try { old = (await api.fs.read(p)).text; } catch { /* 新文件 */ }
      items.push({ name: n, path: p, text: t, old });
    }
    // 写入前检查：AI 生成的输入有错误时先退回给 AI 修正；AI 确认是误报（reviewed_errors=true）时再交给用户决定
    const pre = await inputPrecheck(items, a.reviewed_errors);
    if (pre) return pre;
    const ok = await confirmCard(`写入 ${items.length} 个文件到 ${rel(dir) || '项目根目录'}/`, h('div', {}, ...items.map(it => h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', padding: '2px 0' } },
      h('span', { class: 'mono', style: { flex: 1 } }, it.name), h('span', { class: 'muted' }, it.old == null ? '新建' : it.old === it.text ? '无变化' : diffStat(it.old, it.text)),
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); confirmDiff({ title: '查看改动：' + it.name, path: rel(it.path), original: it.old, modified: it.text, language: languageFor(it.name) }); } }, '对比')))), { ok: '写入' });
    if (!ok) return { written: false, message: '用户拒绝写入' };
    for (const it of items) await api.fs.write(it.path, it.text);
    await api.provenance.append(state.root, { action: 'ai-write', by: 'ai', model: lastModel, folder: rel(dir), files: items.map(i => i.name), software: meta?.software || null });
    let p = dir; while (p.length > state.root.length) { expand(p); p = dirname(p); }
    await refreshExplorer();
    const main = items.find(i => /\.gjf$|^INCAR$|\.xyz$|mwfn_cmds/.test(i.name)) || items[0];
    await openFile(main.path);
    log(`AI 写入 ${items.length} 个文件到 ${rel(dir)}`, 'ok');
    return { written: true, folder: rel(dir), files: items.map(i => i.name) };
  },
  async edit_file(a) {
    if (/POTCAR/i.test(a.path)) throw new Error('不允许修改 POTCAR');
    if (a.path.startsWith('remote:')) {
      const rp = a.path.slice(7);
      if (!(await ensureConnected())) throw new Error('未连接超算');
      let old = null; try { old = (await api.ssh.read(state.serverId, rp, { maxBytes: 4 * 1048576 })).text; } catch { /* 新文件 */ }
      const open = state.tabs.find(t => t.remote === state.serverId && t.path === rp);
      if (open) old = open.model.getValue();
      const text = tagAI(basename(rp), a.content);
      const pre = await inputPrecheck([{ name: basename(rp), text, old }], a.reviewed_errors);
      if (pre) return pre;
      if (open) {
        const ok = await reviewChange(open, text, { title: a.reason || 'AI 修改远程文件', by: 'ai', checked: true });
        if (!ok) return { written: false, message: '用户拒绝了修改' };
      } else {
        const ok = await confirmDiff({ title: `AI 建议修改远程文件：${rp}${a.reason ? ' — ' + a.reason : ''}`, path: rp, original: old, modified: text, language: languageFor(basename(rp)) });
        if (!ok) return { written: false, message: '用户拒绝了修改' };
        await api.ssh.write(state.serverId, rp, text);
      }
      if (state.root) await api.provenance.append(state.root, { action: 'ai-edit-remote', by: 'ai', model: lastModel, file: rp, server: server()?.host, reason: a.reason || '' });
      return { written: true, path: 'remote:' + rp };
    }
    const p = await localPath(a.path);
    let old = null; try { old = (await api.fs.read(p)).text; } catch { /* */ }
    let open = state.tabs.find(t => !t.remote && t.path === p);
    if (open) old = open.model.getValue();
    const text = tagAI(basename(p), a.content);
    const pre = await inputPrecheck([{ name: basename(p), text, old }], a.reviewed_errors);
    if (pre) return pre;
    // 已有文件：像 Cursor 一样在编辑器里显示红绿对比，接受后保存；新文件：弹窗确认
    if (old != null && !open) open = await openFile(p);
    if (open) {
      const ok = await reviewChange(open, text, { title: a.reason || 'AI 修改', by: 'ai', checked: true });
      if (!ok) return { written: false, message: '用户拒绝了修改' };
      runValidation(open);
    } else {
      const ok = await confirmDiff({ title: `AI 建议修改：${rel(p)}${a.reason ? ' — ' + a.reason : ''}`, path: rel(p), original: old, modified: text, language: languageFor(basename(p)) });
      if (!ok) return { written: false, message: '用户拒绝了修改' };
      await api.fs.write(p, text);
    }
    await api.provenance.append(state.root, { action: 'ai-edit', by: 'ai', model: lastModel, file: rel(p), reason: a.reason || '' });
    if (!open) await openFile(p);
    return { written: true, path: rel(p) };
  },
  async validate_inputs(a) {
    const p = await localPath(a.path);
    const st = await api.fs.stat(p);
    const dir = st?.isDir ? p : dirname(p);
    const { entries } = await api.fs.list(dir);
    const names = entries.map(e => e.name);
    const out = {};
    for (const n of names.filter(x => /\.(gjf|com)$/i.test(x))) out[n] = validateGaussianInput((await api.fs.read(joinPath(dir, n))).text, { nodeMemGB: mergeProfile(profileOf()).memPerNodeGB, coresPerNode: mergeProfile(profileOf()).coresPerNode }).map(fmtIssue);
    if (names.includes('INCAR') || names.includes('POSCAR')) {
      const f = {}; for (const n of ['INCAR', 'KPOINTS', 'POSCAR']) if (names.includes(n)) f[n] = (await api.fs.read(joinPath(dir, n))).text;
      out.VASP = validateVaspInputs(f, { cores: mergeProfile(profileOf()).coresPerNode * mergeProfile(profileOf()).nodes }).map(fmtIssue);
    }
    if (!Object.keys(out).length) return { message: '没有找到 Gaussian 或 VASP 输入文件', files: names };
    return { folder: rel(dir), results: out };
  },
  async analyze_output(a) {
    let text, name, sib = {};
    if (a.path.startsWith('remote:')) {
      const rp = await remotePath(a.path.slice(7)); name = basename(rp);
      text = (await api.ssh.read(state.serverId, rp, { maxBytes: 3 * 1048576, tail: true })).text;
      const d = rp.replace(/\/[^/]*$/, '');
      for (const n of ['OUTCAR', 'OSZICAR', 'INCAR', 'POSCAR', 'vasp.out']) if (n !== name) { try { sib[n] = (await api.ssh.read(state.serverId, d + '/' + n, { maxBytes: 2 * 1048576, tail: true })).text; } catch { /* */ } }
    } else {
      const p = await localPath(a.path); name = basename(p);
      text = (await api.fs.read(p, { maxBytes: 6 * 1048576, tail: true })).text;
      try { sib = await api.fs.siblings(p, ['OUTCAR', 'OSZICAR', 'INCAR', 'POSCAR', 'vasp.out', 'crest.energies'].filter(n => n !== name)); } catch { /* */ }
    }
    const r = analyzeFile(name, text, sib);
    return { kind: r.kind, summary: r.summary, issues: (r.issues || []).map(i => `[${i.level}] ${i.title}${i.fix ? '（建议：' + i.fix + '）' : ''}`), tail: clip(text.slice(-1500), 1500) };
  },
  async submit_job(a) {
    const dir = await localPath(a.folder);
    // Multiwfn 在本机运行时不需要超算
    let meta0 = null; try { meta0 = JSON.parse((await api.fs.read(joinPath(dir, 'qf_calc.json'))).text); } catch { /* */ }
    if (meta0?.software === 'multiwfn' && multiwfnLocal()) {
      let cmds = ''; try { cmds = (await api.fs.read(joinPath(dir, 'mwfn_cmds.txt'))).text; } catch { /* */ }
      const ok = await confirmCard('在本机运行 Multiwfn', h('div', {}, h('div', {}, `目录：${rel(dir)}`), h('div', {}, `波函数：${meta0.wavefunction || 'job.fchk'}`), h('pre', {}, cmds.trim() || '（缺少 mwfn_cmds.txt）')), { ok: '确认运行' });
      if (!ok) return { submitted: false, message: '用户取消了运行' };
      const r = await runMultiwfnLocal(dir, meta0, { auto: true, by: 'ai' });
      return r ? { submitted: true, local: true, ok: r.ok, output: rel(joinPath(dir, 'multiwfn.out')), seconds: Math.round(r.ms / 1000) } : { submitted: false, message: '本机运行未完成（见日志）' };
    }
    const srv = server();
    if (!srv) throw new Error('还没有配置超算服务器，请让用户在设置中添加');
    let script = ''; try { script = (await api.fs.read(joinPath(dir, 'job.sh'))).text; } catch { /* */ }
    const p = mergeProfile(profileOf());
    const ok = await confirmCard('提交作业到超算', h('div', {},
      h('div', {}, `目录：${rel(dir)}`), h('div', {}, `服务器：${srv.username}@${srv.host}（${p.scheduler}）`), h('div', {}, `远程目录：${remoteDirFor(dir, p)}`),
      script ? h('pre', {}, script) : h('div', { class: 'muted' }, '（将自动生成作业脚本）')), { ok: '确认提交' });
    if (!ok) return { submitted: false, message: '用户取消了提交' };
    const job = await submitDir(dir, { auto: true, by: 'ai' });
    if (!job) return { submitted: false, message: '提交未完成（见日志）' };
    return { submitted: true, job_id: job.id, remote_dir: job.remoteDir, main_log: job.mainLog };
  },
  async job_status() {
    await refreshJobs({ quiet: true });
    return { jobs: state.jobs.slice(0, 30).map(j => ({ id: j.id, name: j.name, software: j.software, state: j.state, elapsed: j.elapsed, remote_dir: j.remoteDir, main_log: j.mainLog, result: j.result,
      ...(j.patrol?.report ? { patrol: { stage: j.patrol.report.stage, alerts: j.patrol.report.alerts.map(a => `[${a.level}] ${a.msg}`), checked: new Date(j.patrol.last).toISOString() } } : {}) })) };
  },
  async remote_list(a) {
    const r = await api.ssh.list(state.serverId, await remotePath(a.path || '~', '列出'));
    return { path: r.path, entries: r.entries.slice(0, 200).map(e => `${e.type === 'dir' ? e.name + '/' : e.name}  ${e.type === 'dir' ? '' : e.size + ' B'}`) };
  },
  async remote_read(a) {
    if (/(^|\/)POTCAR/i.test(a.path)) throw new Error('POTCAR 受 VASP 许可保护，不能读取');
    const n = a.max_chars || 6000;
    const r = await api.ssh.read(state.serverId, await remotePath(a.path), { maxBytes: Math.max(n * 3, 20000), tail: !a.head });
    return { path: r.path, size: r.size, content: a.head ? r.text.slice(0, n) : r.text.slice(-n) };
  },
  async remote_command(a) {
    const c = String(a.command || '');
    if (/POTCAR/.test(c) && !/^\s*grep\s+(-\w+\s+)*["']?(TITEL|ENMAX|TITEL\|ENMAX|ENMAX\|TITEL)/.test(c)) throw new Error('出于 VASP 许可要求，不能执行读取 POTCAR 内容的命令');
    if (!(await ensureConnected())) throw new Error('未连接超算');
    if (SENSITIVE.test(c)) throw new Error('命令涉及私钥或凭据类文件，AI 不能执行');
    const danger = /\brm\s|\bmv\s|scancel|qdel|bkill|chmod|>\s*\S/.test(c) || dangersIn(c).length > 0;
    const ok = await confirmCard(danger ? '⚠ AI 请求执行可能修改文件的命令' : 'AI 请求在超算上执行命令', h('div', {}, a.cwd ? h('div', { class: 'muted' }, '目录：' + a.cwd) : null, h('pre', {}, c)), { ok: '执行', danger });
    if (!ok) return { executed: false, message: '用户拒绝执行' };
    const r = await api.ssh.exec(state.serverId, c, { cwd: a.cwd || null, timeout: 60000 });
    log(`AI 执行远程命令：${c}`, 'info');
    return { exit_code: r.code, stdout: clip(r.stdout, 6000), stderr: clip(r.stderr, 2000) };
  },
  async open_in_editor(a) {
    if (a.path.startsWith('remote:')) await openFile(await remotePath(a.path.slice(7), '打开'), { remote: state.serverId }); else await openFile(await localPath(a.path));
    return { opened: true };
  },
};
const fmtIssue = (i) => `[${i.level}] ${i.file ? i.file + '：' : ''}${i.msg}${i.fix ? '（建议：' + i.fix + '）' : ''}`;
function tagAI(name, text) {
  const tagged = /\[AI-generated\]|\[AI 生成\]/.test(text);
  if (/\.(gjf|com)$/i.test(name) && !tagged) return '! [AI-generated] please review before submitting\n' + text;
  if (/^INCAR$/i.test(name) && !tagged) return '# [AI-generated] please review before submitting\n' + text;
  if (/\.sh$/i.test(name) && !tagged) return text.replace(/^(#!.*\n)?/, (m) => m + '# [AI-generated] please review before submitting\n');
  return text;
}
// 结构确认卡片：3D 预览 + 信息，确认后保存并在编辑器中打开
async function confirmStructure(r, target, { before = null } = {}) {
  if (!state.root) throw new Error('还没有打开项目文件夹');
  let fixedName = String(target).replace(/\\/g, '/');
  if (r.structure.lattice && /\.xyz$/i.test(fixedName)) fixedName = fixedName.replace(/\.xyz$/i, '.vasp');
  if (!r.structure.lattice && !/\.xyz$/i.test(fixedName)) fixedName = fixedName.replace(/\.[A-Za-z]+$/, '') + '.xyz';
  const host = h('div', { class: 'chat-3d' });
  const exists = await api.fs.exists(await localPath(fixedName));
  const pending = confirmCard(`${exists ? '覆盖' : '保存'}结构 ${fixedName}`, h('div', {}, host,
    h('div', { style: { margin: '6px 0' } }, describe(r.structure) + (before ? `（原 ${before.atoms.length} 个原子）` : '')),
    h('div', { class: 'muted', style: { fontSize: '12px' } }, '来源：' + r.source + (r.info ? '；' + r.info : '')),
    ...(r.warnings || []).map(w => h('div', { class: 'warn', style: { fontSize: '12px' } }, '⚠ ' + w))), { ok: exists ? '覆盖保存' : '保存', danger: exists });
  const mv = miniViewer(host, { spin: true });
  mv.update(r.structure); scroll();
  const ok = await pending;
  // 确认后把 3D 预览换成静态图片，释放 WebGL 上下文（浏览器同时可用的数量有限）
  try { const png = mv.viewer?.pngURI(); mv.dispose(); if (png) host.append(h('img', { src: png, style: { width: '100%', height: '100%', objectFit: 'contain' } })); } catch { mv.dispose(); }
  if (!ok) return { saved: false, message: '用户没有保存' };
  await saveStructure(r.structure, fixedName);
  await api.provenance.append(state.root, { action: 'ai-build-structure', by: 'ai', model: lastModel, file: fixedName, formula: formula(r.structure), source: r.source });
  return { saved: true, path: fixedName, formula: formula(r.structure), natoms: r.structure.atoms.length, charge: r.charge ?? r.structure.charge ?? null, multiplicity: r.multiplicity ?? r.structure.multiplicity ?? null,
    periodic: !!r.structure.lattice, warnings: r.warnings || [], info: r.info || null, next: '可以用 make_gaussian_input / make_xtb_job（分子）或 make_vasp_inputs（周期体系）的 structure_path 指向这个文件' };
}
function diffStat(a, b) {
  const A = a.split('\n'), B = b.split('\n'); const setA = new Map(), setB = new Map();
  A.forEach(l => setA.set(l, (setA.get(l) || 0) + 1)); B.forEach(l => setB.set(l, (setB.get(l) || 0) + 1));
  let add = 0, del = 0;
  for (const [l, c] of setB) add += Math.max(0, c - (setA.get(l) || 0));
  for (const [l, c] of setA) del += Math.max(0, c - (setB.get(l) || 0));
  return `修改 +${add} −${del}`;
}

// ---------- 界面 ----------
let lastModel = '';
let transcript = [];      // 界面记录（用于保存/恢复对话）
let restoring = false;
const rec = (x) => { if (!restoring) transcript.push(x); };
const msgs = () => $('#chat-msgs');
function scroll() { const m = msgs(); m.scrollTop = m.scrollHeight; }
function addUser(text) { rec({ t: 'user', text }); msgs().append(h('div', { class: 'msg user' }, h('div', { class: 'bubble', html: mentionHTML(text, { chips: true }) }))); scroll(); }
// ---------- @引用高亮（类似 Cursor）：本地文件绿色、远程文件蓝色、找不到的文件红色虚线 ----------
const MENTION_RE = /@(remote:)?(?:"([^"\n]+)"|([^\s，。,;；"]+))/g;
let knownFiles = new Set(), knownRoot = null;
async function refreshKnown() {
  if (!state.root) { knownFiles = new Set(); knownRoot = null; return; }
  try { const list = await listProjectFiles({ depth: 7, max: 4000 }); knownFiles = new Set(list.map(f => f.rel.replace(/\/$/, ''))); knownRoot = state.root; } catch { /* */ }
  paintMentions();
}
const escHTML = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function mentionHTML(text, { chips = false } = {}) {
  let out = '', last = 0;
  for (const m of String(text).matchAll(MENTION_RE)) {
    const path = m[2] ?? m[3];
    const remote = !!m[1];
    const ok = remote || path === '.' || !knownRoot || knownFiles.has(path.replace(/\/$/, ''));
    out += escHTML(text.slice(last, m.index));
    const cls = `mref ${remote ? 'm-remote' : 'm-local'}${ok ? '' : ' m-bad'}${chips ? ' chip' : ''}`;
    out += `<span class="${cls}" title="${escHTML((remote ? '远程文件：' : ok ? '项目文件：' : '项目中找不到：') + path)}">${escHTML(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + escHTML(String(text).slice(last));
}
function paintMentions() {
  const ta = $('#chat-text'), hl = $('#chat-hl'); if (!ta || !hl) return;
  hl.innerHTML = mentionHTML(ta.value) + '\u200b';
  hl.scrollTop = ta.scrollTop;
}
function addAI(text, model) {
  rec({ t: 'ai', text, model });
  const body = h('div', { class: 'body', html: md(text) });
  enhance(body);
  const el = h('div', { class: 'msg ai' }, h('div', { class: 'who' }, icon('sparkle'), 'PEScape AI', model ? h('span', { style: { fontWeight: 400 } }, '· ' + model) : null), body);
  msgs().append(el); scroll(); return el;
}
function addErr(text, actions = []) { rec({ t: 'err', text }); msgs().append(h('div', { class: 'msg ai err' }, h('div', { class: 'body' }, text, actions.length ? h('div', { style: { marginTop: '6px', display: 'flex', gap: '6px' } }, actions) : null))); scroll(); }
function enhance(body) {
  body.querySelectorAll('a.link').forEach(a => a.onclick = (e) => { e.preventDefault(); api.app.openExternal(a.dataset.href); });
  body.querySelectorAll('pre').forEach(pre => {
    const code = pre.textContent;
    const bar = h('div', { style: { display: 'flex', gap: '6px', justifyContent: 'flex-end', marginTop: '-4px', marginBottom: '8px' } },
      h('button', { class: 'btn sm ghost', onclick: () => { navigator.clipboard.writeText(code); toast('已复制', 'ok', 1200); } }, icon('copy'), '复制'),
      h('button', { class: 'btn sm ghost', onclick: async () => {
        const t = activeTab();
        if (!t || t.kind === 'result' || t.readOnly) { toast('先打开要修改的文本文件', 'warn'); return; }
        const ok = await confirmDiff({ title: '应用到 ' + t.title, path: t.path, original: t.model.getValue(), modified: code.endsWith('\n') ? code : code + '\n', language: t.model.getLanguageId() });
        if (ok) { setText(t, code.endsWith('\n') ? code : code + '\n'); toast('已应用（尚未保存，Ctrl+S 保存）', 'ok'); }
      } }, icon('edit'), '应用到当前文件'));
    pre.after(bar);
  });
}
function toolCard(name, args) {
  const st = h('span', { class: 'muted', style: { marginLeft: 'auto' } }, '运行中…');
  const brief = Object.entries(args || {}).filter(([k]) => !['content', 'files', 'structure_xyz', 'adsorbate_xyz'].includes(k)).slice(0, 4).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ').slice(0, 90);
  const tb = h('div', { class: 'tb' }, '参数：' + JSON.stringify(args, null, 1).slice(0, 3000));
  const card = h('div', { class: 'toolcard' }, h('div', { class: 'th', onclick: () => card.classList.toggle('open') }, icon('settings'), h('b', {}, TOOL_LABEL[name] || name), h('span', { class: 'mono', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, brief), st), tb);
  msgs().append(card); scroll();
  const r = { t: 'tool', name, args: JSON.stringify(args).slice(0, 3000) }; rec(r);
  return { progress(t) { st.textContent = t; st.style.color = 'var(--ai)'; }, done(res, err) { st.textContent = err ? '失败' : '完成'; st.style.color = err ? 'var(--red)' : 'var(--green)'; const rs = clip(typeof res === 'string' ? res : JSON.stringify(res, null, 1), 6000); tb.textContent += '\n\n结果：' + rs; r.err = err; r.result = rs.slice(0, 3000); } };
}
function confirmCard(title, content, { ok = '确认', cancel = '拒绝', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (done) return; done = true; acts.innerHTML = ''; acts.append(h('span', { class: 'muted' }, v ? '✓ 已确认' : '✗ 已拒绝')); rec({ t: 'confirm', title, ok: v }); resolve(v); };
    const acts = h('div', { class: 'acts' }, h('button', { class: 'btn sm', onclick: () => fin(false) }, cancel), h('button', { class: 'btn sm ' + (danger ? 'danger' : 'primary'), onclick: () => fin(true) }, ok));
    msgs().append(h('div', { class: 'confirm-card' }, h('div', { class: 'ct' }, title), content, acts)); scroll();
    stopHooks.push(() => fin(false));
  });
}
let stopHooks = [];
let progressFn = null;
const setStatus = (t) => progressFn?.(t);
function setBusy(b) {
  busy = b;
  const btn = $('#chat-send');
  btn.innerHTML = ''; btn.append(b ? '停止' : '发送'); btn.classList.toggle('danger', b); btn.classList.toggle('primary', !b);
}

// ---------- 主循环 ----------
export async function send(text, { display = null } = {}) {
  text = String(text || '').trim();
  if (!text || busy) return;
  addUser(display || text);
  const mentions = await expandMentions(text);
  history.push({ role: 'user', content: mentions ? text + '\n\n' + mentions : text });
  stopFlag = false; stopHooks = []; setBusy(true);
  const typing = h('div', { class: 'typing' }, '思考中…'); msgs().append(typing); scroll();
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (stopFlag) break;
      trimHistory();
      const t0 = Date.now();
      currentReq = 'r' + Date.now() + Math.random().toString(36).slice(2, 6);
      // 思考模式的 reasoning_content 只在当前这一轮工具调用中回传，之前轮次的去掉（部分服务商会拒绝）
      const lastUser = history.map(m => m.role).lastIndexOf('user');
      const sendMsgs = history.map((m, i) => (i < lastUser && m.reasoning_content ? (({ reasoning_content, ...rest }) => rest)(m) : m));
      const r = await api.llm.chat({ messages: [{ role: 'system', content: systemPrompt() }, ...sendMsgs], tools: TOOLS, strong: mode === 'strong', reqId: currentReq });
      currentReq = null;
      if (stopFlag) break;
      lastModel = r.model;
      const m = r.message;
      const calls = m.tool_calls || [];
      // DeepSeek 等“思考模式”在同一轮工具调用中需要回传 reasoning_content；其他服务商不会返回该字段
      history.push({ role: 'assistant', content: m.content || (calls.length ? '' : '（无内容）'), ...(calls.length ? { tool_calls: calls } : {}), ...(calls.length && m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}) });
      if (m.content && m.content.trim()) { typing.remove(); addAI(m.content, `${r.model} · ${((Date.now() - t0) / 1000).toFixed(1)}s`); msgs().append(typing); }
      if (!calls.length) break;
      for (const c of calls) {
        if (stopFlag) { history.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify({ error: '用户停止了操作' }) }); continue; }
        let args = {};
        try { args = c.function.arguments ? JSON.parse(c.function.arguments) : {}; } catch { args = null; }
        const card = toolCard(c.function.name, args || { raw: c.function.arguments });
        let res, err = false;
        try {
          if (!args) throw new Error('参数不是合法 JSON');
          const fn = IMPL[c.function.name]; if (!fn) throw new Error('未知工具 ' + c.function.name);
          typing.textContent = `${TOOL_LABEL[c.function.name] || c.function.name}…`;
          progressFn = (t) => { card.progress(t); typing.textContent = `${TOOL_LABEL[c.function.name] || c.function.name}：${t}…`; scroll(); };
          try { res = await fn(args); } finally { progressFn = null; }
        } catch (e) { res = { error: e.message }; err = true; }
        card.done(res, err);
        history.push({ role: 'tool', tool_call_id: c.id, content: clip(JSON.stringify(res), 9000) });
      }
      typing.textContent = '思考中…';
      if (round === MAX_ROUNDS - 1) addErr('已达到单次对话的最大工具调用轮数，可以继续发送“继续”。');
    }
  } catch (e) {
    currentReq = null;
    if (stopFlag || /已停止/.test(e.message)) { stopFlag = true; }
    const noKey = /401|403|密钥|还没有设置|已关闭/.test(e.message);
    if (!stopFlag) 
    addErr('AI 请求失败：' + e.message, noKey || /模型/.test(e.message) ? [h('button', { class: 'btn sm primary', onclick: () => emit('open-settings', 'ai') }, '打开 AI 设置')] : []);
    // 回滚未完成的 tool_calls，避免下次请求报格式错误
    while (history.length && history[history.length - 1].role !== 'user' && !(history[history.length - 1].role === 'assistant' && !history[history.length - 1].tool_calls)) {
      const last = history[history.length - 1];
      if (last.role === 'tool' || last.tool_calls) history.pop(); else break;
    }
  } finally {
    typing.remove(); setBusy(false); renderQuick();
    if (stopFlag) addErr('已停止。');
    saveChat();
  }
}
// ---------- 多个对话（像 Cursor 一样可以新建、切换、重命名、删除）----------
// 保存在项目 .qforge/chats/：index.json（列表）+ 每个对话一个 <id>.json；没有打开项目时只保存在内存里
let chats = [];                 // [{ id, title, titleSet, created, updated, n }]
let curId = null;
const cache = new Map();        // id → { history, transcript }（已加载过的对话）
const chatDir = () => (state.root ? joinPath(state.root, '.qforge', 'chats') : null);
const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const userTurns = (tr = transcript) => tr.filter(x => x.t === 'user').length;
function autoTitle(tr = transcript) {
  const u = tr.find(x => x.t === 'user')?.text || '';
  const t = u.replace(/@(remote:)?(?:"([^"\n]+)"|([^\s，。,;；"]+))/g, (_m, _r, q, p) => String(q ?? p).replace(/\/+$/, '').split('/').pop()).replace(/\s+/g, ' ').trim();
  return (t.length > 26 ? t.slice(0, 26) + '…' : t) || '新对话';
}
let loadingChats = 0, indexDirty = false;
async function writeIndex() {
  if (!state.root) return;
  if (loadingChats > 0) { indexDirty = true; return; }   // 正在读取对话列表时先不写，读完后合并再写，避免覆盖旧列表
  try { await api.fs.write(joinPath(chatDir(), 'index.json'), JSON.stringify({ version: 2, current: curId, chats }, null, 1)); } catch { /* 忽略 */ }
}
async function saveChat() {
  if (!curId) return;
  cache.set(curId, { history, transcript });
  const n = userTurns();
  if (!n) return;                                   // 还没说过话的新对话不进列表
  let m = chats.find(c => c.id === curId);
  if (!m) { m = { id: curId, title: '', created: Date.now() }; chats.unshift(m); }
  m.updated = Date.now(); m.n = n;
  if (!m.titleSet) m.title = autoTitle();
  chats.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  if (chats.length > 80) { for (const old of chats.splice(80)) { cache.delete(old.id); removeChatFile(old.id); } }
  renderChatHead();
  if (!state.root) return;
  try { await api.fs.write(joinPath(chatDir(), curId + '.json'), JSON.stringify({ version: 2, id: curId, saved: new Date().toISOString(), history: history.slice(-60), transcript: transcript.slice(-200) })); } catch { /* 忽略 */ }
  await writeIndex();
}
async function removeChatFile(id) {
  if (!state.root) return;
  const f = joinPath(chatDir(), id + '.json');
  try { await api.fs.trash(f); } catch { try { await api.fs.write(f, '{}'); } catch { /* 忽略 */ } }
}
async function readChat(id) {
  if (cache.has(id)) return cache.get(id);
  if (!state.root) return null;
  try { const d = JSON.parse((await api.fs.read(joinPath(chatDir(), id + '.json'))).text); return { history: d.history || [], transcript: d.transcript || [] }; } catch { return null; }
}
function showTranscript(data, note = '') {
  history = [...(data?.history || [])]; transcript = [...(data?.transcript || [])]; proposals.clear(); msgs().innerHTML = '';
  // 去掉末尾未完成的工具调用，避免下一次请求格式错误
  while (history.length && (history[history.length - 1].tool_calls || history[history.length - 1].role === 'tool')) history.pop();
  if (!transcript.length) { welcome(); return; }
  restoring = true;
  if (note) msgs().append(h('div', { class: 'muted chat-note' }, note));
  for (const x of transcript) {
    if (x.t === 'user') addUser(x.text);
    else if (x.t === 'ai') addAI(x.text, x.model);
    else if (x.t === 'err') addErr(x.text);
    else if (x.t === 'tool') { let a = {}; try { a = JSON.parse(x.args); } catch { /* */ } const c = toolCard(x.name, a); c.done(x.result || '', x.err); }
    else if (x.t === 'confirm') msgs().append(h('div', { class: 'muted', style: { fontSize: '12px', margin: '4px 0' } }, `${x.ok ? '✓ 已确认' : '✗ 已拒绝'}：${x.title}`));
  }
  restoring = false; scroll();
}
export async function newChat() {
  if (busy) { toast('AI 正在回复，请等它结束或先停止', 'warn'); return false; }
  if (curId && !userTurns()) { $('#chat-text')?.focus(); closeChatList(); return true; }   // 当前就是空的新对话
  await saveChat();
  curId = newId(); showTranscript(null); renderChatHead(); closeChatList(); writeIndex();
  $('#chat-text')?.focus();
  return true;
}
export async function switchChat(id) {
  if (id === curId) { closeChatList(); return true; }
  if (busy) { toast('AI 正在回复，请等它结束或先停止再切换对话', 'warn'); return false; }
  await saveChat();
  const data = await readChat(id);
  if (!data) { toast('这个对话的记录已损坏或被删除', 'warn'); chats = chats.filter(c => c.id !== id); await writeIndex(); renderChatHead(); return false; }
  curId = id; cache.set(id, data);
  const m = chats.find(c => c.id === id);
  showTranscript(data, m?.updated ? `—— ${fmtWhen(m.updated)} 的对话 ——` : '');
  renderChatHead(); closeChatList(); writeIndex();
  return true;
}
export async function deleteChat(id, { ask = true } = {}) {
  const m = chats.find(c => c.id === id);
  if (busy && id === curId) { toast('AI 正在回复，不能删除当前对话', 'warn'); return false; }
  if (ask && !(await confirmDialog('删除对话', `删除对话“${m?.title || '新对话'}”？\n删除后无法在软件中恢复${state.root ? '（文件会移到系统回收站）' : ''}。`, { ok: '删除', danger: true }))) return false;
  chats = chats.filter(c => c.id !== id); cache.delete(id); removeChatFile(id);
  if (id === curId) {
    const next = chats[0];
    if (next) { curId = null; const data = await readChat(next.id); curId = next.id; showTranscript(data || null); }
    else { curId = newId(); showTranscript(null); }
  }
  await writeIndex(); renderChatHead(); if (listEl) renderChatList();
  return true;
}
async function renameChat(id) {
  const m = chats.find(c => c.id === id); if (!m) return;
  const v = await promptDialog('重命名对话', '对话名称', m.title || '', {});
  if (v == null || !v.trim()) return;
  m.title = v.trim().slice(0, 60); m.titleSet = true;
  await writeIndex(); renderChatHead(); if (listEl) renderChatList();
}
let loadSeq = 0;
async function loadChats() {
  loadingChats++;
  try { await loadChatsInner(); } finally {
    loadingChats--;
    if (!loadingChats && indexDirty) { indexDirty = false; writeIndex(); }
  }
}
async function loadChatsInner() {
  // 先同步切到一个空的新对话；读取记录期间用户已经开始提问时，不再用旧记录覆盖当前对话
  const seq = ++loadSeq;
  chats = []; cache.clear();
  if (!busy) { curId = newId(); showTranscript(null); }
  renderChatHead();
  const keep = () => busy || userTurns() > 0;
  let list = [], current = null;
  if (state.root) {
    let idx = null;
    try { idx = JSON.parse((await api.fs.read(joinPath(chatDir(), 'index.json'))).text); } catch { /* 没有记录 */ }
    if (Array.isArray(idx?.chats)) { list = idx.chats.filter(c => c && c.id && /^[\w-]+$/.test(c.id)); current = idx.current; }
    else {
      // 从 1.0.0 的单个对话文件 chat.json 迁移（原文件保留不动）
      let old = null; try { old = JSON.parse((await api.fs.read(joinPath(state.root, '.qforge', 'chat.json'))).text); } catch { /* */ }
      if (old?.transcript?.length) {
        const id = newId(), when = Date.parse(old.saved) || Date.now();
        list = [{ id, title: autoTitle(old.transcript), created: when, updated: when, n: userTurns(old.transcript) }]; current = id;
        cache.set(id, { history: old.history || [], transcript: old.transcript });
        try { await api.fs.write(joinPath(chatDir(), id + '.json'), JSON.stringify({ version: 2, id, saved: old.saved, history: (old.history || []).slice(-60), transcript: old.transcript.slice(-200) })); } catch { /* */ }
      }
    }
  }
  if (seq !== loadSeq) return;
  // 合并：读取期间新建并已保存的对话（如果有）放在最前
  chats = [...chats.filter(c => !list.some(x => x.id === c.id)), ...list];
  if (state.root && list.length && !(await api.fs.exists(joinPath(chatDir(), 'index.json')).catch(() => false))) indexDirty = true;
  if (keep()) { renderChatHead(); return; }
  const target = list.some(c => c.id === current) ? current : list[0]?.id || null;
  const data = target ? await readChat(target) : null;
  if (seq !== loadSeq) return;
  if (keep()) { renderChatHead(); return; }
  if (target && data) { curId = target; cache.set(curId, data); const m = chats.find(c => c.id === curId); showTranscript(data, `—— 已恢复上次对话（${fmtWhen(m?.updated)}）——`); }
  else if (target) chats = chats.filter(c => c.id !== target);
  renderChatHead();
}
function fmtWhen(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date(), pad = (n) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return '今天 ' + hm;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return '昨天 ' + hm;
  return `${d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '-'}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}
function renderChatHead() {
  const t = $('#chat-title'); if (!t) return;
  const m = chats.find(c => c.id === curId);
  t.textContent = m?.title || '新对话';
  t.title = m ? `${m.title}（${m.n || 0} 轮，${fmtWhen(m.updated)}）\n双击重命名` : '新对话';
  const c = $('#chat-count'); if (c) { const n = chats.length; c.textContent = n ? String(n) : ''; c.classList.toggle('hidden', !n); }
}
// 历史对话列表（下拉面板）
let listEl = null, listQ = '';
function closeChatList() { listEl?.remove(); listEl = null; document.removeEventListener('mousedown', outside, true); $('#chat-hist')?.classList.remove('on'); }
function outside(e) { if (e.target.closest?.('.modal-back')) return; if (listEl && !listEl.contains(e.target) && !e.target.closest('#chat-hist')) closeChatList(); }
function toggleChatList() {
  if (listEl) { closeChatList(); return; }
  listQ = '';
  listEl = h('div', { class: 'chat-list', role: 'dialog', 'aria-label': '历史对话' });
  $('#chat').append(listEl);
  $('#chat-hist')?.classList.add('on');
  renderChatList();
  document.addEventListener('mousedown', outside, true);
  setTimeout(() => listEl?.querySelector('input')?.focus(), 20);
}
function renderChatList() {
  if (!listEl) return;
  const keepFocus = document.activeElement?.closest?.('.chat-list') && document.activeElement.tagName === 'INPUT';
  listEl.innerHTML = '';
  const q = h('input', { type: 'text', placeholder: '搜索对话…', value: listQ, 'data-k': 'chat-search' });
  q.oninput = () => { listQ = q.value; renderChatList(); };
  q.onkeydown = (e) => { if (e.key === 'Escape') closeChatList(); if (e.key === 'Enter') { const first = listEl.querySelector('.ci'); first?.click(); } };
  const top = h('div', { class: 'cl-top' }, q, h('button', { class: 'btn sm', onclick: () => newChat() }, icon('plus'), '新对话'));
  listEl.append(top);
  const words = listQ.trim().toLowerCase();
  const items = chats.filter(c => !words || (c.title || '').toLowerCase().includes(words));
  const box = h('div', { class: 'cl-items' });
  if (!items.length) box.append(h('div', { class: 'empty' }, chats.length ? '没有匹配的对话' : '还没有保存的对话。发送第一条消息后，对话会自动保存在这里。'));
  let lastGroup = '';
  for (const c of items) {
    const g = groupOf(c.updated);
    if (g !== lastGroup) { box.append(h('div', { class: 'cl-g' }, g)); lastGroup = g; }
    const row = h('div', { class: 'ci' + (c.id === curId ? ' on' : ''), title: c.title, onclick: () => switchChat(c.id) },
      h('div', { class: 'ct' }, c.title || '新对话'), h('div', { class: 'cm dim' }, `${fmtWhen(c.updated)} · ${c.n || 0} 轮`),
      h('div', { class: 'ca' },
        h('button', { class: 'icon-btn', title: '重命名', onclick: (e) => { e.stopPropagation(); renameChat(c.id); } }, icon('edit')),
        h('button', { class: 'icon-btn danger', title: '删除', onclick: (e) => { e.stopPropagation(); deleteChat(c.id); } }, icon('trash'))));
    box.append(row);
  }
  listEl.append(box);
  if (keepFocus) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}
function groupOf(t) {
  const d = new Date(t || 0), now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天';
  const diff = (now - d) / 86400000;
  if (diff < 7) return '最近 7 天';
  if (diff < 30) return '最近 30 天';
  return '更早';
}
export const chatList = () => chats.map(c => ({ ...c, current: c.id === curId }));
function trimHistory() {
  const size = () => history.reduce((n, m) => n + (m.content?.length || 0) + JSON.stringify(m.tool_calls || '').length, 0);
  while ((history.length > 60 || size() > 120000) && history.length > 2) {
    const i = history.findIndex((m, k) => k > 0 && m.role === 'user');
    if (i <= 0) break;
    history = history.slice(i);
  }
}
async function expandMentions(text) {
  const out = [];
  // @相对路径、@remote:/绝对路径；含空格等字符的路径写成 @"路径"（拖拽引用时自动加引号）
  for (const m of text.matchAll(/@(remote:)?(?:"([^"\n]+)"|([^\s，。,;；"]+))/g)) {
    const path = m[2] ?? m[3];
    if (/POTCAR/i.test(path) || SENSITIVE.test(path)) continue;
    try {
      if (m[1]) { if (!isConnected()) continue; const r = await api.ssh.read(state.serverId, path, { maxBytes: 60000, tail: true }); out.push(`【引用远程文件 ${path}（末尾）】\n\`\`\`\n${headTail(r.text, 3000)}\n\`\`\``); }
      else { const p = await localPath(path); const st = await api.fs.stat(p); if (!st || st.isDir) { if (st?.isDir) { const f = await listProjectFiles({ dir: p, depth: 2, max: 80 }); out.push(`【引用文件夹 ${path}】\n${f.map(x => x.rel).join('\n')}`); } continue; }
        const r = await api.fs.read(p, { maxBytes: 200000, tail: true }); if (!r.binary) out.push(`【引用文件 ${path}】\n\`\`\`\n${headTail(r.text, 3000)}\n\`\`\``); }
    } catch { /* 忽略无效引用 */ }
  }
  return out.join('\n\n');
}

// ---------- 上下文、快捷指令、@ 菜单 ----------
function renderCtx() {
  const box = $('#chat-ctx'); box.innerHTML = '';
  const t = activeTab();
  if (state.root) box.append(h('span', { class: 'pill', title: state.root }, icon('folder'), basename(state.root)));
  if (t) {
    const secret = SENSITIVE.test(t.path || t.title), on = attachOk(t);
    box.append(h('span', { class: 'pill' + (on ? '' : ' off'), 'data-k': 'ctx-file', title: secret ? '私钥或凭据类文件，不会发给 AI' : on ? `${t.path}\n发送时会附带这个文件的片段，点击可以不附带` : `${t.path}\n不附带；点击恢复`, onclick: secret ? null : () => { detached.has(t.id) ? detached.delete(t.id) : detached.add(t.id); renderCtx(); } },
      icon('file'), (t.remote ? '远程 · ' : '') + t.title, secret ? '' : h('span', { class: 'px' }, on ? '×' : '+')));
  }
  const s = server(); if (s) box.append(h('span', { class: 'pill' }, h('span', { class: 'dot' + (isConnected() ? ' on' : '') }), s.name || s.host));
}
function renderQuick() {
  const box = $('#chat-quick'); box.innerHTML = '';
  if (busy) return;
  const t = activeTab(); const k = t?.fileKind;
  let q;
  if (['gaussian-log', 'outcar', 'oszicar', 'vasp-stdout', 'xtb-out', 'crest-out', 'multiwfn-out', 'scheduler-log'].includes(k)) q = ['解读这个结果', '计算有没有问题？', '下一步应该算什么？'];
  else if (['gjf', 'incar', 'kpoints'].includes(k)) q = ['检查这个输入有没有问题', '解释每个参数', '改成在水溶液中计算', '帮我提交这个计算'];
  else if (['xyz', 'poscar', 'cif'].includes(k)) q = k === 'xyz' ? ['用 CREST 搜索构象', '生成 B3LYP-D3/def2-SVP 优化+频率', '先用 xTB 预优化'] : ['生成表面弛豫计算（固定底两层）', '在表面放一个 CO 分子做吸附', '做体相晶格弛豫'];
  else q = state.root ? ['建一个咖啡因分子并生成 Gaussian 优化输入', '建 Pt(111) 表面并在 fcc 位放 CO', '用 CREST 搜乙醇的构象', '看看这个项目里有什么'] : ['怎么开始使用？', '怎么配置超算？'];
  for (const x of q) box.append(h('button', { onclick: () => send(x) }, x));
}
let atMenu = null;
async function atComplete(ta) {
  const pos = ta.selectionStart; const before = ta.value.slice(0, pos);
  const m = before.match(/@([^\s@]*)$/);
  atMenu?.remove(); atMenu = null;
  if (!m || !state.root) return;
  const q = m[1].toLowerCase();
  const files = (await listProjectFiles({ depth: 5, max: 600 })).filter(f => f.rel.toLowerCase().includes(q) && !/POTCAR/i.test(f.name)).slice(0, 30);
  if (!files.length) return;
  atMenu = h('div', { class: 'at-menu' });
  let idx = 0;
  const pick = (f) => { ta.value = before.slice(0, before.length - m[0].length) + mentionFor(f.rel) + ' ' + ta.value.slice(pos); atMenu?.remove(); atMenu = null; ta.focus(); paintMentions(); };
  const draw = () => { atMenu.innerHTML = ''; files.forEach((f, i) => atMenu.append(h('div', { class: i === idx ? 'on' : '', onmousedown: (e) => { e.preventDefault(); pick(f); } }, f.rel))); };
  draw();
  const r = ta.getBoundingClientRect();
  Object.assign(atMenu.style, { left: r.left + 'px', bottom: (innerHeight - r.top + 6) + 'px', width: r.width + 'px' });
  document.body.append(atMenu);
  atMenu._key = (e) => {
    if (e.key === 'ArrowDown') { idx = (idx + 1) % files.length; draw(); return true; }
    if (e.key === 'ArrowUp') { idx = (idx - 1 + files.length) % files.length; draw(); return true; }
    if (e.key === 'Enter' || e.key === 'Tab') { pick(files[idx]); return true; }
    if (e.key === 'Escape') { atMenu.remove(); atMenu = null; return true; }
    return false;
  };
}

// ---------- 拖拽引用：左侧资源管理器 / 远程文件 / 标签页 / 系统文件拖到对话区 → 插入 @引用 ----------
const DROP_TYPES = ['text/qf-local', 'text/qf-remote', 'text/qf-tab', 'Files'];
export const mentionFor = (rel, remote = false) => { const p = (remote ? 'remote:' : '') + rel; return /[\s，。,;；"]/.test(rel) ? `@${remote ? 'remote:' : ''}"${rel}"` : '@' + p; };
async function refsFromDrop(dt) {
  const refs = [], outside = [];
  const local = (p, isDir) => {
    if (!state.root) { outside.push(p); return; }
    const r = String(state.root).replace(/[\\/]+$/, '');
    const norm = (x) => String(x).replace(/\\/g, '/');
    if (norm(p) === norm(r)) { refs.push({ m: '@.', label: basename(r) }); return; }
    if (!norm(p).startsWith(norm(r) + '/')) { outside.push(p); return; }
    const rel = relPath(state.root, p) + (isDir ? '/' : '');
    refs.push({ m: mentionFor(rel), label: rel });
  };
  const get = (t) => { try { return dt.getData(t); } catch { return ''; } };
  // 拖放数据只在 drop 事件期间可读：先同步取出全部内容，再做异步处理
  const files = [...(dt.files || [])];
  let d;
  if ((d = get('text/qf-local'))) for (const it of JSON.parse(d)) local(it.path, it.type === 'dir');
  else if ((d = get('text/qf-remote'))) for (const it of JSON.parse(d)) { if (/(^|\/)POTCAR/i.test(it.path)) continue; refs.push({ m: mentionFor(it.path + (it.type === 'dir' ? '/' : ''), true), label: '远程 ' + it.path }); }
  else if ((d = get('text/qf-tab'))) {
    const t = JSON.parse(d);
    if (t.untitled) toast('未保存的新文件不能引用，请先保存到项目里', 'warn');
    else if (t.remote) refs.push({ m: mentionFor(t.path, true), label: '远程 ' + t.path });
    else local(t.path, false);
  } else if (files.length) { const paths = files.map(f => api.app.pathForFile(f)).filter(Boolean); for (const p of paths) { const st = await api.fs.stat(p).catch(() => null); local(p, !!st?.isDir); } }
  // 项目外的文件：确认后复制进项目再引用（AI 只能读取项目内的文件）
  if (outside.length) {
    if (!state.root) toast('请先打开项目文件夹，再拖入文件引用', 'warn');
    else if (await confirmDialog('引用项目外的文件', `AI 只能读取项目文件夹里的文件。要把下面 ${outside.length} 项复制到项目根目录后再引用吗？`, { ok: '复制并引用', detail: outside.join('\n') })) {
      for (const p of outside) { if (/(^|[\\/])POTCAR/i.test(p)) continue; try { const r = await api.fs.copy(p, state.root); const rel = relPath(state.root, r.path); refs.push({ m: mentionFor(rel), label: rel }); } catch (e) { toast('复制失败：' + e.message, 'error'); } }
      emit('fs-changed');
    }
  }
  return refs;
}
function initChatDrop(ta, grow) {
  const zone = $('#chat'), box = $('#chat-input .box');
  const ok = (e) => DROP_TYPES.some(t => e.dataTransfer?.types?.includes(t));
  let depth = 0;
  zone.addEventListener('dragenter', (e) => { if (!ok(e)) return; depth++; box.classList.add('drop'); });
  zone.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) box.classList.remove('drop'); });
  zone.addEventListener('dragover', (e) => { if (!ok(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  zone.addEventListener('drop', async (e) => {
    if (!ok(e)) return;
    e.preventDefault(); e.stopPropagation(); depth = 0; box.classList.remove('drop');
    const refs = await refsFromDrop(e.dataTransfer);
    if (!refs.length) return;
    insertAtCaret(ta, refs.map(r => r.m).join(' '));
    grow(); ta.focus();
    toast(`已引用 ${refs.map(r => r.label).join('、')}`, 'ok', 2500);
  });
}
export function insertAtCaret(ta, text) {
  const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
  const before = ta.value.slice(0, a), after = ta.value.slice(b);
  const pre = before && !/\s$/.test(before) ? ' ' : '', post = !after || !/^\s/.test(after) ? ' ' : '';
  ta.value = before + pre + text + post + after;
  const pos = (before + pre + text + post).length; ta.setSelectionRange(pos, pos);
}
// 其他模块（标签页右键、资源管理器右键）也可以把文件加入对话
on('chat-ref', ({ path, remote = false, isDir = false }) => {
  const ta = $('#chat-text'); if (!ta) return;
  let m;
  if (remote) m = mentionFor(path + (isDir ? '/' : ''), true);
  else if (state.root && String(path).replace(/\\/g, '/').startsWith(String(state.root).replace(/\\/g, '/'))) m = mentionFor(relPath(state.root, path) + (isDir ? '/' : ''));
  else return toast('只能引用项目文件夹里的文件', 'warn');
  emit('show-chat'); insertAtCaret(ta, m); ta.dispatchEvent(new Event('input')); ta.focus();
});

export function initChat() {
  $('#chat-clear').append(icon('plus'));
  $('#chat-clear').onclick = () => newChat();
  $('#chat-hist').prepend(icon('clock'));
  $('#chat-hist').onclick = () => toggleChatList();
  $('#chat-title').ondblclick = () => { if (chats.some(c => c.id === curId)) renameChat(curId); };
  $('#chat-mode').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; mode = b.dataset.m; $('#chat-mode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
  const ta = $('#chat-text');
  // 高亮层：放在输入框下面，文字透明，只画出 @引用的底色（不改变排版，光标与选择照常）
  const hl = h('div', { id: 'chat-hl', class: 'ta-hl', 'aria-hidden': 'true' });
  ta.before(hl); ta.parentElement.classList.add('has-hl');
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(200, ta.scrollHeight) + 'px'; hl.style.height = ta.style.height; paintMentions(); };
  ta.addEventListener('input', () => { grow(); atComplete(ta); });
  ta.addEventListener('scroll', () => { hl.scrollTop = ta.scrollTop; });
  new ResizeObserver(() => { hl.style.width = ta.clientWidth + 'px'; }).observe(ta);
  on('fs-changed', () => refreshKnown()); refreshKnown();
  ta.addEventListener('keydown', (e) => {
    if (atMenu && atMenu._key(e)) { e.preventDefault(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); }
  });
  ta.addEventListener('blur', () => setTimeout(() => { atMenu?.remove(); atMenu = null; }, 150));
  const go = () => { if (busy) { stopFlag = true; stopHooks.forEach(f => f()); if (currentReq) api.llm.abort(currentReq); return; } const v = ta.value; ta.value = ''; grow(); send(v); };
  // 程序写入输入框（拖放、右键“在 AI 对话中引用”、快捷指令）后同步高亮
  const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(ta, 'value', { get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); paintMentions(); }, configurable: true });
  $('#chat-send').onclick = go;
  initChatDrop(ta, grow);
  on('active-tab', () => { renderCtx(); renderQuick(); });
  on('conn', renderCtx); on('project', () => { closeChatList(); renderCtx(); renderQuick(); loadChats(); refreshKnown(); }); on('settings', renderCtx);
  on('inline-edit', ({ tab, selection, instruction }) => { if (busy) { toast('AI 正在处理上一条消息', 'warn'); return; } inlineEdit(tab, selection, instruction); });
  on('ask-ai', ({ text, display = null }) => { if (busy) { toast('AI 正在处理上一条消息', 'warn'); return; } emit('show-chat'); send(text, display ? { display } : {}); });
  curId = newId(); welcome(); renderCtx(); renderQuick(); renderChatHead();
}
function welcome() {
  restoring = true;
  addAI(`你好！我是化境 PEScape 的计算化学助手，可以帮你：

- **建模**：用 SMILES 或名称建分子 3D 结构，搭晶体、切表面、放吸附分子、改原子
- **生成输入**：Gaussian 16、VASP、xTB/CREST、Multiwfn（会自动校验）
- **提交与跟踪**：上传到超算、拼接 POTCAR、sbatch 提交、看日志
- **解读与诊断**：读取 log/OUTCAR，指出报错原因和修改建议

在输入框里用 \`@文件名\` 引用项目文件；在编辑器里选中内容按 **Ctrl+K** 让我直接修改。我写文件或提交作业前都会先请你确认。`);
  restoring = false;
}
export const chatBusy = () => busy;
// Ctrl+K：对当前文件（或选中部分）提出修改要求，AI 用 edit_file 返回完整新内容并显示对比
export function inlineEdit(tab, selection, instruction) {
  const where = tab.remote ? 'remote:' + tab.path : relPath(state.root, tab.path);
  let msg = `请按要求修改文件 ${where}：${instruction}\n\n直接调用 edit_file 给出修改后的完整文件内容（path 用 ${where}），然后用一两句话说明改了什么。`;
  if (selection) msg += `\n\n需要重点修改的是第 ${selection.startLineNumber}-${selection.endLineNumber} 行。`;
  emit('show-chat');
  return send(msg, { display: `✎ ${tab.title}${selection ? `（第 ${selection.startLineNumber}-${selection.endLineNumber} 行）` : ''}：${instruction}` });
}
void esc; void debounce; void SOFTWARE; void detectKind;
