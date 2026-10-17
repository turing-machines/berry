import {test} from 'node:test'
import assert from 'node:assert/strict'
import {descriptor} from '../adapters/json-render/catalog.ts'
import {catalogId} from '../adapters/a2ui/catalog.ts'
import {Host} from '../composition/host.ts'
import {genUIContinuationFixture,tracedAnswer,uiContinuationLimits} from './fixtures/gen-ui-continuation.ts'

const signal=()=>new AbortController().signal
async function fixture(t:{after(fn:()=>Promise<void>):void}) {
  const f=await genUIContinuationFixture()
  const host=new Host(f.machine,{token:'gen-ui-test-token-at-least-32-characters',limits:uiContinuationLimits},f.clock,[f.ui.resource])
  t.after(async()=>{await host.close();await f.close()});await host.listen();await f.start();return f
}
test('new native question after a reviewed source update delivers choice plus text and performs the next work once',async t=>{
  const f=await fixture(t),initial=f.machine.inspect(f.id).permissions
  const updated=await f.update()
  assert.notDeepEqual(f.machine.inspect(updated).permissions,initial,'Exercise changed internal routine identities')
  const source=await f.ask(),publication=await f.ui.surfaces.resolve(source)
  assert.equal(publication.instanceId,f.id)
  f.expectContinuation();const count=f.requests.length
  const command={operation:'act',machineId:f.machine.id,generation:f.machine.generation,source,action:'answer',input:tracedAnswer,requestId:'one'}
  const receipt=await f.ui.resource.send(command,signal()) as {executionId:string}
  assert.equal((await f.machine.run(receipt.executionId)).status,'completed')
  await f.idle(count+2)
  assert.equal(publication.inputExecutionId,updated)
  assert.equal(f.effects.length,1)
  assert.match(JSON.stringify(f.requests[count]),/10 секунд какого то нуарного/)
  assert.match(JSON.stringify(f.requests[count]),/background-video/)
  assert.deepEqual(await f.ui.resource.send(command,signal()),receipt)
  assert.equal(f.effects.length,1)
  assert.equal(f.machine.queries.first(f.machine.queries.latest(f.id)),f.id)
})

test('old publication cannot acquire changed authority and its local refusal is a known failure',async t=>{
  const f=await fixture(t),source=await f.ask()
  await f.update()
  const count=f.requests.length,receipt=await f.ui.resource.send({operation:'act',machineId:f.machine.id,generation:f.machine.generation,
    source,action:'answer',input:tracedAnswer,requestId:'old'},signal()) as {executionId:string}
  const outcome=await f.machine.run(receipt.executionId)
  assert.equal(outcome.status,'failed');assert.match(JSON.stringify(outcome.content),/authority changed/)
  assert.equal(f.requests.length,count);assert.equal(f.effects.length,0)
})

for(const format of ['html','json-render','a2ui'])test(`${format} input action shares the updated conversation authority and receipt owner`,async t=>{
  const f=await fixture(t),updated=await f.update()
  const document=format==='json-render'?{catalogId:descriptor.id,catalogVersion:descriptor.version,spec:{root:'text',state:{},elements:{text:{type:'Text',props:{text:'Submit answer'}}}}}
    :format==='a2ui'?[{version:'v0.9.1',createSurface:{surfaceId:'form',catalogId}},
      {version:'v0.9.1',updateComponents:{surfaceId:'form',components:[{id:'root',component:'Text',text:'Submit answer'}]}}]
    :'<!doctype html><html><body>Submit answer</body></html>'
  const source=await f.ask({format,document,title:'Question',fallback:'Submit answer',actions:[{name:'answer',tool:'machine.instance.send',access:{input:'instance'},uses:1,
    limits:{calls:2,steps:8,concurrency:1,timeout:60000}}]},'machine.ui.publish')
  assert.equal((await f.ui.surfaces.resolve(source)).inputExecutionId,updated)
  f.expectContinuation();const count=f.requests.length
  const command={operation:'act',machineId:f.machine.id,generation:f.machine.generation,source,action:'answer',input:{content:tracedAnswer},requestId:'one'}
  const receipt=await f.ui.resource.send(command,signal()) as {executionId:string}
  assert.equal((await f.machine.run(receipt.executionId)).status,'completed')
  await f.idle(count+2);assert.equal(f.effects.length,1)
  assert.match(JSON.stringify(f.requests[count]),/нуарного/)
  assert.deepEqual(await f.ui.resource.send(command,signal()),receipt)
})

test('an attached MCP App uses the same admitted input and AG-UI reads its resulting execution',async t=>{
  const f=await fixture(t),updated=await f.update(),root=(await f.machine.agentPermissions.read(f.id))!.desired.root
  const source=await f.ui.launch(root,'control','attached',signal(),f.id)
  assert.equal((await f.ui.surfaces.resolve(source)).inputExecutionId,updated)
  f.expectContinuation();const count=f.requests.length
  const accepted=await f.ui.surfaces.accept(source,'answer',{content:tracedAnswer},'one')
  assert.equal((await f.machine.run(accepted.executionId!)).status,'completed')
  await f.idle(count+2);assert.equal(f.effects.length,1)
  const events:unknown[]=[]
  let after=0
  for(let i=0;i<100;i++) {
    const page=await f.ui.resource.send({operation:'ag_ui',machineId:f.machine.id,generation:f.machine.generation,source,executionId:updated,after},signal()) as {events:unknown[];cursor:number;more:boolean}
    events.push(...page.events);after=page.cursor
    if(!page.more)break
    assert.ok(i<99,'Bounded AG-UI replay')
  }
  assert.match(JSON.stringify(events),/TOOL_CALL_RESULT/)
  assert.match(JSON.stringify(events),/continue_work/)
  assert.match(JSON.stringify(events),/continued/)
})
