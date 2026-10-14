import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'

test('frozen Windows launchers use the installed helper through CommonJS and ESM without rewriting the capture', {skip: process.platform !== 'linux'}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-dispatch-'))
  try {
    const cache = join(root, 'cache'), installed = join(root, 'installed')
    await mkdir(cache); await mkdir(installed)
    const original = join(cache, 'job-' + 'a'.repeat(64) + '.exe')
    const target = join(installed, 'job-' + 'b'.repeat(64) + '.exe')
    const originalBytes = '#!/bin/sh\nexit 42\n', targetBytes = '#!/bin/sh\nprintf "installed:%s:%s:%s\\n" "$1" "$2" "$3"\n'
    await writeFile(original, originalBytes, {mode: 0o755})
    await writeFile(target, targetBytes, {mode: 0o755})
    const unrelated = join(root, 'job-' + 'c'.repeat(64) + '.exe')
    await writeFile(unrelated, originalBytes, {mode: 0o755})
    const worker=join(root,'worker.mjs')
    await writeFile(worker, `import {spawnSync} from 'node:child_process';
      const result=spawnSync(process.argv[2],['5000','directory','command'],{encoding:'utf8'});
      const message={status:result.status,output:result.stdout,leaked:process.env.UNIT_PARENT_SECRET!==undefined};
      if(process.send)process.send(message);else console.log(JSON.stringify(message));`)
    const receipt = join(root, 'receipt.json')
    await writeFile(receipt, JSON.stringify({protocol:'berry-workload-job/v1', cacheDirectory:cache, hostExecutable:target,
      sha256:createHash('sha256').update(targetBytes).digest('hex')}))
    const program = `import {spawn, spawnSync, execFile, execFileSync, fork} from 'node:child_process';
      import {createRequire} from 'node:module'; import {readFileSync} from 'node:fs'; import assert from 'node:assert/strict'; import {promisify} from 'node:util';
      const original=process.argv[1], args=['5000','directory','command'];
      assert.equal(spawnSync(original,args,{encoding:'utf8'}).stdout,'installed:5000:directory:command\\n');
      assert.equal(execFileSync(original,args,{encoding:'utf8'}),'installed:5000:directory:command\\n');
      assert.equal(createRequire(import.meta.url)('node:child_process').spawnSync(original,args,{encoding:'utf8'}).status,0);
      await new Promise((resolve,reject)=>execFile(original,args,(error,stdout)=>error?reject(error):(assert.match(stdout,/^installed:/),resolve())));
      const promised=promisify(execFile)(original,args,{encoding:'utf8'});
      assert.ok(promised.child?.pid);assert.deepEqual(await promised,{stdout:'installed:5000:directory:command\\n',stderr:''});
      const ordinary=await promisify(execFile)(process.execPath,['-e','process.stdout.write("out");process.stderr.write("err")'],{encoding:'utf8'});
      assert.deepEqual(ordinary,{stdout:'out',stderr:'err'});
      await new Promise((resolve,reject)=>{const child=spawn(original,args);child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error('wrong helper')))});
      assert.equal(spawnSync(original,[],{encoding:'utf8'}).status,42);
      assert.equal(spawnSync(process.argv[2],args,{encoding:'utf8'}).status,42);
      const message=await new Promise((resolve,reject)=>{const child=fork(process.argv[3],[original],{execArgv:[],env:{PATH:process.env.PATH,BERRY_WORKLOAD_ID:process.env.BERRY_WORKLOAD_ID},silent:true});child.on('error',reject);child.on('message',resolve);child.on('exit',code=>{if(code)reject(Error('fork failed'))})});
      assert.deepEqual(message,{status:0,output:'installed:5000:directory:command\\n',leaked:false});
      const filtered={PATH:process.env.PATH,BERRY_WORKLOAD_ID:process.env.BERRY_WORKLOAD_ID};
      const affinity=readFileSync('/proc/self/status','utf8').match(/^Cpus_allowed_list:\\s*(.+)$/m)[1];
      for(const [command,parameters] of [[process.execPath,[process.argv[3],original]],['/usr/bin/taskset',['-c',affinity,process.execPath,process.argv[3],original]]]) {
        const child=spawnSync(command,parameters,{encoding:'utf8',env:filtered});
        assert.equal(child.status,0,child.stderr);
        assert.deepEqual(JSON.parse(child.stdout),message);
      }
      const spawned=await new Promise((resolve,reject)=>{let output='';const child=spawn(process.execPath,[process.argv[3],original],{env:filtered});child.stdout.on('data',part=>output+=part);child.on('error',reject);child.on('close',code=>code===0?resolve(JSON.parse(output)):reject(Error('spawn failed')))});
      assert.deepEqual(spawned,message);
      console.log('passed');`
    const run = spawnSync(process.execPath, ['--require', resolve('evals/host/windows-job.cjs'), '--input-type=module', '-e', program, original, unrelated, worker],
      {encoding:'utf8', env:{...process.env, BERRY_WORKLOAD_WINDOWS_JOB:receipt,BERRY_WORKLOAD_ID:'dispatch-test',UNIT_PARENT_SECRET:'must-not-cross'}, timeout:10000})
    assert.equal(run.status, 0, run.stdout + run.stderr)
    assert.match(run.stdout, /passed/)
    assert.match(run.stderr, /Windows workload helper selected from installed host/)
    assert.equal(await readFile(original, 'utf8'), originalBytes)
    await writeFile(target, targetBytes+'# changed\n')
    const refused = spawnSync(process.execPath, ['--require', resolve('evals/host/windows-job.cjs'), '--input-type=module', '-e', program, original, unrelated],
      {encoding:'utf8', env:{...process.env, BERRY_WORKLOAD_WINDOWS_JOB:receipt}, timeout:10000})
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /differs from its delivery receipt/)
  } finally {await rm(root, {recursive:true, force:true})}
})
