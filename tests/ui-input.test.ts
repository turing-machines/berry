import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inputFixture,question,limits} from './fixtures/ui-input.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {readInputRequest,readInputAnswer} from '../machine/ui/input.ts'
import type {Json} from '../machine/memory/value.ts'

const answer={status:'answered',selected:['detailed'],text:''}
test('structured input publishes native controls and delivers one answer to the original continuation without build or HTML',async t=>{
  const f=await inputFixture();t.after(f.close)
  const a=await f.ask(),b=await f.ask()
  assert.deepEqual(f.machine.inspect(a.id).calls.map(call=>call.target?.id),["machine.user.request"])
  assert.deepEqual((await f.machine.read(a.id)).records.filter(item=>item.direction==='output').map(item=>item.content),[{presentation:[a.source]}])
  assert.notEqual(a.source.surface,b.source.surface)
  const publication=await f.ui.surfaces.resolve(a.source)
  assert.equal(publication.document.format,'input');assert.equal(publication.instanceId,a.id)
  assert.equal(publication.actions[0]!.uses,1)
  assert.equal(f.machine.installations.length,0)
  const view=await f.ui.resource.send!({operation:'mount',source:a.source,mount:'native'},new AbortController().signal) as Record<string,unknown>
  assert.deepEqual(view.inputRequest,question);assert.equal(view.url,undefined)
  const receipt=await f.act(a.source,answer) as {executionId:string}
  assert.equal((await f.machine.run(receipt.executionId)).status,'completed')
  assert.deepEqual(await f.act(a.source,answer),receipt)
  assert.match(JSON.stringify(await f.act(a.source,{...answer,selected:['short']},'second')),/allowance|limit/i)
  const continuation=f.machine.executions.find(item=>item.previousExecutionId===a.id)!
  assert.ok(continuation);assert.equal(f.machine.executions.some(item=>item.previousExecutionId===b.id),false)
  const outcome=await f.machine.run(continuation.id)
  assert.equal(outcome.status,'completed')
  assert.deepEqual(outcome.content,{inputResponse:{source:a.source,question:question.question,...answer,labels:['Detailed']}})
  const records=(await f.machine.read(continuation.id)).records.filter(item=>item.direction==='input')
  assert.equal(records.length,1)
  assert.equal(f.machine.installations.length,0)
  await assert.rejects(f.ui.resource.send!({operation:'renew_actions',source:a.source,requestId:'renew'},new AbortController().signal),/one answer/)
})

test('malformed, empty, duplicate, foreign and excess selections cannot consume the answer allowance',async t=>{
  const f=await inputFixture();t.after(f.close)
  const {source}=await f.ask()
  for(const input of [{...answer,selected:['foreign']},{...answer,selected:['short','detailed']},{...answer,selected:['short','short']},
    {...answer,selected:[]},{...answer,recipient:'someone-else'},{status:'declined',selected:['short'],text:''}]) {
    assert.match(JSON.stringify(await f.act(source,input)),/refused/)
    assert.equal((await f.ui.surfaces.interactions(source,'')).items.length,0)
  }
  const receipts=await Promise.all([f.act(source,answer,'one'),f.act(source,{status:'declined',selected:[],text:''},'two')])
  assert.equal(receipts.filter(item=>'refused' in (item as object)).length,1)
  assert.equal((await f.ui.surfaces.interactions(source,'')).items.length,1)
})

test('accepted answers and unanswered controls survive host restart; replay never resubmits input',async t=>{
  const f=await inputFixture();t.after(f.close)
  const a=await f.ask(),b=await f.ask()
  const receipt=await f.act(a.source,answer) as {executionId:string}
  await f.machine.run(receipt.executionId)
  const continuation=f.machine.executions.find(item=>item.previousExecutionId===a.id)!
  await f.machine.run(continuation.id)
  const records:string[]=[];for await(const record of f.store.read())records.push(record)
  await f.close()
  const restored=await inputFixture(new MemoryStore(records));t.after(restored.close)
  const before=restored.machine.executions.length
  const view=await restored.ui.resource.send!({operation:'resolve',source:a.source},new AbortController().signal) as Record<string,unknown>
  assert.ok(view.inputResponse)
  assert.deepEqual(await restored.act(a.source,answer),receipt)
  assert.equal(restored.machine.executions.length,before)
  const next=await restored.act(b.source,{status:'answered',selected:[],text:'My own answer'}) as {executionId:string}
  assert.equal((await restored.machine.run(next.executionId)).status,'completed')
})

test('input capability requires explicit grants and the answer tool cannot select an arbitrary recipient',async t=>{
  const f=await inputFixture();t.after(f.close)
  const id=await f.machine.start('agent',question,[],limits())
  assert.equal((await f.machine.run(id)).status,'failed')
  assert.equal((await f.ui.surfaces.list()).length,0)
  const target=f.machine.targets.find(item=>item.id==="machine.user.respond")!
  const forged=await f.machine.start("machine.ui.call",{target:target as Json,value:answer},["machine.user.respond"],limits())
  const refused=await f.machine.run(forged)
  assert.equal(refused.status,'failed')
  assert.match(JSON.stringify(refused.content),/accepted input publication/)
  // Validation is independent of any rendering implementation.
  assert.throws(()=>readInputRequest({...question,options:[question.options[0],question.options[0]]}))
  assert.throws(()=>readInputAnswer({...question,allowText:false},{...answer,text:'not allowed'}))
  assert.deepEqual(readInputAnswer({...question,multiple:true},{...answer,selected:['short','detailed']}),{...answer,selected:['short','detailed']})
})
