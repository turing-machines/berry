import {test} from 'node:test'
import assert from 'node:assert/strict'
import {genUIWorkFixture, workPresentation} from './fixtures/gen-ui-work.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import {nativeFormat,supportsNativeFormat} from '../native/format.ts'
import {isObject} from '../utils/object.ts'
import {readUIReference} from '../clients/app/src/ui-reference.ts'
import {parseDestination,destinationURL} from '../clients/shared/destination.ts'
import {Client} from '../clients/app/src/client.ts'
import {randomUUID} from 'node:crypto'
import {MemoryStore} from '../adapters/stores/memory.ts'

test('two admitted child works publish separate ordinary catalog surfaces before their outcomes; reopening is inert',{timeout:15000},async t=>{
  const f=await genUIWorkFixture();t.after(f.close)
  const running=f.machine.run(f.id);running.catch(()=>{})
  await Promise.race([f.ready,running.then(outcome=>{throw new Error('Work terminated before both calls started: '+JSON.stringify(outcome))})])
  let records=(await f.machine.read(f.id)).records
  for await(const page of f.machine.subscribe(f.id,{signal:AbortSignal.timeout(10000)})){
    records=(await f.machine.read(f.id)).records
    if(records.filter(item=>isObject(item.content)&&item.content.type==='ui.presentation').length===2)break
    if(page.outcome)assert.fail(JSON.stringify(page.outcome))
  }
  const markers=records.filter(item=>isObject(item.content)&&item.content.type==='ui.presentation')
  assert.equal(markers.length,2)
  assert.equal((records[0]!.content as {response:{id:string}}).response.id,'before')
  assert.equal((records.at(-1)!.content as {response:{id:string}}).response.id,'after')
  assert.equal(f.starts(),2)
  const children=f.machine.inspect(f.id).calls.filter(call=>call.childId)
  assert.equal(children.length,2)
  assert.ok(children.every(call=>call.outcome===null))
  const host=new Host(f.machine,{token:'gen-ui-work-test-token-0000000000000',entry:f.entry,executionId:f.id,limits:f.limits},f.clock,[f.ui.resource])
  const api=new Api({url:await host.listen(),token:'gen-ui-work-test-token-0000000000000',sameHost:true},fetch)
  t.after(()=>host.close())
  const storage={read:async()=>null,write:async()=>{}}
  const info=await api.info(AbortSignal.timeout(5000))
  const client=new Client(api,storage,randomUUID,'main',{kind:'instance',id:f.id,machineId:info.machineId,generation:info.generation})
  t.after(()=>client.close())
  await client.connect()
  assert.equal(client.snapshot().error,undefined)
  const messages=client.conversation!.snapshot().messages
  assert.deepEqual(messages.map(item=>item.id),['before',markers[0]!.id,markers[1]!.id,'after'])
  assert.ok(messages.slice(1,3).every(item=>item.role==='assistant' && item.source))
  await client.connect()
  assert.equal(client.conversation!.snapshot().messages.length,4,'History reconstructs the same chronological rows')
  for(const [index,record] of markers.entries()){
    const request={operation:'response',format:'json-render',executionId:f.id,recordId:record.id}
    const shown=await f.ui.resource.send(request,AbortSignal.timeout(5000)) as {source:SurfaceReference}
    assert.deepEqual(await f.ui.resource.send(request,AbortSignal.timeout(5000)),shown)
    assert.deepEqual((await f.ui.surfaces.resolve(shown.source)).actions,[])
    const html=await (await fetch(await f.ui.mount(shown.source,'work-'+index))).text()
    assert.ok(html.includes(children[index]!.childId!))
    const before=f.machine.revision,workspace=await api.workspace(children[index]!.childId!,AbortSignal.timeout(5000))
    assert.equal(workspace.id,children[index]!.childId)
    assert.equal(workspace.acceptsInput,false)
    assert.equal((await api.history(workspace.id,AbortSignal.timeout(5000))).records.length,1)
    assert.equal(f.machine.revision,before)
    const work=new Client(api,storage,randomUUID,'dock',{kind:'execution',id:workspace.id,machineId:info.machineId,generation:info.generation})
    t.after(()=>work.close())
    await work.connect()
    assert.equal(work.snapshot().work?.id,workspace.id)
    assert.equal(work.snapshot().executionId,workspace.id)
    assert.equal(work.snapshot().error,undefined)
  }
  assert.equal((await f.ui.surfaces.list()).length,2)
  assert.ok(f.machine.inspect(f.id).calls.every(call=>call.target?.id!=='show_ui'),'Publishing a declared surface needs no additional Tool or model call')
  f.release();assert.equal((await running).status,'completed')
  assert.equal((await f.machine.read(f.id)).records.filter(item=>isObject(item.content)&&item.content.type==='ui.presentation').length,2)
})

test('execution addresses remain scoped navigation and only the current Native guidance is supported',()=>{
  const target={kind:'execution' as const,id:'machine/execution/42',machineId:'machine',generation:3}
  assert.deepEqual(parseDestination(destinationURL(target)),target)
  assert.deepEqual(readUIReference({kind:'execution',id:target.id}),{kind:'execution',id:target.id})
  assert.throws(()=>readUIReference({kind:'execution',id:target.id,args:{start:true}}))
  assert.ok(supportsNativeFormat(nativeFormat()))
  assert.equal(supportsNativeFormat(nativeFormat()+' modified'),false)
})

test('completed Tool publications follow the original child output connection through the same Gen UI host',{timeout:15000},async t=>{
  const f=await genUIWorkFixture(30000,true);t.after(f.close)
  const running=f.machine.run(f.id);running.catch(()=>{})
  await Promise.race([f.ready,running.then(outcome=>{throw new Error(JSON.stringify(outcome))})])
  assert.equal((await f.machine.read(f.id)).records.filter(record=>isObject(record.content)&&record.content.type==='ui.presentation').length,0)
  f.release();assert.equal((await running).status,'completed')
  const records=(await f.machine.read(f.id)).records.filter(record=>isObject(record.content)&&record.content.type==='ui.presentation')
  assert.equal(records.length,2)
  for(const record of records){
    assert.ok(record.source)
    const request={operation:'response',format:'json-render',executionId:f.id,recordId:record.id}
    const shown=await f.ui.resource.send(request,AbortSignal.timeout(5000)) as {source:SurfaceReference}
    assert.deepEqual(await f.ui.resource.send(request,AbortSignal.timeout(5000)),shown)
    assert.deepEqual((await f.ui.surfaces.resolve(shown.source)).actions,[])
  }
  assert.equal((await f.ui.surfaces.list()).length,2)
  assert.equal(f.starts(),2)
})

test('reopening the machine retains exact publications and child feeds without starting work again',{timeout:15000},async t=>{
  const first=await genUIWorkFixture()
  first.release()
  assert.equal((await first.machine.run(first.id)).status,'completed')
  const records=(await first.machine.read(first.id)).records.filter(record=>isObject(record.content)&&record.content.type==='ui.presentation')
  const requests=records.map(record=>({operation:'response',format:'json-render',executionId:first.id,recordId:record.id}))
  const sources=await Promise.all(requests.map(request=>first.ui.resource.send(request,AbortSignal.timeout(5000))))
  const calls=first.machine.inspect(first.id).calls
  const retained=await Array.fromAsync(first.store.read())
  await first.close()
  const second=await genUIWorkFixture(30000,false,new MemoryStore(retained));t.after(second.close)
  assert.equal(second.id,first.id)
  const revision=second.machine.revision
  assert.deepEqual(await Promise.all(requests.map(request=>second.ui.resource.send(request,AbortSignal.timeout(5000)))),sources)
  for(const call of calls){
    const workspace=await second.agents.workspace(call.childId!)
    assert.equal(workspace.status,'terminated')
    assert.equal(workspace.outcome?.status,'completed')
    assert.equal(workspace.acceptsInput,false)
    assert.equal((await second.machine.read(call.childId!)).records.length,2)
  }
  assert.deepEqual(second.machine.inspect(second.id).calls,calls)
  assert.equal(second.machine.revision,revision)
  assert.equal(second.starts(),0)
})

test('an unavailable presentation field retains a visible failure without cancelling or duplicating admitted work',{timeout:15000},async t=>{
  const declaration=structuredClone(workPresentation)
  declaration.value.document.spec.elements.work.props.detail='$.input.missing'
  const f=await genUIWorkFixture(30000,false,new MemoryStore(),declaration);t.after(f.close)
  const running=f.machine.run(f.id);running.catch(()=>{})
  await f.ready
  for await(const page of f.machine.subscribe(f.id,{signal:AbortSignal.timeout(5000)})){
    if(JSON.stringify(page.records).includes('declared interface could not be prepared'))break
  }
  f.release()
  assert.equal((await running).status,'completed')
  const records=(await f.machine.read(f.id)).records
  assert.equal(records.filter(record=>JSON.stringify(record.content).includes('declared interface could not be prepared')).length,2)
  assert.equal(records.filter(record=>isObject(record.content)&&record.content.type==='ui.presentation').length,0)
  assert.equal(f.starts(),2)
  assert.ok(f.machine.inspect(f.id).calls.every(call=>call.outcome?.status==='completed'))
})
