// POTCAR 库查找、缺失解析、作业脚本改写，以及“先写临时文件、成功才替换”的拼接命令
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { potcarFindScript, rankPotcarLibs, missingPotcarFiles, potcarCheckScript, parseMissing, retargetPotcar } from '../src/core/potcar.js';
import { potcarPlan } from '../src/core/vasp.js';
import { vaspScript } from '../src/core/scheduler.js';

const noBash = process.platform === 'win32' || spawnSync('bash', ['-c', 'true']).status !== 0;
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qf-pot-')));
const lib = (dir, els = ['H', 'C', 'O']) => { for (const e of els) { fs.mkdirSync(path.join(dir, e), { recursive: true }); fs.writeFileSync(path.join(dir, e, 'POTCAR'), `  PAW_PBE ${e} fake\n   TITEL  = PAW_PBE ${e} fake\n   ENMAX  =  400.000; ENMIN  =  300.000 eV\n`); } return dir; };
const bash = (script, env = {}, cwd) => spawnSync('bash', ['-c', script], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env }, timeout: 60000 });

test('POTCAR 库排序：vaspkit > 环境变量 > 常见位置 > 搜索；PBE 优先，LDA / GW 排最后；去重', () => {
  const r = rankPotcarLibs([
    'find /share/apps/vasp/potpaw_LDA.54',
    'glob /home/u/potpaw_GGA',
    'find /share/apps/vasp/potpaw_PBE.54',
    'glob /home/u/potpaw_PBE',
    'env /opt/pp/potpaw_PBE.64/',
    'vaspkit /home/u/POTCAR/PAW',
    'glob /home/u/potpaw_PBE',
    'noise line',
  ].join('\n'));
  assert.deepEqual(r.map(x => x.path), ['/home/u/POTCAR/PAW', '/opt/pp/potpaw_PBE.64', '/home/u/potpaw_PBE', '/home/u/potpaw_GGA', '/share/apps/vasp/potpaw_PBE.54', '/share/apps/vasp/potpaw_LDA.54']);
  assert.match(r[0].label, /vaspkit/);
  assert.deepEqual(rankPotcarLibs(''), []);
});

test('从 cat 报错中取出缺少的 POTCAR（用户实际遇到的报错）', () => {
  const err = 'cat: /share/home/zhangsan/potpaw_PBE/O/POTCAR: No such file or directory\ncat: /share/home/zhangsan/potpaw_PBE/C/POTCAR: No such file or directory\ncat: /share/home/zhangsan/potpaw_PBE/H/POTCAR: No such file or directory';
  const m = missingPotcarFiles(err);
  assert.deepEqual(m.map(x => x.name), ['O', 'C', 'H']);
  assert.equal(m[1].file, '/share/home/zhangsan/potpaw_PBE/C/POTCAR');
  assert.deepEqual(missingPotcarFiles(''), []);
});

test('作业脚本里的 POTCAR 拼接行改成新路径；没有这一行时不改动', () => {
  const old = potcarPlan(['C', 'H'], { root: '/old/potpaw_PBE' }).command;
  const neu = potcarPlan(['C', 'H'], { root: '/share/apps/potpaw_PBE.54' }).command;
  const s = vaspScript({ scheduler: 'slurm', coresPerNode: 32 }, { name: 't', potcarCmd: old });
  const s2 = retargetPotcar(s, neu);
  assert.ok(s2.includes('[ -s POTCAR ] || ' + neu) && !s2.includes('/old/potpaw_PBE'));
  assert.equal(s2.split('\n').length, s.split('\n').length);
  assert.equal(retargetPotcar('#!/bin/bash\necho hi\n', neu), '#!/bin/bash\necho hi\n');
  // 路径里的 $ 不会被当成替换模式
  assert.ok(retargetPotcar(s, 'cat $HOME/p/C/POTCAR > POTCAR').includes('$HOME/p/C/POTCAR'));
  assert.equal(potcarCheckScript('/x/', ['C', 'Ti_sv']), '[ -f "/x/C/POTCAR" ] || echo "MISSING C"; [ -f "/x/Ti_sv/POTCAR" ] || echo "MISSING Ti_sv"; true');
  assert.deepEqual(parseMissing('MISSING Ti_sv\nMISSING C\n'), ['Ti_sv', 'C']);
});

test('拼接命令：缺元素时失败且不留下空的 POTCAR，已有的 POTCAR 保持不变；成功时按顺序合并', { skip: noBash }, () => {
  const home = tmp(), work = tmp();
  const good = lib(path.join(home, 'potpaw_PBE'));
  // 缺元素：失败、不生成 POTCAR
  let r = bash(potcarPlan(['C', 'H', 'O'], { root: path.join(home, 'nope') }).command, {}, work);
  assert.notEqual(r.status, 0);
  assert.ok(!fs.existsSync(path.join(work, 'POTCAR')) && !fs.existsSync(path.join(work, 'POTCAR.qf.tmp')));
  // 部分元素存在也不行（以前会留下缺元素的 POTCAR，下次提交时被 [ -s POTCAR ] 跳过）
  const half = lib(path.join(home, 'half'), ['O']);
  r = bash(potcarPlan(['O', 'C', 'H'], { root: half }).command, {}, work);
  assert.notEqual(r.status, 0);
  assert.ok(!fs.existsSync(path.join(work, 'POTCAR')));
  // 成功
  r = bash(potcarPlan(['O', 'C', 'H'], { root: good }).command, {}, work);
  assert.equal(r.status, 0, r.stderr);
  const t = fs.readFileSync(path.join(work, 'POTCAR'), 'utf8');
  assert.deepEqual([...t.matchAll(/TITEL\s+=\s+PAW_PBE (\w+)/g)].map(m => m[1]), ['O', 'C', 'H']);
  // 之后再用错的路径：失败，但已有的 POTCAR 保留
  r = bash(potcarPlan(['O', 'C', 'H'], { root: path.join(home, 'nope') }).command, {}, work);
  assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(path.join(work, 'POTCAR'), 'utf8'), t);
  // 作业脚本里的写法（[ -s POTCAR ] || …）在 POTCAR 已存在时什么都不做、不报错
  r = bash(`[ -s POTCAR ] || ${potcarPlan(['O'], { root: path.join(home, 'nope') }).command}; echo rc=$?`, {}, work);
  assert.match(r.stdout, /rc=0/); assert.equal(r.stderr, '');
});

test('查找脚本：读 ~/.vaspkit 的 PBE_PATH（含 ~ 与行尾注释）', { skip: noBash }, () => {
  const home = tmp();
  lib(path.join(home, 'POTCAR', 'PBE'));
  fs.writeFileSync(path.join(home, '.vaspkit'), 'LDA_PATH                      =     ~/POTCAR/LDA       # Path of LDPOTCAR\nPBE_PATH                      =     ~/POTCAR/PBE       # Path of PBE potential\n');
  const r = bash(potcarFindScript({ timeout: 10 }), { HOME: home });
  const libs = rankPotcarLibs(r.stdout);
  assert.equal(libs[0]?.path, path.join(home, 'POTCAR', 'PBE'), r.stdout + r.stderr);
  assert.equal(libs[0].source, 'vaspkit');
});

test('查找脚本：环境变量 VASP_PP_PATH 与常见位置；不存在的目录不列出', { skip: noBash }, () => {
  const home = tmp(), pp = tmp();
  lib(path.join(pp, 'potpaw_PBE.54'));
  lib(path.join(home, 'software', 'potpaw_PBE'));
  fs.mkdirSync(path.join(home, 'potpaw_empty'));     // 空目录：不算
  fs.writeFileSync(path.join(home, '.vaspkit'), 'PBE_PATH = ~/does/not/exist\n');   // 指向不存在的目录：忽略
  const r = bash(potcarFindScript({ timeout: 10 }), { HOME: home, VASP_PP_PATH: pp });
  const paths = rankPotcarLibs(r.stdout).map(x => x.path);
  assert.deepEqual(paths, [path.join(pp, 'potpaw_PBE.54'), path.join(home, 'software', 'potpaw_PBE')], r.stdout);
});

test('查找脚本：前面都没有时，在目录树里找含 H/POTCAR 的库（名字随意）', { skip: noBash }, () => {
  const home = tmp();
  lib(path.join(home, 'group', 'vasp', 'pseudo', 'PAW_PBE_64'));
  const r = bash(potcarFindScript({ timeout: 20 }), { HOME: home });
  const libs = rankPotcarLibs(r.stdout);
  assert.ok(libs.some(l => l.path === path.join(home, 'group', 'vasp', 'pseudo', 'PAW_PBE_64') && l.source === 'find'), r.stdout);
});
