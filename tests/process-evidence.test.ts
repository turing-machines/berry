import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs, {mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir, unlink, rename} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {createServer} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ProcessOwners, ownerRead, type OwnerIdentity} from '../components/computer/owner.ts'
import {Reset} from '../composition/reset.ts'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {address} from '../machine/memory/value.ts'

import {TestClock} from './helpers.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'

const token='a'.repeat(64),version='accepted-version'
const identity=(cwd:string)=>({token,version,context:{cwd,deadline:1000}})
const observation={stdout:'retained output',stderr:'',cursor:1,more:false,state:'exited',exitCode:0,signal:null,timedOut:false,truncated:false}
const journal=()=>({token,version,finished:true,offset:0,pages:[{after:0,value:observation}],observation})

test('reset stops an original durable process left by another backend without relaunching it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-reset-live-owner-')), owners = join(root, 'owners')
  const environment = Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'PATH'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const computer = new LocalComputerResource('computer', environment, new SystemClock(), undefined, undefined, owners)
  const handle = await computer.own('original', {command: process.execPath,
    args: ['-e', "require('fs').appendFileSync('starts', 'once\\n');setInterval(()=>{},1000)"], cwd: root, timeout: 15000, bytes: 4096})
  t.after(async () => {await handle.stop().catch(() => {}); await handle.done.catch(() => {}); await rm(root, {recursive: true, force: true})})
  for (let attempt = 0; ; attempt++) {
    try {assert.equal(await readFile(join(root, 'starts'), 'utf8'), 'once\n'); break}
    catch {assert.ok(attempt < 100); await delay(20)}
  }
  // No original runtime handle is handed to Reset. Only its private persisted
  // identity can authorize recovery; an ordinary backend restart loses handles.
  await ProcessOwners.erase(owners)
  assert.equal(await readFile(join(root, 'starts'), 'utf8'), 'once\n')
  await assert.rejects(readdir(owners), {code: 'ENOENT'})
  await handle.done
})

test('reset joins independent original stops and preserves all evidence on a refused cleanup', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-reset-owner-stop-'))
  let stops = 0, release!: () => void
  const both = new Promise<void>(resolve => {release = resolve})
  const server = createServer((request, response) => {void (async () => {
    assert.equal(request.headers.authorization, 'Bearer ' + token)
    const input = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString())
    response.setHeader('x-berry-owner', token)
    if (input.action === 'stop') {
      if (++stops === 2) release()
      await both
      response.writeHead(503); response.end(JSON.stringify({error: 'controlled cleanup refusal'}))
    } else response.end(JSON.stringify({value: {...journal(), finished: false, observation: {...observation, state: 'running'}}}))
  })().catch(error => response.destroy(error))})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {release(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, {recursive: true, force: true})})
  for (const name of ['a', 'b']) {
    const directory = join(root, name.repeat(64)); await mkdir(directory, {mode: 0o700})
    await writeFile(join(directory, 'owner.json'), JSON.stringify({...identity(root), port: (server.address() as {port: number}).port}))
    await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal(), finished: false, observation: {...observation, state: 'running'}}))
  }
  await assert.rejects(ProcessOwners.erase(root), /unconfirmed process owner/)
  assert.equal(stops, 2)
  assert.equal((await readdir(root)).length, 2, 'Failure must retain every original journal')
})

test('process stop allows the original bounded cleanup to finish beyond the observation timeout', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-owner-slow-stop-'))
  const directory = join(root, address('original').slice(7))
  await mkdir(directory, {mode: 0o700})
  let finished = false, stops = 0
  const server = createServer((request, response) => {void (async () => {
    assert.equal(request.headers.authorization, 'Bearer ' + token)
    const input = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString())
    response.setHeader('x-berry-owner', token)
    if (input.action === 'stop') {
      stops++
      await delay(3200) // Valid cleanup can exceed a status observation's three seconds.
      finished = true
      response.end(JSON.stringify({value: {stopped: true}}))
    } else {
      assert.equal(input.action, 'status')
      response.end(JSON.stringify({value: {...journal(), finished,
        observation: {...observation, state: finished ? 'exited' : 'running'}}}))
    }
  })().catch(error => {response.writeHead(500); response.end(JSON.stringify({error: String(error)}))})})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, {recursive: true, force: true})
  })
  await writeFile(join(directory, 'owner.json'), JSON.stringify({...identity(root), port: (server.address() as {port: number}).port}))
  const owners = new ProcessOwners(root, {version, component: 'computer', directory: root, environment: {}}, new SystemClock())
  const handle = await owners.attach('original')
  const stopping = handle.stop()
  assert.equal(handle.stop(), stopping, 'Concurrent cleanup shares its original acknowledgement')
  await stopping
  await handle.done
  assert.equal(stops, 1, 'Cleanup is dispatched once; waiting never repeats the original command')
  assert.equal(handle.finished, true)
  assert.equal(handle.cleanupFailure, undefined)
  assert.equal((await handle.read()).state, 'exited')
})

test('process evidence reads an atomically published regular file after metadata inspection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-race-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'journal.json'), replacement = join(directory, 'replacement.json')
  await writeFile(path, JSON.stringify(journal()))
  const published = {...journal(), offset: 1}
  await writeFile(replacement, JSON.stringify(published))
  const inspect = fs.lstat
  let replaced = false
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
    const original = await inspect(...args)
    if (args[0] === path && !replaced) {replaced = true; await rename(replacement, path)}
    return original
  })
  syncBuiltinESMExports()
  try {assert.deepEqual(await ownerRead(path), published)}
  finally {t.mock.restoreAll(); syncBuiltinESMExports()}
})

test('process evidence refuses a symlink substituted after metadata inspection', {skip: process.platform === 'win32'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-link-race-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'journal.json'), external = join(directory, 'external.json')
  await writeFile(path, JSON.stringify(journal()))
  await writeFile(external, JSON.stringify(journal()))
  const inspect = fs.lstat
  let replaced = false
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
    const original = await inspect(...args)
    if (args[0] === path && !replaced) {replaced = true; await unlink(path); await symlink(external, path)}
    return original
  })
  syncBuiltinESMExports()
  try {await assert.rejects(ownerRead(path), {code: 'ELOOP'})}
  finally {t.mock.restoreAll(); syncBuiltinESMExports()}
})

for(const fault of ['version','token','missing','shape','unfinished','unknown','cleanup','oversized','record-symlink','directory-symlink','unknown-field','invalid-page','invalid-identity','pending-start'])
test(`reset retains invalid original process evidence outside the fresh generation: ${fault}`,
  {skip: process.platform === 'win32' && fault === 'record-symlink' ? 'File symlinks require Windows privilege; directory junctions are checked separately' : false},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-process-evidence-')),state=join(directory,'machine.sqlite')
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const history=await History.open(new FileStore(state),()=> 'evidence-machine')
  await history.commit(history.revision,[{type:'fixture'}],['original history']);await history.close()
  await mkdir(join(directory,'workspace'));await writeFile(join(directory,'workspace','keep'),'original workspace')
  const owners=state+'.processes',id='command:evidence',root=join(owners,address(id).slice(7)),record=join(root,'journal.json')
  await mkdir(root,{recursive:true,mode:0o700})
  await writeFile(join(root,'owner.json'),JSON.stringify(identity(directory)))
  const value={...journal(),...(fault==='version'?{version:'different'}:fault==='token'?{token:'b'.repeat(64)}:
    fault==='unfinished'?{finished:false}:fault==='unknown'?{observation:{...observation,state:'unknown'}}:
    fault==='cleanup'?{cleanupFailure:'unconfirmed release'}:fault==='shape'?{finished:'true'}:
    fault==='unknown-field'?{newFormat:2}:fault==='invalid-page'?{pages:[{after:0,value:{state:'exited'}}]}:{})}
  await writeFile(record,JSON.stringify(value))
  if(fault==='invalid-identity')await writeFile(join(root,'owner.json'),JSON.stringify({...identity(directory),token:'invalid'}))
  if(fault==='pending-start')await mkdir(join(root,'starting'))
  if(fault==='missing')await unlink(record)
  if(fault==='oversized')await writeFile(record,' '.repeat(8*1024*1024+1))
  if(fault==='record-symlink'){const external=join(directory,'external');await writeFile(external,JSON.stringify(journal()));await unlink(record);await symlink(external,record)}
  if(fault==='directory-symlink'){await rm(root,{recursive:true});const external=join(directory,'external');await mkdir(external);await writeFile(join(external,'owner.json'),JSON.stringify(identity(directory)));await writeFile(join(external,'journal.json'),JSON.stringify(journal()));await symlink(external,root,process.platform === 'win32' ? 'junction' : 'dir')}
  const reset=new Reset(directory);reset.request('evidence-machine',0)
  await reset.complete()
  assert.equal(reset.pending,false)
  assert.deepEqual(await readdir(join(directory,'workspace')),[])
  assert.ok((await readdir(join(directory,'reset-discard','0','processes'))).includes(address(id).slice(7)))
  if(fault==='record-symlink')assert.equal(await readFile(join(directory,'external'),'utf8'),JSON.stringify(journal()))
  if(fault==='directory-symlink')assert.equal(await readFile(join(directory,'external','journal.json'),'utf8'),JSON.stringify(journal()))
  const retained=await History.open(new FileStore(state),()=>assert.fail('Must retain original history'))
  assert.equal(retained.generation,2);assert.equal(retained.has(address('original history')),false);await retained.close()
})

test('conflicting completed records remain active and cannot be replaced or pruned',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-process-capacity-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const owners=new ProcessOwners(directory,{version,component:'fixture',directory,environment:{}},new SystemClock())
  for(let index=0;index<128;index++){
    const root=join(directory,address('service:'+index).slice(7));await mkdir(root,{mode:0o700})
    await writeFile(join(root,'owner.json'),JSON.stringify({...identity(directory),context:{cwd:directory,deadline:null}}))
    await writeFile(join(root,'journal.json'),JSON.stringify({...journal(),version:'conflicting'}))
  }
  await assert.rejects(owners.inspect('service:0'),/identity mismatch/)
  assert.equal((await owners.active()).size,128)
  const launch={command:'must-not-run',cwd:directory,timeout:1000,bytes:1024}
  await assert.rejects(owners.start('service:0',launch,[],[]))
  await assert.rejects(owners.start('service:new',launch,[],[]),/capacity/)
  assert.equal((await readdir(directory)).length,128)
})

test('attachment rejects an apparently finished journal whose original identity was not accepted', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-owner-recovery-evidence-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directory = join(root, address('original').slice(7))
  await mkdir(directory, {mode: 0o700})
  const identity: OwnerIdentity = {token: 'a'.repeat(64), version: 'original', context: {cwd: root, deadline: null}}
  await writeFile(join(directory, 'owner.json'), JSON.stringify(identity))
  await writeFile(join(directory, 'journal.json'), JSON.stringify({token: identity.token, version: 'different', offset: 0, pages: [], finished: true,
    observation: {stdout: 'unaccepted', stderr: '', cursor: 0, more: false, state: 'exited', exitCode: 0, signal: null, timedOut: false, truncated: false}}))
  const owners = new ProcessOwners(root, {version: 'original', component: 'computer', directory: root, environment: {}}, new TestClock())
  const handle = await owners.attach('original')
  await assert.rejects(handle.done, /unavailable/)
  assert.equal((await handle.read()).state, 'unknown')
  assert.equal((await handle.read()).stdout, '')
  await assert.rejects(owners.start('original', {command: 'must-not-run', cwd: root, timeout: 100, bytes: 1024}, [], []), /identity mismatch/)
  assert.equal(JSON.parse(await readFile(join(directory, 'journal.json'), 'utf8')).version, 'different')
})
