import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {SystemClock} from '../adapters/clock/system.ts'
import {Process} from '../adapters/process/process.ts'

const clock = new SystemClock()
const environment = { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }

test('a failed output observer retains its cause after confirmed process termination', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-process-failure-'))
  const failure = new Error('Output observer failed', {cause: Object.assign(new Error('Write failed'), {code: 'ENOSPC'})})
  const child = new Process({command: process.execPath, args: ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"],
    cwd: root, timeout: 15000, bytes: 4096}, environment, clock, async () => {throw failure})
  t.after(async () => {try {await child.stop(); await child.done.catch(() => {})} finally {await rm(root, {recursive: true, force: true})}})
  await child.ready
  await assert.rejects(child.done, error => error === failure)
  assert.equal(child.status.state, 'exited', 'An operation failure does not erase confirmed termination')
  assert.equal(child.cleanupFailure, undefined)
  assert.match(child.status.reason!, /Output observer failed; caused by Error: Write failed \(ENOSPC\)/)
})

test('Windows refuses a process without cleanup authority before creating its side effect', {skip:process.platform!=='win32'}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'berry-cleanup-admission-')), marker=join(root,'unexpected.txt')
  t.after(()=>rm(root,{recursive:true,force:true}))
  assert.throws(()=>new Process({command:process.execPath,args:['-e',"require('node:fs').writeFileSync('unexpected.txt','effect')"],
    cwd:root,timeout:5000,bytes:1024},{},clock),/requires SystemRoot before launch/)
  await clock.wait(200)
  await assert.rejects(readFile(marker),{code:'ENOENT'})
  const accepted=new Process({command:process.execPath,args:['-e','process.stdin.resume()'],cwd:root,timeout:5000,bytes:1024},environment,clock)
  t.after(async()=>{await accepted.stop();await accepted.done})
  await accepted.ready;await accepted.stop();await accepted.done
  assert.equal(accepted.cleanupFailure,undefined)
})
