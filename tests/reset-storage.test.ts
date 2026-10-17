import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {State,stateUpdates} from '../machine/history/state.ts'
import {SqliteStore} from '../adapters/stores/sqlite.ts'
import {address,encode} from '../machine/memory/value.ts'
import {createRecord} from '../machine/history/record.ts'
import type {Commit} from '../machine/history/store.ts'

test('reset storage survives each publication boundary and excludes another writer across rename',async t=>{
 for(const mode of ['before-intent','after-intent','after-retire','after-publish'])await t.test(mode,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-reset-storage-')),path=join(directory,'machine.sqlite')
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const history=await History.open(new FileStore(path),()=> 'reset-storage')
  const state=new State(history),setup=Array.from({length:16},(_,i)=>({namespace:'configuration',key:'item-'+i,version:0,value:{text:'Shared configured program\n'.repeat(500),index:i}}))
  await state.setBatch(setup)
  await history.commit(history.revision,[{type:'fixture'}],['discarded data'])
  const generation=history.revision,records=await history.replacement(stateUpdates(setup),setup.map(item=>item.value),[])
  const prepared=join(directory,'prepared.json')
  await writeFile(prepared,JSON.stringify(records))
  await history.close()
  const child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/reset-storage-process.ts',import.meta.url)),mode,path,prepared],{stdio:['ignore','pipe','pipe']})
  t.after(()=>{child.kill('SIGKILL')})
  let diagnostics=''
  child.stderr.on('data',chunk=>{diagnostics+=String(chunk)})
  await new Promise<void>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('Missing checkpoint: '+diagnostics)),10000)
   child.once('exit',code=>{clearTimeout(timer);reject(Error('Fixture exited '+code+': '+diagnostics))})
   child.once('error',error=>{clearTimeout(timer);reject(error)})
   child.stdout.once('data',chunk=>{clearTimeout(timer);String(chunk).includes('checkpoint')?resolve():reject(Error('Invalid checkpoint'))})
  })
  const second=spawnSync(process.execPath,[fileURLToPath(new URL('./fixtures/storage-process.ts',import.meta.url)),'open',path],{encoding:'utf8',timeout:5000})
  const observation=JSON.stringify({status:second.status,signal:second.signal,error:second.error?.message,stderr:second.stderr})
  assert.equal(second.signal,null,'The competing writer must refuse normally, not crash: '+observation)
  assert.equal(second.error,undefined,'The competing writer must finish its observation: '+observation)
  assert.notEqual(second.status,0);assert.match(second.stderr,/locked/,observation)
  const exited=once(child,'exit');child.kill('SIGKILL');await exited
  const reopened=await History.open(new FileStore(path),()=>assert.fail('Original identity must survive'))
  assert.equal(reopened.machineId,'reset-storage')
  assert.equal(reopened.generation,mode==='before-intent'?0:generation+1)
  const restored=new State(reopened)
  for(const item of setup)assert.deepEqual((await restored.get(item.namespace,item.key)).value,item.value,'Every published generation includes all retained State')
  assert.equal(reopened.has(address('discarded data')),mode==='before-intent')
  if(mode==='before-intent')assert.deepEqual(reopened.commits.at(-1)!.events,[{type:'accepted-before-reset'}])
  await reopened.commit(reopened.revision,[{type:'after-recovery'}])
  await reopened.close()
 })
})

test('close captures final State after accepted writes and rejects new admission before capture',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'berry-close-capture-')),path=join(directory,'machine.sqlite')
 t.after(()=>rm(directory,{recursive:true,force:true}))
 const history=await History.open(new FileStore(path),()=> 'close-capture'),state=new State(history)
 const accepted=state.set('configuration','value',0,'accepted')
 let captured=false
 const closing=history.close(async()=>{
  assert.equal((await state.get('configuration','value')).value,'accepted')
  await assert.rejects(state.set('configuration','other',0,'late'),/unavailable/)
  captured=true
 })
 await accepted;await closing;assert.equal(captured,true)
 const reopened=await History.open(new FileStore(path),()=>assert.fail())
 assert.equal((await new State(reopened).get('configuration','other')).value,null)
 await reopened.close()
})

test('replacement recovery refuses a changed original, foreign database or altered origin without erasing either file',async t=>{
 for(const fault of ['original-head','foreign-original','foreign-replacement','origin'])await t.test(fault,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-reset-boundary-')),path=join(directory,'machine.sqlite')
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const history=await History.open(new FileStore(path),()=> 'reset-boundary')
  await history.commit(history.revision,[{type:'fixture'}],['private original'])
  const previous=address(history.commits.at(-1)!)
  await history.close()
  const commit={version:1,machineId:'reset-boundary',sequence:2,previous:null,events:[],values:[]} satisfies Commit
  const record=encode(createRecord(commit,{},()=>false))
  const staged=new SqliteStore(path+'.reset-new')
  staged.initialize([{sequence:2,record}]);staged.close()
  if(fault==='origin')commit.machineId='tampered'
  const {blocks:_,...stored}=createRecord(commit,{},()=>false)
  await writeFile(path+'.reset',JSON.stringify({sequence:2,previous,record:fault==='origin'?encode({...createRecord(commit,{},()=>false),hash:address('wrong')}):record,
    last:2,head:address(encode(stored)),count:1,blocks:0}))
  if(fault!=='origin'){
   const db=new DatabaseSync(path+(fault==='foreign-replacement'?'.reset-new':''))
   if(fault==='original-head')db.exec(`UPDATE commits SET envelope=json_set(envelope,'$.hash','${address('changed')}') WHERE sequence=1`)
   else db.exec('PRAGMA application_id=123')
   db.close()
  }
  const before=await readFile(path),replacement=await readFile(path+'.reset-new')
  assert.throws(()=>new SqliteStore(path),/boundary changed|supported Berry|Invalid replacement origin/)
  assert.deepEqual(await readFile(path),before);assert.deepEqual(await readFile(path+'.reset-new'),replacement)
 })
})
