import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inputFixture, limits} from './fixtures/ui-input.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {interactionDefaults, readInteractionRequest, readInteractionAnswer} from '../machine/ui/interaction.ts'
import {readResolvedSurface} from '../server/observations.ts'
import type {Json} from '../machine/memory/value.ts'

const form=readInteractionRequest({kind:'form',title:'Independent provider',message:'Choose the operation.',details:'Exact operation: '+ '🍓'.repeat(1500),fields:[
  {id:'name',label:'Name',type:'string',required:true,minLength:2,maxLength:20},
  {id:'count',label:'Count',type:'integer',required:true,minimum:0,maximum:3,default:0},
  {id:'enabled',label:'Enabled',type:'boolean',required:true,default:false},
  {id:'parts',label:'Parts',type:'multiple',required:true,minItems:1,choices:[{value:'code',label:'Code'},{value:'docs',label:'Documentation'}]},
]})
const answer={action:'accept',values:{name:'Sample',count:0,enabled:false,parts:['code']}}

test('forms preserve false/zero, validate complete values, and reject hidden fields and executable constraints',()=>{
  assert.deepEqual(interactionDefaults(form),{count:0,enabled:false})
  assert.deepEqual(readInteractionAnswer(form,answer),answer)
  assert.deepEqual(readInteractionAnswer(form,{action:'cancel'}),{action:'cancel'})
  for (const values of [{...answer.values,count:'0'},{...answer.values,count:4},{...answer.values,parts:['code','code']},
    {...answer.values,parts:[]},{...answer.values,name:'x'},{...answer.values,unexpected:true},{name:'Sample'}])
    assert.throws(()=>readInteractionAnswer(form,{action:'accept',values}))
  assert.throws(()=>readInteractionAnswer(form,{...answer,recipient:'foreign'}))
  assert.throws(()=>readInteractionAnswer(form,{action:'decline',values:answer.values}))
  assert.throws(()=>readInteractionRequest({...form,fields:[{id:'regex',label:'Regex',required:true,type:'string',pattern:'(a+)+$'}]}))
  assert.throws(()=>readInteractionRequest({...form,fields:[{id:'nested',label:'Nested',required:true,type:'object'}]}))
  assert.throws(()=>readInteractionRequest({...form,details:'x'.repeat(24001)}))
  assert.throws(()=>readInteractionRequest({...form,details:'🍓'.repeat(9000)}))
  assert.throws(()=>readInteractionRequest({...form,details:{url:'https://example.invalid/details'}}))
  const unicode=readInteractionRequest({kind:'form',title:'Unicode',message:'Bound UTF-8 bytes.',fields:[
    {id:'a',label:'First',type:'string',required:true},{id:'b',label:'Second',type:'string',required:true}]})
  assert.throws(()=>readInteractionAnswer(unicode,{action:'accept',values:{a:'🍓'.repeat(5000),b:'🍓'.repeat(5000)}}))
  for (const url of ['javascript:alert(1)','http://example.com/','https://user:password@example.com/','https://example.com/\nnext'])
    assert.throws(()=>readInteractionRequest({kind:'link',title:'Provider',message:'Sign in.',url}))
  const link=readInteractionRequest({kind:'link',title:'Provider',message:'Sign in.',url:'https://example.invalid/connect'})
  assert.deepEqual(readInteractionAnswer(link,{action:'accept'}),{action:'accept'})
  assert.throws(()=>readInteractionAnswer(link,{action:'accept',values:{token:'not-admitted'}}))
})

test('host-owned forms route one validated answer to the exact publication, including after restart',async t=>{
  const f=await inputFixture(new MemoryStore(),true);t.after(f.close)
  const a=await f.ask(form as Json),b=await f.ask(form as Json)
  const view=readResolvedSurface(await f.ui.resource.send!({operation:'resolve',source:a.source},new AbortController().signal),a.source)
  assert.deepEqual(view.interactionRequest,form);assert.equal(view.inputRequest,undefined)
  for (const value of [{action:'accept',values:{...answer.values,count:10}},{...answer,recipient:b.id}]) {
    assert.match(JSON.stringify(await f.act(a.source,value)),/refused/)
    assert.equal((await f.ui.surfaces.interactions(a.source,'')).items.length,0)
  }
  const receipt=await f.act(a.source,answer) as {executionId:string}
  assert.equal((await f.machine.run(receipt.executionId)).status,'completed')
  const continuation=f.machine.executions.find(item=>item.previousExecutionId===a.id)!
  assert.deepEqual((await f.machine.run(continuation.id)).content,{interactionResponse:{source:a.source,...answer}})
  assert.equal(f.machine.executions.some(item=>item.previousExecutionId===b.id),false)
  assert.deepEqual(await f.act(a.source,answer),receipt)
  assert.match(JSON.stringify(await f.act(a.source,{action:'cancel'},'second')),/allowance|limit/i)
  await assert.rejects(f.ui.resource.send!({operation:'renew_actions',source:a.source,requestId:'renew'},new AbortController().signal),/one answer/)
  const records:string[]=[];for await(const record of f.store.read())records.push(record)
  await f.close()
  const restored=await inputFixture(new MemoryStore(records),true);t.after(restored.close)
  const before=restored.machine.executions.length
  assert.deepEqual(await restored.act(a.source,answer),receipt)
  const saved=readResolvedSurface(await restored.ui.resource.send!({operation:'resolve',source:a.source},new AbortController().signal),a.source)
  assert.deepEqual(saved.interactionResponse?.answer,answer)
  assert.equal(restored.machine.executions.length,before)
  const cancelled=await restored.act(b.source,{action:'cancel'}) as {executionId:string}
  assert.equal((await restored.machine.run(cancelled.executionId)).status,'completed')
  const target=restored.machine.targets.find(item=>item.id==='submit_user_interaction')!
  const forged=await restored.machine.start('ui_action',{target:target as Json,value:answer},['submit_user_interaction'],limits())
  assert.equal((await restored.machine.run(forged)).status,'failed')
})

test('terminal presentation needs its distinct grant and retains only the reference and one completion answer',async t=>{
  const terminal={kind:'terminal',title:'Native sign-in',message:'Continue in the existing terminal.',channel:'terminal-controlled',use:'original-call'}
  assert.throws(()=>readInteractionRequest(terminal))
  assert.deepEqual(readInteractionRequest(terminal,true),terminal)
  assert.throws(()=>readInteractionAnswer(readInteractionRequest(terminal,true),{action:'accept',values:{password:'never-a-draft'}}))
  const f=await inputFixture(new MemoryStore(),'terminal');t.after(f.close)
  const a=await f.ask(terminal)
  const view=readResolvedSurface(await f.ui.resource.send!({operation:'resolve',source:a.source},new AbortController().signal),a.source)
  assert.deepEqual(view.interactionRequest,terminal)
  const receipt=await f.act(a.source,{action:'accept'}) as {executionId:string}
  assert.equal((await f.machine.run(receipt.executionId)).status,'completed')
  const continuation=f.machine.executions.find(item=>item.previousExecutionId===a.id)!
  assert.deepEqual((await f.machine.run(continuation.id)).content,{interactionResponse:{source:a.source,action:'accept'}})
  await assert.rejects(f.ui.resource.send!({operation:'renew_actions',source:a.source,requestId:'repeat'},new AbortController().signal),/one answer/)
})
