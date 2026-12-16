import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {addAbortListener} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {HttpAgent} from '@ag-ui/client'
import {SystemClock} from '../adapters/clock/system.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {sqliteWriterTimeoutMs} from '../host/execution-limits.ts'
import {testLog} from './diagnostics.ts'
import {History} from '../runtime/history/history.ts'
import {runHost} from './fixtures/run-host.ts'
import {Berry} from '../sdk/client/api.ts'

test('the official AG-UI client observes and replays one scoped runtime session across disconnect and restart', async t => {
  const directory=await mkdtemp(join(tmpdir(),'berry-agui-'))
  await using resources = new AsyncDisposableStack()
  resources.defer(()=>rm(directory,{recursive:true,force:true}))
  const limits={entries:256,valueBytes:1<<20,pending:8,timeoutMs:sqliteWriterTimeoutMs}, token=randomUUID()
  const log=testLog()
  let effects=0
  const hold=Promise.withResolvers<void>()
  async function serve(){
    const stop=new AbortController(),ready=Promise.withResolvers<string>()
    const store=await SQLiteStore.open(join(directory,'history.db'),limits,log)
    const running=runHost({extensions:[],log,requestBytes:limits.valueBytes,authenticate:value=>value===token?
      {scope:'agui',entries:['main'],permissions:['main','effect'],deadline:Number.MAX_SAFE_INTEGER}:undefined,
      configure:()=>({id:'agui',history:new History('agui',store,limits),clock:new SystemClock(),identify:randomUUID,
        limits:{sessions:4,calls:8,dispatches:2,receipts:32,cleanupMs:1000,valueBytes:65536,io:{messages:4,bytes:8192}},
        bindings:[{id:'main',body:{main:true},imports:{effect:'effect'},executor:{tools:()=>['effect'],release:async()=>{},async execute(ctx){
          await ctx.io.write('Started work')
          return (await ctx.call('effect',ctx.input)).wait()
        }}},{id:'effect',body:{effect:true},executor:{release:async()=>{},async execute(ctx){
          effects++
          if ('object'===typeof ctx.input && ctx.input && 'runId' in ctx.input && ctx.input.runId==='interrupted') await hold.promise
          return {status:'completed',value:{result:42}}
        }}}]})}, AbortSignal.any([stop.signal,t.signal]),ready.resolve)
    try {
      const url=await Promise.race([ready.promise,running.then(()=>{throw Error('Host closed before listening')})])
      return {url,async close(){stop.abort();try {await running} finally {await store.close()}}}
    } catch (error) {stop.abort();await store.close();throw error}
  }
  let host=await serve()
  resources.defer(async()=>{hold.resolve();await host.close()})
  const input={threadId:'test',runId:'interrupted',state:{},messages:[],tools:[],context:[],forwardedProps:{target:'main'}}
  const post=(data:unknown,credential: string=token)=>fetch(host.url+'/resources/ag-ui/events',{method:'POST',
    headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(data),signal:t.signal})
  assert.equal((await post(input,'unknown')).status,401)
  assert.equal((await post({...input,extra:true})).status,400)
  assert.equal((await post({...input,forwardedProps:{target:'effect'}})).status,403)
  const stream=await post(input)
  assert.equal(stream.status,200)
  const reader=stream.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value),/RUN_STARTED/)
  await reader.cancel()
  hold.resolve()
  // A different serialization by the vendor client has a different accepted
  // input. Exercise byte-identical protocol replay before and after restart.
  const peer=new HttpAgent({url:host.url+'/resources/ag-ui/events',headers:{authorization:'Bearer '+token},threadId:'official',initialState:{}})
  resources.use(addAbortListener(t.signal,()=>peer.abortRun()))
  const events:string[]=[]
  const result=await peer.runAgent({runId:'official',forwardedProps:{target:'main'}},{onEvent:({event})=>{events.push(event.type)}})
  assert.ok(events.includes('TOOL_CALL_RESULT'))
  assert.deepEqual(result.result,{result:42})
  assert.ok(peer.messages.some(message=>message.content==='Started work'))
  const replay=async()=>{const response=await post(input);assert.equal(response.status,200);return response.text()}
  const before=await replay()
  assert.match(before,/RUN_FINISHED/)
  assert.equal((await post({...input,state:{changed:true}})).status,409)
  await host.close()
  host=await serve()
  assert.equal(await replay(),before)
  assert.equal(effects,2)
  const sdk=new Berry({url:host.url,token})
  try {assert.equal((await sdk.listSessions({limit:10},t.signal)).items.length,2)} finally {sdk.dispose()}
})
