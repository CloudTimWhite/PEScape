// 测试用模拟 SSH 服务器：真实 bash 执行命令 + 基于临时目录的 SFTP + 假的 Slurm（sbatch/squeue/scancel/sacct）
// 也可单独运行：node test/mock-sshd.js 2222  → 用于界面端到端测试
import { fileURLToPath } from 'node:url';
import ssh2 from 'ssh2';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const { Server, utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = utils.sftp;

export function makeFakeCluster(root, { scheduler = 'slurm' } = {}) {
  const home = path.join(root, 'home', 'zhang');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const state = path.join(root, 'jobs.txt');
  fs.writeFileSync(state, '');
  const w = (n, s) => { fs.writeFileSync(path.join(bin, n), s); fs.chmodSync(path.join(bin, n), 0o755); };
  if (scheduler === 'lsf') {
  // 假的 LSF：bsub < job.sh（从标准输入读脚本）、bjobs（支持 -o 自定义格式）、bkill、bqueues、lshosts
  w('bsub', `#!/bin/bash
f=$(mktemp -p "$PWD" .bsub.XXXXXX); cat > "$f"
# 队列的 TASKLIMIT（测试时写入 lsf_tasklimit 文件）：申请核数超过上限时和真实 LSF 一样拒收
n=$(grep -m1 '^#BSUB -n' "$f" | awk '{print $3}'); lim=$(cat ${root}/lsf_tasklimit 2>/dev/null)
if [ -n "$lim" ] && [ -n "$n" ] && [ "$n" -gt "$lim" ]; then rm -f "$f"; echo "Too many tasks requested. Job not submitted." >&2; exit 255; fi
id=$(( 7100 + $(wc -l < ${state}) + 1 ))
name=$(grep -m1 '^#BSUB -J' "$f" | awk '{print $3}'); q=$(grep -m1 '^#BSUB -q' "$f" | awk '{print $3}')
[ -z "$(grep -m1 '^#BSUB' "$f")" ] && echo "warning: no #BSUB directives" >&2
echo "$id|\${name:-NONAME}|RUN|\${q:-normal}|1 second(s)" >> ${state}
( cd "$PWD" && LS_SUBCWD="$PWD" bash "$f" > "\${name:-NONAME}-$id.out" 2>&1; sed -i "s/^$id|\\(.*\\)|RUN|/$id|\\1|DONE|/" ${state}; rm -f "$f" ) > /dev/null 2>&1 &
echo "Job <$id> is submitted to queue <\${q:-normal}>."
`);
  w('bjobs', `#!/bin/bash
ids=""; fmt=0
while [ $# -gt 0 ]; do case "$1" in -u) shift;; -o) fmt=1; shift;; -a|-w|-noheader) ;; *) ids="$ids $1";; esac; shift; done
show() { if [ $fmt = 1 ]; then awk -F'|' '{print $1"|"$3"|"$4"|"$2"|"$5}'; else awk -F'|' '{print $1" zhang "$3" "$4" login01 cn01 "$2" Dec 14 10:00"}'; fi; }
if [ -n "$ids" ]; then for i in $ids; do grep "^$i|" ${state} | show; done; exit 0; fi
l=$(grep -v '|DONE|' ${state} | grep -v '|EXIT|')
[ -z "$l" ] && { echo "No unfinished job found" >&2; exit 0; }
echo "$l" | show
`);
  w('bkill', `#!/bin/bash
sed -i "s/^$1|\\(.*\\)|RUN|/$1|\\1|EXIT|/" ${state}; echo "Job <$1> is being terminated"
`);
  w('bqueues', `#!/bin/bash
if [ "$1" = "-l" ]; then
  q=\${2:-normal}; lim=$(cat ${root}/lsf_tasklimit 2>/dev/null)
  echo "QUEUE: $q"; echo "  -- For normal low priority jobs"; echo
  echo "PARAMETERS/STATISTICS"
  echo "PRIO NICE STATUS          MAX JL/U JL/P JL/H NJOBS  PEND   RUN SSUSP USUSP  RSV PJOBS"
  echo " 30   20  Open:Active       -  $(cat ${root}/lsf_userlimit 2>/dev/null || echo -)    -    -     0     0     0     0     0    0     0"
  echo; [ -n "$lim" ] && { echo " TASKLIMIT"; echo " 1  $lim"; echo; }
  echo "USERS: all"; echo "HOSTS:  all"; exit 0
fi
echo "QUEUE_NAME      PRIO STATUS          MAX JL/U JL/P JL/H NJOBS  PEND   RUN  SUSP"
echo "normal           30  Open:Active       -    -    -    -     0     0     0     0"
echo "short            40  Open:Active       -    -    -    -     0     0     0     0"
`);
  w('bhosts', `#!/bin/bash
m=$(cat ${root}/lsf_hostslots 2>/dev/null || echo 40)
echo "HOST_NAME          STATUS       JL/U    MAX  NJOBS    RUN  SSUSP  USUSP    RSV"
echo "cn01               ok              -     $m      0      0      0      0      0"
echo "cn02               ok              -     $m      0      0      0      0      0"
echo "cn03               unavail         -     $m      0      0      0      0      0"
`);
  w('bparams', `#!/bin/bash
echo "Default Queues:  normal"
echo "MBD_SLEEP_TIME used for calculations:  10 seconds"
`);
  w('lshosts', `#!/bin/bash
echo "HOST_NAME  type  model  cpuf ncpus maxmem maxswp server RESOURCES"
echo "cn01  X86_64  Intel  60.0  40  187.5G  4G  Yes (mg)"
echo "cn02  X86_64  Intel  60.0  40  187.5G  4G  Yes (mg)"
`);
  } else {
  w('sbatch', `#!/bin/bash
f="$1"; id=$(( 884200 + $(wc -l < ${state}) + 1 ))
name=$(grep -m1 '^#SBATCH -J' "$f" | awk '{print $3}')
echo "$id|\${name:-job}|RUNNING|0:01|1|32|cpu64|node01|$PWD" >> ${state}
( cd "$PWD" && bash "$f" > "\${name:-job}-$id.out" 2>&1; sed -i "s/^$id|\\(.*\\)|RUNNING|/$id|\\1|COMPLETED|/" ${state} ) > /dev/null 2>&1 &
echo "Submitted batch job $id"
`);
  w('squeue', `#!/bin/bash
grep -v COMPLETED ${state} | grep -v CANCELLED | cut -d'|' -f1-8
`);
  w('sacct', `#!/bin/bash
ids=$(echo "$*" | sed -n 's/.*-j \\([0-9,]*\\).*/\\1/p' | tr ',' ' ')
for i in $ids; do l=$(grep "^$i|" ${state}); [ -n "$l" ] && echo "$l" | awk -F'|' '{print $1"|"$2"|"$3"|"$4"|0:0"}'; done
`);
  w('scancel', `#!/bin/bash
sed -i "s/^$1|\\(.*\\)|RUNNING|/$1|\\1|CANCELLED|/" ${state}
`);
  }
  // 假的计算程序：g16 读入输入，输出一段“正常结束”的日志
  w('g16', `#!/bin/bash
inp=$(cat)
echo " Entering Gaussian System, Link 0=g16"
# 标题含 SLOWPATROL 时：逐步输出几何优化过程（用于测试运行中巡检）
if printf '%s' "$inp" | grep -q SLOWPATROL; then
  echo " ----------------------------------------------------------------------"
  echo " #p B3LYP/def2SVP Opt Freq"
  echo " ----------------------------------------------------------------------"
  for k in 1 2 3 4 5 6; do
    echo " SCF Done:  E(RB3LYP) =  -76.40\${k}00000000     A.U. after   10 cycles"
    echo " Maximum Force            0.00\${k}000     0.000450     NO "
    echo " RMS     Force            0.001000     0.000300     NO "
    echo " Maximum Displacement     0.010000     0.001800     NO "
    echo " RMS     Displacement     0.005000     0.001200     NO "
    echo " Step number   \${k} out of a maximum of   20"
    sleep 1
  done
  sleep 40
fi
echo " SCF Done:  E(RB3LYP) =  -76.4089700000     A.U. after    8 cycles"
echo " Normal termination of Gaussian 16 at $(date)."
`);
  w('formchk', '#!/bin/bash\ntouch "$2"\n');
  w('xtb', `#!/bin/bash
echo "   * xtb version 6.6.1 (fake)"
echo "   *** GEOMETRY OPTIMIZATION CONVERGED AFTER 5 ITERATIONS ***"
echo "          | TOTAL ENERGY               -5.070544440612 Eh   |"
echo "          | HOMO-LUMO GAP              14.616576831410 eV   |"
echo " * finished run on $(date)"
cp "$1" xtbopt.xyz
`);
  w('module', '#!/bin/bash\ntrue\n');
  // 假的 VASP / MPI / CREST / Multiwfn：用测试夹具模拟输出
  const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
  w('mpirun', '#!/bin/bash\nwhile [[ "$1" == -* ]]; do shift; shift; done\nexec "$@"\n');
  for (const v of ['vasp_std', 'vasp_gam']) w(v, `#!/bin/bash
[ -s POTCAR ] || { echo "POTCAR not found"; exit 1; }
echo " running on    1 total cores"
cp ${FX}/OUTCAR OUTCAR; cp ${FX}/OSZICAR OSZICAR; cp POSCAR CONTCAR
cat OSZICAR
`);
  w('crest', `#!/bin/bash
echo "       C R E S T"
echo " Conformer-Rotamer Ensemble Sampling Tool (fake)"
cp "$1" crest_best.xyz; cat "$1" "$1" "$1" > crest_conformers.xyz
echo " number of unique conformers for further calc            3"
printf "   1  -5.07054   0.000\n   2  -5.06900   0.966\n   3  -5.06500   3.476\n" > crest.energies
echo " CREST terminated normally."
`);
  w('Multiwfn', `#!/bin/bash\ncat > /dev/null\ncat ${FX}/multiwfn.out\n`);
  // 假的 POTCAR 库（只含 TITEL / ENMAX / ZVAL 三行，模拟真实格式的头部）
  for (const [el, en, zv] of [['Pt', '230.283', 10], ['C', '400.000', 4], ['O', '400.000', 6], ['H', '250.000', 1], ['Cu', '295.446', 11], ['Ni', '269.532', 10]]) {
    fs.mkdirSync(path.join(home, 'potpaw_PBE', el), { recursive: true });
    fs.writeFileSync(path.join(home, 'potpaw_PBE', el, 'POTCAR'), `  PAW_PBE ${el} fake\n   TITEL  = PAW_PBE ${el} fake\n   ENMAX  =  ${en}; ENMIN  =  100.000 eV\n   POMASS =   10.000; ZVAL   =   ${zv}.000    mass and valenz\n`);
  }
  fs.writeFileSync(path.join(home, '.bashrc'), `export PATH=${bin}:$PATH\nmodule() { true; }\n`);
  fs.writeFileSync(path.join(home, '.bash_profile'), `source ~/.bashrc\n`);
  return { home, bin, state };
}

export function startMockSSHD({ port = 0, password = 'secret', otp = null, scheduler = 'slurm', root = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-sshd-')) } = {}) {
  const cl = makeFakeCluster(root, { scheduler });
  // ssh2 生成的 ed25519 密钥偶尔（约千分之三）连自己都读不回来，测试会随机失败：读不回来就重新生成
  let hostKey; do hostKey = utils.generateKeyPairSync('ed25519').private; while (utils.parseKey(hostKey) instanceof Error);
  const clients = new Set();
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client); client.on('close', () => clients.delete(client));
    let pwOk = false;
    client.on('authentication', (ctx) => {
      if (ctx.username !== 'zhang') return ctx.reject();
      if (ctx.method === 'password' && ctx.password === password) { pwOk = true; return otp ? ctx.reject(['keyboard-interactive'], true) : ctx.accept(); }
      if (ctx.method === 'keyboard-interactive') {
        const prompts = [];
        if (!pwOk) prompts.push({ prompt: 'Password: ', echo: false });
        if (otp) prompts.push({ prompt: 'Verification code: ', echo: true });
        return ctx.prompt(prompts, 'Login', '', (answers) => {
          let k = 0;
          if (!pwOk) { if (answers[k++] !== password) return ctx.reject(); pwOk = true; }
          if (otp && answers[k] !== otp) return ctx.reject();
          ctx.accept();
        });
      }
      return ctx.reject(otp ? ['password', 'keyboard-interactive'] : ['password', 'keyboard-interactive']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        const env = { HOME: cl.home, USER: 'zhang', PATH: `${cl.bin}:/usr/bin:/bin`, LANG: 'C.UTF-8' };
        session.on('exec', (acc, _rej, info) => {
          const stream = acc();
          const p = spawn('bash', ['-c', info.command], { cwd: cl.home, env });
          p.stdout.pipe(stream, { end: false });
          p.stderr.pipe(stream.stderr, { end: false });
          p.on('close', (code) => { stream.exit(code ?? 0); stream.end(); });
        });
        session.on('pty', (acc) => acc && acc());
        session.on('window-change', (acc) => acc && acc());
        session.on('shell', (acc) => {
          const stream = acc();
          const p = spawn('bash', ['-i'], { cwd: cl.home, env: { ...env, PS1: '[zhang@mock ~]$ ' } });
          stream.pipe(p.stdin);
          p.stdout.pipe(stream, { end: false });
          p.stderr.pipe(stream, { end: false });
          p.on('close', () => { try { stream.exit(0); stream.end(); } catch { /* */ } });
        });
        session.on('sftp', (acc) => sftpServer(acc(), cl.home));
      });
    });
    client.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, root, ...cl, close: () => { for (const c of clients) { try { c.end(); } catch { /* */ } } server.close(); }, dropAll: () => { for (const c of clients) { try { c.end(); } catch { /* */ } } } })));
}

function attrsOf(st) { return { mode: st.mode, uid: st.uid, gid: st.gid, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) }; }

function sftpServer(sftp, home) {
  const handles = new Map(); let seq = 0;
  const H = (obj) => { const b = Buffer.alloc(4); b.writeUInt32BE(++seq); handles.set(seq, obj); return b; };
  const get = (h) => handles.get(h.readUInt32BE(0));
  const err = (id, e) => sftp.status(id, e?.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : e?.code === 'EACCES' ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE, e?.message);
  sftp.on('REALPATH', (id, p) => { const r = p === '.' || p === '' ? home : path.resolve(home, p); sftp.name(id, [{ filename: r, longname: r, attrs: {} }]); });
  for (const ev of ['STAT', 'LSTAT']) sftp.on(ev, (id, p) => { try { sftp.attrs(id, attrsOf(ev === 'STAT' ? fs.statSync(p) : fs.lstatSync(p))); } catch (e) { err(id, e); } });
  sftp.on('FSTAT', (id, h) => { const o = get(h); try { sftp.attrs(id, attrsOf(fs.fstatSync(o.fd))); } catch (e) { err(id, e); } });
  sftp.on('OPENDIR', (id, p) => { try { const names = fs.readdirSync(p); sftp.handle(id, H({ dir: p, names, done: false })); } catch (e) { err(id, e); } });
  sftp.on('READDIR', (id, h) => {
    const o = get(h);
    if (!o || o.done) return sftp.status(id, STATUS_CODE.EOF);
    o.done = true;
    sftp.name(id, o.names.map(n => { const st = fs.lstatSync(path.join(o.dir, n)); return { filename: n, longname: n, attrs: attrsOf(st) }; }));
  });
  sftp.on('OPEN', (id, p, flags) => {
    try {
      const f = utils.sftp.flagsToString(flags) || 'r';
      const fd = fs.openSync(p, f);
      sftp.handle(id, H({ fd }));
    } catch (e) { err(id, e); }
  });
  sftp.on('READ', (id, h, offset, len) => {
    const o = get(h);
    const b = Buffer.alloc(len);
    const n = fs.readSync(o.fd, b, 0, len, offset);
    if (!n) return sftp.status(id, STATUS_CODE.EOF);
    sftp.data(id, b.subarray(0, n));
  });
  sftp.on('WRITE', (id, h, offset, data) => { const o = get(h); fs.writeSync(o.fd, data, 0, data.length, offset); sftp.status(id, STATUS_CODE.OK); });
  sftp.on('CLOSE', (id, h) => { const o = get(h); if (o?.fd != null) fs.closeSync(o.fd); handles.delete(h.readUInt32BE(0)); sftp.status(id, STATUS_CODE.OK); });
  sftp.on('MKDIR', (id, p) => { try { fs.mkdirSync(p); sftp.status(id, STATUS_CODE.OK); } catch (e) { err(id, e); } });
  sftp.on('RMDIR', (id, p) => { try { fs.rmdirSync(p); sftp.status(id, STATUS_CODE.OK); } catch (e) { err(id, e); } });
  sftp.on('REMOVE', (id, p) => { try { fs.unlinkSync(p); sftp.status(id, STATUS_CODE.OK); } catch (e) { err(id, e); } });
  sftp.on('RENAME', (id, a, b) => { try { fs.renameSync(a, b); sftp.status(id, STATUS_CODE.OK); } catch (e) { err(id, e); } });
  sftp.on('SETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
  sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
}

// 直接运行：启动一个常驻的模拟服务器
if (process.argv[1] && process.argv[1].endsWith('mock-sshd.js')) {
  const port = +(process.argv[2] || 2222);
  startMockSSHD({ port, otp: process.argv[3] && process.argv[3] !== '-' ? process.argv[3] : null, scheduler: process.argv[4] || 'slurm' }).then(s => console.log(`mock sshd on 127.0.0.1:${s.port}, user zhang / secret, home ${s.home}`));
}
