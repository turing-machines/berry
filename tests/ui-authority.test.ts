import {test} from 'node:test'
import assert from 'node:assert/strict'
import {instanceUIFixture} from './fixtures/instance-ui.ts'
import {buildComposition} from '../native/build.ts'
import {address} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {instanceTools} from '../composition/instance.ts'
import {UIActions} from '../composition/ui-actions.ts'
import {Machine} from '../machine/machine.ts'
import {Memory} from '../machine/memory/memory.ts'
import {targetOf} from '../machine/control/step.ts'
import {setup,tool} from './helpers.ts'

const limits = {calls:16, steps:48, concurrency:1, timeout:30000}

test('recorded UI actions retain their captured implementation when another same-name Tool is current',async t=>{
  const original=tool(async()=>({isError:false,content:'original'}),'action')
  const current={...original,version:'changed'}
  const f=await setup([current]);t.after(()=>f.control.close())
  f.bindings.prepare([original],true)()
  const machine=new Machine(f.control), actions=new UIActions(machine), memory=new Memory()
  machine.supply([actions.binding])
  const declaration={name:'submit',tool:'action',uses:1,limits}
  const captured=actions.bind(declaration,['action'],memory,[targetOf(original)])
  assert.deepEqual(memory.get(captured.root.$ref),targetOf(original))
  assert.deepEqual(machine.targets.find(item=>item.id==='action'),targetOf(current))
  assert.throws(()=>actions.bind(declaration,[],memory,[targetOf(original)]),/already granted/)
  assert.throws(()=>actions.bind(declaration,['action'],memory,[{...targetOf(original),version:'missing'}]),/unavailable or changed/)
})
const handler = (name: string, tool: string) => ({path:`${name}.md`, content:`---
name: ${name}
description: Invoke the granted operation.
language: javascript
input: {type: object}
output: {type: object}
tools: [${tool}]
---
export default async function(input, tools) { return tools['${tool}'](input) }`})

test('UI supplies attachment authority without owning canonical instance bindings', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const versions = {
    "machine.instance.read": 'sha256:824450fe4cfa53d8f5701654449c6c381bc7a6c59340ebe858e6ead85c5902af',
    "machine.instance.state.read": 'sha256:ca5baa638e68a96babd33c0d3076ce86cb4a2b7e1ff27c514779c792967faa01',
    "machine.instance.state.write": 'sha256:03e6f65dfdea1912b05869c3b93e40abfd6a9aaf0818ea912407c12c20fec758',
  }
  assert.equal(f.ui.bindings.some(binding => Object.hasOwn(versions, binding.id)), false)
  assert.deepEqual(Object.fromEntries(instanceTools(f.machine, f.ui.instanceScope).map(binding => [binding.id, binding.version])), versions)
  const own = instanceTools(f.machine)
  assert.ok(own.every(binding => binding.version !== versions[binding.id as keyof typeof versions]), 'Removing attachment authority must not silently rebind accepted UI calls to their own action root')
})

test('private state is shared with the bound conversation, isolated from other instances, and not selected by input', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const sources = f.sources.map(source => ({...source, content:source.content.replaceAll("machine.state.read","machine.instance.state.read").replaceAll("machine.state.write","machine.instance.state.write").replace("'notes:'+instance.instanceId", "'notes'")}))
  const offer = {...f.offer, actions:f.offer.actions.map(action => ({...action, access:{state:'instance' as const}}))}
  const root = await f.machine.prepare(buildComposition(sources,'notebook',['save','read_notes'],["machine.instance.read","machine.instance.state.read","machine.instance.state.write"],[],f.resources,[offer]),f.grants)
  const a = await f.machine.invoke(root,'notebook',undefined,{...limits,deadline:f.clock.now()+30000},'private-a')
  const b = await f.machine.invoke(root,'notebook',undefined,{...limits,deadline:f.clock.now()+30000},'private-b')
  const first = await f.ui.launch(root,'notes','a',undefined,a), second = await f.ui.launch(root,'notes','b',undefined,b)
  const saved = await f.ui.surfaces.accept(first,'save',{note:'private A'},'save')
  assert.equal((await f.machine.run(saved.executionId!)).status,'completed')
  const read = await f.ui.surfaces.accept(second,'load',{},'read')
  assert.deepEqual((await f.machine.run(read.executionId!)).content,{version:0,value:null})
  assert.deepEqual((await f.machine.state!.get('user','notes')).value,null)
  assert.deepEqual((await f.machine.state!.get(`instance:${address(a).slice(7)}`,'notes')).value,['private A'])
  await f.machine.send(a,{id:'chat-read',content:'load'})
  const running = f.machine.run(a)
  try {
    for await (const page of f.machine.subscribe(a,{signal:AbortSignal.timeout(10000)})) {
      if (page.records.some(record => JSON.stringify(record.content).includes('private A'))) break
    }
  } finally {await f.machine.cancel(a);await running}
  const denied = await f.machine.prepare(buildComposition(sources,'notebook',['save','read_notes'],["machine.instance.read","machine.instance.state.read","machine.instance.state.write"],[],f.resources,[f.offer]),f.grants)
  const c = await f.machine.invoke(denied,'notebook',undefined,{...limits,deadline:f.clock.now()+30000},'private-c')
  const third = await f.ui.launch(denied,'notes','c',undefined,c)
  const attempt = await f.ui.surfaces.accept(third,'load',{},'denied')
  assert.match(JSON.stringify(await f.machine.run(attempt.executionId!)), /no instance state authority/)
})

test('document delegation preserves attachment, recipients and spent allowances; stale update and ungranted update fail', async t => {
  const f = await instanceUIFixture();t.after(f.close)
  const edit = handler('edit_document',"machine.ui.update")
  const offer = {...f.offer,actions:[{name:'edit',entry:'edit_document',uses:2,limits,access:{publication:'document' as const}},
    {name:'denied',entry:'edit_document',uses:1,limits}]}
  const root = await f.machine.prepare(buildComposition([...f.sources,edit],'notebook',['save','read_notes','edit_document'],
    ["machine.instance.read","machine.state.read","machine.state.write","machine.ui.update"],[],f.resources,[offer]),f.grants)
  const instance = await f.machine.invoke(root,'notebook',undefined,{...limits,deadline:f.clock.now()+30000},'edit')
  const source = await f.ui.launch(root,'notes','edit',undefined,instance)
  const input = {source,format:'html',document:'<!doctype html><title>Updated</title><p>Updated</p>',title:'Updated',fallback:'Updated document'}
  const denied = await f.ui.surfaces.accept(source,'denied',input,'denied')
  assert.match(JSON.stringify(await f.machine.run(denied.executionId!)), /no document authority/)
  const accepted = await f.ui.surfaces.accept(source,'edit',input,'first')
  const stale = await f.ui.surfaces.accept(source,'edit',input,'stale')
  const result = await f.machine.run(accepted.executionId!)
  assert.equal(result.status,'completed',JSON.stringify(result))
  const next = result.content as typeof source, publication = await f.ui.surfaces.resolve(next)
  assert.equal(publication.instanceId,instance)
  assert.equal(publication.allowanceRevision,source.revision)
  assert.deepEqual(publication.actions,(await f.ui.surfaces.resolve(source)).actions)
  assert.match(JSON.stringify(await f.machine.run(stale.executionId!)), /revision conflict/)
  await assert.rejects(f.ui.surfaces.accept(next,'edit',{...input,source:next},'renew'),/allowance exhausted/)
  assert.equal((await f.ui.surfaces.accept(source,'edit',input,'first')).executionId,accepted.executionId)
  const forged = {...publication,actions:publication.actions.map(action => ({...action,uses:128}))}
  await assert.rejects(f.ui.surfaces.publish(publication.owner,'inflate',forged,next),/preserve.*allowance/)
})

test('explicit UI input goes to its retained instance and reports delivery separately from an agent answer', async t => {
  const f = await instanceUIFixture();t.after(f.close)
  const forward = handler('forward',"machine.instance.send")
  const offer = {...f.offer,actions:[{name:'send',entry:'forward',uses:4,limits,access:{input:'instance' as const}}, {name:'denied',entry:'forward',uses:1,limits}]}
  const root = await f.machine.prepare(buildComposition([...f.sources,forward],'notebook',['save','read_notes','forward'],
    ["machine.instance.read","machine.state.read","machine.state.write","machine.instance.send"],[],f.resources,[offer]),f.grants)
  const a = await f.machine.invoke(root,'notebook',undefined,{...limits,deadline:f.clock.now()+30000},'input-a')
  const b = await f.machine.invoke(root,'notebook',undefined,{...limits,deadline:f.clock.now()+30000},'input-b')
  const source = await f.ui.launch(root,'notes','input',undefined,a)
  await f.machine.cancel(a)
  const action = await f.ui.surfaces.accept(source,'send',{content:'save: directed A'},'send')
  const result = await f.machine.run(action.executionId!)
  assert.equal(result.status,'completed',JSON.stringify(result))
  const delivery = result.content as {executionId:string;sequence:number}
  assert.equal(delivery.executionId,f.machine.queries.latest(a));assert.notEqual(delivery.executionId,a)
  assert.equal((await f.machine.read(delivery.executionId)).records.filter(record => record.direction==='input').length,1)
  assert.equal((await f.machine.read(b)).records.length,0)
  assert.equal((await f.ui.surfaces.accept(source,'send',{content:'save: directed A'},'send')).executionId,action.executionId)
  const denied = await f.ui.surfaces.accept(source,'denied',{content:'forbidden'},'denied')
  assert.match(JSON.stringify(await f.machine.run(denied.executionId!)), /no instance input authority/)
  await f.close()
  const reopened = await instanceUIFixture(new MemoryStore(await Array.fromAsync(f.store.read())));t.after(reopened.close)
  assert.equal((await reopened.ui.surfaces.accept(source,'send',{content:'save: directed A'},'send')).executionId,action.executionId)
})
