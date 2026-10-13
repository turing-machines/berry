import {ControlledGeneration} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Json} from '../machine/memory/value.ts'
import type {Binding} from '../machine/control/step.ts'
import {composeRoutines} from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {setup, flush, limits, tool, modelState} from './helpers.ts'
import {Context} from '../machine/context/context.ts'
import {contextPolicy} from '../composition/context-policy.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'
import {TestClock} from './helpers.ts'
import {hostAgentMachine} from './fixtures/host-agent.ts'

const answer = (text: string): GenerationResult => ({status:'completed',text,calls:[],continuation:null,usage:null,metadata:null})
const descriptor: GenerationDescriptor = {connection:'model',version:'1',provider:'test',id:'async',operation:'generation',
  interaction:'request',input_modalities:['text'],output_modalities:['text'],tools:true,structured_output:true,
  context_length:100000,max_output_tokens:1000,settings:{type:'object',properties:{max_output_tokens:{type:'integer'}},required:['max_output_tokens'],additionalProperties:false},defaults:{max_output_tokens:1000},pricing:null,source:'test',observed_at:'2026-09-29'}
class Model implements Generation {
  definition = {name:'generate',description:'Controlled generation',input:{type:'object' as const},output:{type:'object' as const}}
  requests: GenerationInput[] = []
  hold?: (input: GenerationInput) => Promise<void>
  fail = false
  overflow = false
  prepare(input: GenerationInput): Json {return input}
  async execute(args: unknown) {
    const input = args as GenerationInput
    this.requests.push(input)
    await this.hold?.(input)
    if(this.fail) return {isError:true,content:{diagnostic:'provider refused request'}}
    if(input.instructions===contextPolicy.compaction.instructions) return {isError:false,content:answer('One child was admitted. Its result remains pending. Do not repeat it.')}
    if(this.overflow&&input.notifications?.length&&!input.summary) return {isError:true,content:{error:{type:'context_length_exceeded'}}}
    let response: GenerationResult
    if (!input.turns.length&&!input.summary) response={...answer('Starting'),status:'tool_calls',calls:[{id:'provider-reused-id',name:'child0',args:'work'}]}
    else if (input.messages?.length) response=answer('reply:'+input.messages.at(-1)!.content)
    else if (input.notifications?.length) response=answer('finished:'+input.notifications[0]!.outcome.status)
    else response=answer('work started')
    return {isError:false,content:response}
  }
}
const port='port: {input: true, output: true, limits: {messages: 128, bytes: 65536, pending: 16}}\n'
async function fixture(depth: number, resident = false) {
  const model=new Model(), catalog=new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'})])
  let finish!: () => void, invocations=0
  const gate=tool(async()=>{invocations++; await new Promise<void>(resolve=>{finish=resolve});return {isError:false,content:'done'}},'gate')
  const definitions=[parseRoutine(`---\nname: main\ndescription: Responsive parent\nconversation: true\nmodel: {provider: test, id: async}\ntools: [child0: async]\n${port}---\nHandle input and call results.`)]
  for(let n=0;n<depth;n++) definitions.push(parseRoutine(`---\nname: child${n}\ndescription: Child\nlanguage: javascript\ntools: [${n+1<depth?'child'+(n+1):resident?'':'gate'}]\n${resident&&n===depth-1?port:''}---\n`+
    (resident&&n===depth-1?'export default async (_,t,c) => (await c.receive()).content':`export default async (input,t) => await t.${n+1<depth?'child'+(n+1):'gate'}(input)`)))
  const grants=['model','gate',...Array.from({length:depth},(_,i)=>'child'+i)]
  const routines=composeRoutines(definitions,catalog,[gate],grants,new Map(),false,new Map(),evaluator).routines
  const bindings: Binding[]=[...catalog.bindings,gate,...routines.map(r=>r.binding)]
  let current=await setup(bindings)
  const root=await current.control.start('main',undefined,routines.find(r=>r.binding.id==='main')!.permissions,{...limits,calls:100,steps:200})
  await current.control.send(root,{id:'first',content:'Build something'})
  const until=async (condition:()=>boolean) => {
    for(let n=0;n<150;n++) {if(condition())return;await current.control.pump();await flush();assert.equal(current.control.view(root).outcome,null)}
    assert.fail('Async scenario did not reach its boundary')
  }
  return {model,root,until,get control(){return current.control},get history(){return current.history},get bindings(){return current.bindings},get invocations(){return invocations},finish:()=>finish(),
    async reopen(){const records=await Array.fromAsync(current.store.read());await current.control.close();current=await setup(bindings,new MemoryStore(records),current.clock)},
    async close(){await current.control.close()}}
}

test('a conversational parent handles new input while nested descendants run, then receives one correlated completion',async()=>{
  for(const depth of [1,4]) {
    const f=await fixture(depth)
    try {
      await f.until(()=>f.invocations===1&&f.control.view(f.root).waitingInput)
      const receipt=(await modelState(f.control,f.control.view(f.root).state!) as any).context.turns[0]!.results[0]!.outcome
      assert.equal(receipt.status,'accepted')
      assert.equal(f.control.view(f.root).calls.find(c=>c.childId)?.outcome,null)
      await f.control.send(f.root,{id:'question',content:'Are you there?'})
      await f.until(()=>f.model.requests.some(r=>r.messages?.some(m=>m.id==='question'))&&f.control.view(f.root).waitingInput)
      const state=await modelState(f.control, f.control.view(f.root).state!) as any
      assert.equal(state.context.turns.at(-1).response.text,'reply:Are you there?')
      assert.equal(f.invocations,1)
      f.finish()
      await f.until(()=>f.model.requests.some(r=>r.notifications?.length)&&f.control.view(f.root).waitingInput)
      const events=f.model.requests.flatMap(r=>r.notifications??[])
      assert.equal(events.length,1)
      assert.equal(events[0]!.id,(receipt as any).content.callId)
      assert.equal(events[0]!.outcome.status,'completed')
      assert.equal(f.control.executions.length,depth+1)
    }finally{await f.close()}
  }
})

test('completion arriving during inference is queued without changing the accepted request or losing new input',async()=>{
  const f=await fixture(2)
  try {
    await f.until(()=>f.invocations===1&&f.control.view(f.root).waitingInput)
    let release!:()=>void, held=false
    f.model.hold=async input=>{if(input.messages?.some(m=>m.id==='question')){held=true;await new Promise<void>(resolve=>{release=resolve})}}
    await f.control.send(f.root,{id:'question',content:'Status?'})
    await f.until(()=>held)
    const request=JSON.stringify(f.model.requests.at(-1))
    f.finish()
    await f.until(()=>!!f.control.view(f.root).calls.find(c=>c.childId)?.outcome)
    assert.equal(JSON.stringify(f.model.requests.at(-1)),request)
    await f.control.send(f.root,{id:'another',content:'Keep the result'})
    release()
    await f.until(()=>f.model.requests.some(r=>r.notifications?.length&&r.messages?.some(m=>m.id==='another'))&&f.control.view(f.root).waitingInput)
    assert.equal(f.model.requests.flatMap(r=>r.notifications??[]).length,1)
    assert.equal(f.invocations,1)
  }finally{await f.close()}
})

test('accepted descendants and their eventual delivery survive reopening without a second invocation',async()=>{
  const f=await fixture(3,true)
  try {
    await f.until(()=>f.control.executions.length===4&&f.control.view(f.root).waitingInput&&f.control.executions.some(e=>e.target.id==='child2'&&e.waitingInput))
    const receipt=(await modelState(f.control,f.control.view(f.root).state!) as any).context.turns[0]!.results[0]!.outcome as any
    const leaf=f.control.executions.find(e=>e.target.id==='child2')!.id
    await f.reopen()
    await f.control.send(leaf,{id:'finish-child',content:'durable answer'})
    await f.until(()=>f.model.requests.some(r=>r.notifications?.length)&&f.control.view(f.root).waitingInput)
    assert.equal(f.control.executions.length,4)
    const events=f.model.requests.flatMap(r=>r.notifications??[])
    assert.deepEqual(events,[{id:receipt.content.callId,outcome:{status:'completed',content:'durable answer'}}])
    assert.equal(f.control.view(leaf).outcome?.status,'completed')
  }finally{await f.close()}
})

for (const boundary of ['admission', 'clarification'] as const) test(`interrupting ${boundary} preserves the admitted background task, continuation and one completion across restart`,async()=>{
  const f=await fixture(2,true)
  const response=Promise.withResolvers<void>()
  try {
    if(boundary==='admission') await f.until(()=>f.control.view(f.root).calls.some(call=>call.async))
    else {
      await f.until(()=>f.control.executions.some(view=>view.target.id==='child1'&&view.waitingInput)&&f.control.view(f.root).waitingInput)
      let held=false
      f.model.hold=async input=>{if(input.messages?.some(message=>message.id==='clarification')){held=true;await response.promise}}
      await f.control.send(f.root,{id:'clarification',content:'The video should fill the first screen'})
      await f.until(()=>held)
      await f.control.send(f.root,{id:'queued-amendment',content:'Preserve the original project'})
    }
    const original=f.control.view(f.root).calls.find(call=>call.async)!
    const foreground=f.control.view(f.root).calls.filter(call=>!call.async&&!call.outcome)
    await f.control.interrupt(f.root)
    assert.equal(f.control.view(f.root).outcome,null)
    assert.equal(f.control.view(original.childId!).outcome,null)
    assert.equal(f.control.view(f.root).calls.find(call=>call.id===original.id)!.outcome,null)
    for(const call of foreground) assert.equal(f.control.view(f.root).calls.find(item=>item.id===call.id)!.outcome?.status,'cancelled')
    assert.equal(f.control.view(f.root).waitingInput,true)
    assert.deepEqual(f.control.view(f.root).ports[f.root]!.pending,[])
    const revision=f.control.revision
    await f.control.interrupt(f.root)
    assert.equal(f.control.revision,revision,'Repeated Stop at the same waiting boundary is a no-op')
    delete f.model.hold
    response.resolve()
    const requests=f.model.requests.length
    await f.until(()=>f.control.executions.some(view=>view.target.id==='child1'&&view.waitingInput))
    for(let n=0;n<4;n++){await f.control.pump();await flush()}
    assert.equal(f.model.requests.length,requests,'Stop and late foreground output do not start another inference')
    const leaf=f.control.executions.find(view=>view.target.id==='child1')!.id
    await f.reopen()
    await f.control.send(f.root,{id:'edited-request',content:'Continue the existing project with a blue skyline'})
    await f.until(()=>f.model.requests.length>requests&&f.control.view(f.root).waitingInput)
    const continued=f.model.requests.at(-1)!
    assert.match(JSON.stringify(continued),/blue skyline/)
    assert.match(JSON.stringify(continued),new RegExp(original.id))
    if(boundary==='clarification') assert.match(JSON.stringify(continued),/Preserve the original project/)
    assert.equal(f.control.executions.length,3,'Continuation must not open another root or child')
    assert.equal(f.control.view(f.root).calls.filter(call=>call.async).length,1)
    await f.control.send(leaf,{id:'finish-original',content:'Original project completed'})
    await f.until(()=>f.model.requests.some(request=>request.notifications?.length)&&f.control.view(f.root).waitingInput)
    assert.deepEqual(f.model.requests.flatMap(request=>request.notifications??[]),[
      {id:original.id,outcome:{status:'completed',content:'Original project completed'}},
    ])
  }finally{response.resolve();await f.close()}
})

test('parent cancellation and generation failure terminate attached descendants with the original outcome',async()=>{
  for (const cancel of [true,false]) {
    const f=await fixture(3,true)
    try {
      await f.until(()=>f.control.executions.length===4&&f.control.view(f.root).waitingInput&&f.control.executions.some(e=>e.target.id==='child2'&&e.waitingInput))
      if(cancel) await f.control.cancel(f.root)
      else {
        f.model.fail=true
        await f.control.send(f.root,{id:'fail',content:'New request'})
        for(let i=0;i<100&&!f.control.view(f.root).outcome;i++){await f.control.pump();await flush()}
      }
      const outcome=f.control.view(f.root).outcome
      assert.equal(outcome?.status,cancel?'cancelled':'failed')
      if(!cancel) assert.deepEqual((await f.control.outcome(outcome!)).content,{diagnostic:'provider refused request'})
      for(const execution of f.control.executions) {
        assert.deepEqual(execution.outcome,outcome)
        assert.ok(execution.calls.every(call=>call.outcome))
      }
    }finally{await f.close()}
  }
})

test('context retains a completion once and only after its exact machine admission receipt',()=>{
  const response={...answer('Starting'),status:'tool_calls' as const,calls:[{id:'wire-id',name:'work',args:null}]}
  const first={id:'turn1',response,results:[{id:'wire-id',outcome:{status:'accepted' as const,content:{callId:'machine-call',executionId:'child'}}}]}
  const next={id:'turn2',response:answer('Done'),results:[],notifications:[{id:'machine-call',outcome:{status:'completed' as const,content:'OK'}}]}
  const context=new Context().append(first).append(next)
  assert.equal(context.turns.length,2)
  assert.throws(()=>new Context().append(next),/outstanding accepted call/)
  assert.throws(()=>context.append({...next,id:'turn3'}),/outstanding accepted call/)
  assert.throws(()=>new Context().append(first).append({...first,id:'turn3'}),/Invalid context call receipt/)
})

test('reactive context repair preserves the undelivered child outcome and never repeats the call',async()=>{
  const f=await fixture(2,true)
  try {
    await f.until(()=>f.control.executions.length===3&&f.control.view(f.root).waitingInput&&f.control.executions.some(e=>e.target.id==='child1'&&e.waitingInput))
    // Supply enough completed conversation turns for the normal compaction
    // policy to retain its recent window and summarize an earlier prefix.
    for(let i=0;i<6;i++) {
      await f.control.send(f.root,{id:'extra'+i,content:'Status '+i})
      await f.until(()=>f.model.requests.some(r=>r.messages?.some(m=>m.id==='extra'+i))&&f.control.view(f.root).waitingInput)
    }
    f.model.overflow=true
    const leaf=f.control.executions.find(e=>e.target.id==='child1')!
    await f.control.send(leaf.id,{id:'finish',content:'unique result'})
    await f.until(()=>f.model.requests.some(r=>r.summary&&r.notifications?.length)&&f.control.view(f.root).waitingInput)
    const final=f.model.requests.at(-1)!
    assert.equal(final.notifications?.[0]?.outcome.content,'unique result')
    assert.equal(f.control.executions.length,3)
    const state=await modelState(f.control, f.control.view(f.root).state!) as any
    assert.equal(state.context.turns.flatMap((t:any)=>t.notifications??[]).length,1)
  }finally{await f.close()}
})

test('the shared Client client sends and displays another answer while an attached child remains running',async()=>{
  const f=await fixture(3,true)
  const token='async-conversation-token-at-least-32-characters'
  const entry={target:'main',permissions:f.control.view(f.root).permissions,conversation:true as const}
  const machine=await hostAgentMachine(f,entry)
  const host=new Host(machine,{token,executionId:f.root,entry,
    limits:{calls:100,steps:200,concurrency:4,timeout:9000}},new TestClock())
  const storage=new Map<string,string>()
  let sequence=0
  const client=new Client(new Api({url:await host.listen(),token},fetch),{
    read:async key=>storage.get(key)??null,write:async(key,value)=>{storage.set(key,value)}},()=> 'client-'+(++sequence))
  const until=async(condition:()=>boolean)=>{
    const deadline=Date.now()+5000
    while(!condition()){assert.ok(Date.now()<deadline,'Client did not reach the boundary');await new Promise(resolve=>setTimeout(resolve,10))}
  }
  const visible=(text:string)=>client.conversation!.snapshot().messages.some(m=>m.role==='assistant'&&m.content===text)
  try {
    await client.connect()
    await until(()=>f.control.view(f.root).waitingInput&&f.control.executions.some(e=>e.target.id==='child2'&&e.waitingInput))
    assert.equal(visible('Starting'),false,'Tool admission does not publish internal decision prose')
    assert.equal(client.snapshot().execution?.status,'running')
    await client.conversation!.edit({text:'Are you there?',attachments:[]})
    await client.conversation!.send()
    await until(()=>visible('reply:Are you there?'))
    const child=f.control.executions.find(e=>e.target.id==='child2')!
    assert.equal(child.outcome,null)
    assert.equal(client.conversation!.snapshot().sending,false)
    assert.equal(f.control.executions.length,4)
    await f.control.send(child.id,{id:'done',content:'completed work'})
    await until(()=>visible('finished:completed'))
    assert.equal(visible('Starting'),false)
    assert.ok(visible('reply:Are you there?'))
  }finally{client.close();await host.close();await f.close()}
})
