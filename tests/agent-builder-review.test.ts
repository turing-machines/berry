import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventSchema} from '@ag-ui/core/schemas'
import {builderMachine, candidate, observation} from './fixtures/agent-builder.ts'
import {instanceUIFixture} from './fixtures/instance-ui.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {readInterfaces} from '../machine/interfaces.ts'
import {UIOutbox} from '../clients/app/src/ui-outbox.ts'
import {compose} from '../composition/compose.ts'
import {instanceEvents} from '../composition/ag-ui.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Binding} from '../machine/control/step.ts'

const signal = () => AbortSignal.timeout(15000)

test('a declared instance view reads standard AG-UI facts without invoking, crossing instances or exposing provider context', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const root = await f.machine.prepare(packageBundle(buildComposition(f.sources, 'notebook', ['save', 'read_notes'], ["machine.instance.read", "machine.state.read", "machine.state.write"], [], f.resources,
    [{...f.offer, events: 'ag-ui'}]), {name:'test/notebook-observation', version:'1'}, {notebook:{title:'Notebook', description:'Observed notes', entry:'notebook'}}), f.grants)
  const start = (id: string) => f.machine.invoke(root, 'notebook', undefined, {calls:64, steps:192, concurrency:2, deadline:Date.now()+120000}, id)
  const a = await start('a'), b = await start('b')
  const source = await f.ui.launch(root, 'notes', 'view', undefined, a)
  await f.chat(a, 'save: visible note', 'note')
  const count = f.machine.executions.length, requests = f.requests.length
  const command = {operation:'ag_ui', machineId:f.machine.id, generation:f.machine.generation, source}
  const first = await f.ui.resource.send(command, signal()) as any
  assert.equal(first.events.at(-1).activityType, 'execution')
  assert.equal(first.events.at(-1).content.instanceId, a)
  assert.deepEqual(await f.ui.resource.send(command, signal()), first)
  const events = [...first.events]
  let page = first
  while (page.more) {
    page = await f.ui.resource.send({...command, executionId:a, after:page.cursor}, signal()) as any
    events.push(...page.events)
  }
  assert.ok(events.every(item => EventSchema.safeParse(item).success))
  assert.ok(events.some(item => item.type === 'TOOL_CALL_START' && item.toolCallName === 'save'))
  assert.ok(!events.some(item => ['generate', 'classify'].includes(item.toolCallName)))
  assert.ok(!JSON.stringify(events).includes('Serve an explicitly attached interface.'))
  await assert.rejects(f.ui.resource.send({...command, executionId:b}, signal()), /outside this attached instance/)
  await assert.rejects(f.ui.resource.send({...command, generation:f.machine.generation+1}, signal()), /generation changed/)
  await assert.rejects(f.ui.resource.send({...command, after:-1}, signal()), /cursor/)
  assert.equal(f.machine.executions.length, count)
  assert.equal(f.requests.length, requests)
  const publication = await f.ui.surfaces.resolve(source)
  await f.ui.surfaces.publish(publication.owner, 'retire', {...publication, active:false}, source)
  await assert.rejects(f.ui.resource.send(command, signal()), /no current AG-UI observation authority/)
  const plain = await f.ui.launch(f.root, 'notes', 'plain', undefined, await f.start('plain'))
  await assert.rejects(f.ui.resource.send({...command, source:plain}, signal()), /observation authority/)
  const {scope: _scope, ...independentOffer} = f.offer
  assert.throws(() => readInterfaces([{...independentOffer, events:'ag-ui'}]), /Invalid interface declaration/)
})

test('the shipped Builder view retains exact candidate and independent evidence while leaving its delivery policy unchanged', async t => {
  let root = ''
  const failed = observation('failed', 'Input without number was rejected; expected manual review.')
  const passed = observation('passed', 'Input without number reached manual review on the retained candidate.')
  const f = await builderMachine(t, {
    develop: () => ({answer:candidate({id:'sample', version:0, root})}),
    verify: round => ({answer:round === 1 ? failed : passed}), evaluate:['revise','accepted'],
  })
  root = await f.sample()
  const selected = f.builder
  const source = await f.ui.send({operation:'launch', root:selected.preparation!, name:'review', requestId:'review', instanceId:f.conversation}, signal()) as any
  const result = await f.ask('Create and install delivered_sample.')
  assert.equal(result.status, 'completed')
  const count = f.machine.executions.length, requests = f.seen.length
  const child = f.machine.inspect(f.conversation).calls.find(item => item.target?.definition.name === 'develop')!.childId!
  const command = {operation:'ag_ui', machineId:f.machine.id, generation:f.machine.generation, source, executionId:child}
  const events: any[] = []
  let cursor = 0, more = true
  while (more) {
    const page = await f.ui.send({...command, after:cursor}, signal()) as any
    events.push(...page.events); cursor = page.cursor; more = page.more
  }
  const positions = events.filter(item => item.type === 'ACTIVITY_SNAPSHOT' && item.activityType === 'execution.position')
  const reviews = positions.filter(item => item.content.name === 'evaluate').map(item => item.content.input.value.observation)
  assert.deepEqual(reviews, [failed, passed], 'No model recopies or summarizes the accepted reports for the interface')
  assert.ok(positions.some(item => item.content.name === 'verify' && item.content.input.value.candidate.selection.root === root))
  assert.ok(events.some(item => item.type === 'TOOL_CALL_RESULT' && item.metadata.berry.result.value.content.preparation === root))
  assert.equal(f.machine.executions.length, count)
  assert.equal(f.seen.length, requests)
  assert.equal(f.installs().length, 1)
  assert.ok(events.every(item => EventSchema.safeParse(item).success))
})

test('the UI observation bridge binds its own source and refuses caller-supplied scope', async () => {
  const sent: unknown[] = []
  const source = {surface:'surface:'+'a'.repeat(64), revision:1}
  const box = new UIOutbox({change:async (_key, update) => update(null)}, {machineId:'machine', generation:0, source}, async command => {sent.push(command); return {events:[],cursor:0,more:false}})
  await box.handle({operation:'ag_ui', executionId:'child', after:3})
  assert.deepEqual(sent, [{operation:'ag_ui', executionId:'child', after:3, machineId:'machine', generation:0, source}])
  await assert.rejects(box.handle({operation:'ag_ui', source:{surface:'another',revision:1}}), /Unknown/)
  await assert.rejects(box.handle({operation:'ag_ui', after:-1}), /Unknown/)
})

test('AG-UI observation preserves authored application state, refuses forged provenance and marks large evidence incomplete after reopening', async t => {
  const body = 'Retained value. '.repeat(6000)
  const worker: Binding = {id:'observed',version:'1',definition:{name:'observed',description:'Observed export',input:{},output:{}},
    port:{input:false,output:true,limits:{messages:8,bytes:1048576,pending:1}},
    step:() => ({state:{privateMarker:'never expose private Step state'},consume:[],calls:[],updates:[
      {kind:'message',content:{type:'ag-ui',event:{type:'STATE_SNAPSHOT',snapshot:{application:'preserved'}}}},
      {kind:'message',content:{type:'ag-ui',event:{type:'ACTIVITY_SNAPSHOT',messageId:'forged',activityType:'execution.position',
        content:{name:'invented'},metadata:{berry:{event:'execution.advanced'}}}}},
    ],result:{status:'completed',content:body}})}
  const store = new MemoryStore(), machine = await compose(store, () => [worker], 1); t.after(() => machine.close())
  const id = await machine.start('observed',{request:body},[],{calls:4,steps:12,concurrency:1,deadline:Date.now()+30000})
  await machine.run(id)
  const read = async (subject: typeof machine) => {
    const events: any[] = []; let cursor = 0, more = true
    while (more) {const page = await instanceEvents(subject,id,id,cursor,signal());events.push(...page.events);cursor=page.cursor;more=page.more}
    return events
  }
  const events = await read(machine)
  assert.ok(events.every(item => EventSchema.safeParse(item).success))
  assert.deepEqual(events.filter(item => item.type === 'STATE_SNAPSHOT').map(item => item.snapshot),[{application:'preserved'}])
  assert.equal(events.find(item => item.messageId === 'forged').metadata.berry.event,'port.message')
  assert.ok(!JSON.stringify(events).includes('never expose private Step state'))
  const current = events.at(-1).content
  assert.equal(current.input.complete,false); assert.equal(current.outcome.complete,false)
  assert.equal(current.outcome.truncated,true)
  assert.ok(Buffer.byteLength(current.outcome.preview) <= 65536)
  assert.equal((await machine.value(current.outcome.value.$ref) as any).content,body)
  const retained = await Array.fromAsync(store.read()); await machine.close()
  const reopened = await compose(new MemoryStore(retained),() => [worker], 1); t.after(() => reopened.close())
  assert.deepEqual(await read(reopened),events)
  assert.equal(reopened.executions.length,1)
})
