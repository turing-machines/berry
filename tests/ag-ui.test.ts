import {test} from 'node:test'
import assert from 'node:assert/strict'
import {HttpAgent} from '@ag-ui/client'
import {EventSchema} from '@ag-ui/core/schemas'
import {compose} from '../composition/compose.ts'
import {Host} from '../composition/host.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {runInput,TextProjection} from '../adapters/ag-ui/protocol.ts'
import {hostAgentId, hostAgentLoader, installHostAgent} from './fixtures/host-agent.ts'

const token='agui-test-token-at-least-thirty-two-characters'
async function fixture(store=new MemoryStore(),held?:Promise<void>,output?:Json){
  let effects=0
  const effect:Binding={id:'effect',version:'1',tool:{definition:{name:'effect',description:'Controlled effect',input:{},output:{}},execute:async()=>{effects++;await held;return {isError:false,content:output??{count:effects}}}}}
  const prepare:Binding={id:'prepare',version:'1',tool:{definition:{name:'prepare',description:'Controlled preparation',input:{},output:{}},execute:async()=>({isError:false,content:null})}}
  const worker:Binding={id:'finite',version:'1',definition:{name:'finite',description:'AG-UI routine',input:{type:'object'},output:{}},
    port:{input:false,output:true,limits:{messages:16,bytes:65536,pending:1}},
    step:({state,input,results})=>state===null?{state:1,consume:[],calls:[{target:'prepare'}],updates:[{kind:'message',content:{type:'response.completed',response:{content:'Before effect'}}}]}:
      state===1?{state:2,consume:results.map(r=>r.id),calls:[{target:'effect',args:input!}]}:
      {state,consume:results.map(r=>r.id),calls:[],updates:[{kind:'message',content:'Retained '},{kind:'message',content:'answer'},{kind:'message',content:{type:'response.completed',response:{id:'answer',content:'Retained answer'}}}],result:{status:'completed',content:results[0]!.outcome.content}}}
  const machine=await compose(store,()=>[worker,effect,prepare],2,{load:hostAgentLoader})
  const entry={target:'finite',permissions:['effect','prepare']}
  await installHostAgent(machine,entry)
  const host=new Host(machine,{entry,token,limits:{calls:8,steps:16,concurrency:1,timeout:30000}},new SystemClock())
  const url=await host.listen()
  return {machine,host,url,store,effects:()=>effects,close:()=>host.close()}
}
const input={threadId:'thread',runId:'run',protocolVersion:'1.0',messages:[{id:'user',role:'user',content:'Remember this'}],state:{note:'explicit'},tools:[],context:[],forwardedProps:{target:hostAgentId('finite')}}
const post=(url:string,body:Json,auth=token)=>fetch(url+'/resources/ag-ui/events',{method:'POST',headers:{authorization:`Bearer ${auth}`,'content-type':'application/json'},body:JSON.stringify(body)})
const events=async(response:Response)=>(await response.text()).trim().split('\n\n').filter(Boolean).map(line=>JSON.parse(line.slice(6)))

test('official HttpAgent drives native bounded work, receives tool and text events and returns its result',async t=>{
  const f=await fixture();t.after(f.close)
  const agent=new HttpAgent({url:f.url+'/resources/ag-ui/events',headers:{authorization:`Bearer ${token}`},threadId:'official',initialMessages:[{id:'u',role:'user',content:'Hello'}],initialState:{kept:true}})
  const observed:string[]=[]
  const result=await agent.runAgent({runId:'official-run',forwardedProps:{target:hostAgentId('finite')}},{onEvent:({event})=>{observed.push(event.type)}})
  assert.ok(agent.messages.some(message=>message.role==='assistant' && message.content==='Retained answer'))
  assert.equal(f.effects(),1)
  assert.ok(observed.includes('TOOL_CALL_RESULT'))
  assert.deepEqual(result.result,{count:1})
  assert.ok(observed.includes('RUN_FINISHED'))
  const native=await f.machine.value(f.machine.executions[0]!.input!) as any
  assert.equal(native.messages[0].content,'Hello');assert.deepEqual(native.state,{kept:true})
})

test('exact full-input retry and backend restart replay one admitted run without repeating work',async t=>{
  const f=await fixture();t.after(f.close)
  const first=await events(await post(f.url,input))
  first.forEach(item=>assert.ok(EventSchema.safeParse(item).success,JSON.stringify(item)))
  assert.equal(first[0].type,'RUN_STARTED');assert.equal(first.at(-1).type,'RUN_FINISHED')
  assert.ok(first.findIndex(e=>e.delta==='Before effect')<first.findIndex(e=>e.type==='TOOL_CALL_START' && e.toolCallName==='effect'))
  assert.deepEqual(await events(await post(f.url,input)),first)
  assert.equal(f.effects(),1)
  const changed=await post(f.url,{...input,state:{note:'changed'}})
  assert.equal(changed.status,409);await changed.text()
  await f.close()
  const reopened=await fixture(new MemoryStore(await Array.fromAsync(f.store.read())));t.after(reopened.close)
  assert.deepEqual(await events(await post(reopened.url,input)),first)
  assert.equal(reopened.effects(),0)
})

test('the owner AG-UI endpoint preserves complete large Tool arguments and results within its existing event allowance',async t=>{
  const output={report:'Actual report. '.repeat(6000)},f=await fixture(undefined,undefined,output);t.after(f.close)
  const request={...input,state:{context:'Retained context. '.repeat(6000)}}
  const observed=await events(await post(f.url,request))
  assert.ok(observed.every(item=>EventSchema.safeParse(item).success))
  const call=observed.find(item=>item.type==='TOOL_CALL_START' && item.toolCallName==='effect')
  assert.deepEqual(JSON.parse(observed.find(item=>item.type==='TOOL_CALL_ARGS' && item.toolCallId===call.toolCallId).delta),request)
  assert.deepEqual(JSON.parse(observed.find(item=>item.type==='TOOL_CALL_RESULT' && item.toolCallId===call.toolCallId).content).content,output)
  assert.deepEqual(observed.at(-1).result,output)
})

test('protocol data cannot install client tools, acquire target grants or bypass HTTP authority',async t=>{
  const f=await fixture();t.after(f.close)
  assert.equal((await post(f.url,input,'wrong')).status,401)
  for(const value of [ {...input,forwardedProps:{target:'finite'}}, {...input,forwardedProps:{target:'effect'}}, {...input,protocolVersion:'2.0'}, {...input,tools:[{name:"computer.exec",description:'escape',parameters:{}}]}, {...input,resume:[{}]} ]){
    const response=await post(f.url,value)
    assert.equal(response.status,409);await response.text()
  }
  assert.equal(f.machine.executions.length,0)
  assert.throws(()=>runInput({...input,extra:true}),/Unknown/)
})


test('disconnect only closes observation; explicit cancellation preserves the admitted identity',{timeout:10000},async t=>{
  const held=Promise.withResolvers<void>(),f=await fixture(undefined,held.promise);t.after(f.close);t.after(()=>held.resolve())
  const response=await post(f.url,input),reader=response.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value),/RUN_STARTED/)
  await reader.cancel()
  while(!f.effects())await new Promise(resolve=>setTimeout(resolve,1))
  const id=f.machine.executions[0]!.id
  assert.equal(f.machine.inspect(id).outcome,null)
  const cancelled=await fetch(f.url+'/resources/ag-ui',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
    body:JSON.stringify({operation:'cancel',threadId:input.threadId,runId:input.runId,target:hostAgentId('finite')})})
  assert.equal(cancelled.status,200)
  held.resolve()
  const replay=await events(await post(f.url,input))
  assert.deepEqual(replay.at(-1).outcome,{type:'cancelled'})
  assert.equal(f.machine.executions.length,1)
  assert.equal(f.effects(),1)
})


test('AG-UI visible chunks close without duplication and partial output survives an interrupted response',()=>{
  const text=new TextProjection()
  const streamed=[...text.write('first','Hello '),...text.write('second','world'),...text.complete('final','Hello world')]
  assert.deepEqual(streamed.map(item=>(item as any).type),['TEXT_MESSAGE_START','TEXT_MESSAGE_CONTENT','TEXT_MESSAGE_CONTENT','TEXT_MESSAGE_END'])
  assert.ok(streamed.every(item=>(item as any).messageId==='first'))
  const partial=[...text.write('partial','Visible before failure'),...text.close()]
  assert.equal((partial[1] as any).delta,'Visible before failure')
  assert.equal((partial.at(-1) as any).type,'TEXT_MESSAGE_END')
})
