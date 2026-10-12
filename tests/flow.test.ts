import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {Binding, StepHandler} from '../machine/control/step.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {setup, limits, flush, tool} from './helpers.ts'

const node = (id: string, step: StepHandler): Binding => ({id,version:'1',definition:{name:id,description:id},step})
const done = (content: any) => ({status:'completed' as const, content})

test('transfers preserve invocation identity, check input and recover without replaying positions', async t => {
  let a=0,b=0
  const bindings=[node('A',()=>{a++;return {state:null,consume:[],calls:[],result:done({number:3}),next:{target:'B',args:{number:3},permissions:[]}}}),
    node('B',({input})=>{b++;return {state:null,consume:[],calls:[],result:done(input)}})]
  const first=await setup(bindings);t.after(()=>first.control.close())
  const id=await first.control.start('A',null,['B'],limits)
  await first.control.pump()
  assert.equal(first.control.view(id).position?.target.id,'B')
  const records=await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored=await setup(bindings,new MemoryStore(records));t.after(()=>restored.control.close())
  assert.deepEqual(await restored.control.run(id),done({number:3}))
  assert.equal(a,1);assert.equal(b,1);assert.equal(restored.control.executions.length,1)
})

test('an asynchronous call survives A to F to G and is received exactly once by G',async t=>{
  let release!:(result:{isError:boolean;content:string})=>void
  const bindings=[tool(()=>new Promise(resolve=>{release=resolve}),'B'),
    node('A',({state})=>state===null?{state:'launched',consume:[],calls:[{target:'B',async:true}],again:true}
      :{state:null,consume:[],calls:[],result:done('from A'),next:{target:'F',args:'from A'}}),
    node('F',()=>({state:null,consume:[],calls:[],result:done('from F'),next:{target:'G',args:'from F'}})),
    node('G',({state,background,notifications})=>{
      assert.equal(background!.length,1)
      if(!notifications!.length)return {state:'waiting',consume:[],calls:[]}
      assert.equal(state,'waiting');assert.equal(notifications!.length,1)
      return {state:null,consume:notifications!.map(item=>item.id),calls:[],result:notifications![0]!.outcome}
    })]
  const {control}=await setup(bindings);t.after(()=>control.close())
  const id=await control.start('A',null,['B','F','G'],limits)
  for(let i=0;i<5;i++){await control.pump();await flush()}
  assert.equal(control.view(id).position?.target.id,'G');assert.equal(control.view(id).outcome,null)
  release({isError:false,content:'late result'});await flush()
  assert.deepEqual(await control.run(id),done('late result'))
  assert.equal(control.view(id).inbox.length,0)
})

test('transfer cannot abandon synchronous calls or widen authority; loops share the step allowance',async t=>{
  for(const mode of ['sync','authority','loop'] as const) await t.test(mode,async t=>{
    const bindings=[tool(()=>new Promise(()=>{}),'B'),node('A',({state})=> mode==='sync'&&state===null
      ?{state:1,consume:[],calls:[{target:'B'}],again:true}
      :{state:null,consume:[],calls:[],result:done('next'),next:{target:mode==='authority'?'denied':'A',args:'next'}})]
    const {control}=await setup(bindings);t.after(()=>control.close())
    const id=await control.start('A',null,['A','B'],{...limits,steps:4})
    if(mode==='sync'){
      for(let i=0;i<4;i++){await control.pump();await flush()}
      assert.equal(control.view(id).steps,1)
      assert.equal(control.view(id).position,undefined)
      await control.cancel(id)
      assert.equal(control.view(id).outcome?.status,'cancelled')
      return
    }
    const result=await control.run(id)
    assert.equal(result.status,'failed')
    assert.match(String(result.content),mode==='authority'?/permissions unavailable/:/step allowance/)
  })
})

test('the existing instance resumes its final position and preserves queued port input across transfers',async t=>{
  const port={input:true,output:true,limits:{messages:30,bytes:10000,pending:10}}
  const A={...node('A',()=>({state:null,consume:[],calls:[],result:done('prepared'),next:{target:'B',args:'prepared',permissions:[]}})),port}
  const B:Binding={id:'B',version:'1',definition:{name:'B',description:'Receiver',input:{},output:{}},port,
    step:({input,state,messages})=>{
      assert.equal(input,'prepared')
      if(!messages.length)return {state,consume:[],calls:[],wait:true}
      return {state:Number(state??0)+1,consume:[],consumeMessages:messages.map(m=>m.id),calls:[],result:done(messages[0]!.content)}
    },resume:({state})=>state}
  const {control}=await setup([A,B]);t.after(()=>control.close())
  const id=await control.start('A',null,['B'],limits)
  await control.send(id,{id:'first',content:'one'})
  assert.deepEqual(await control.run(id),done('one'));assert.equal(control.canResume(id),true)
  const receipt=await control.sendInstance(id,{id:'second',content:'two'},limits)
  assert.deepEqual(await control.run(receipt.executionId),done('two'))
  assert.equal(control.view(receipt.executionId).target.id,'B')
  assert.equal(await control.value(control.view(receipt.executionId).state!),2)
  assert.deepEqual(await control.sendInstance(id,{id:'second',content:'two'},limits),receipt)
})

test('transfer checks the typed boundary and endpoint before running a destination', async t => {
  for (const mode of ['input', 'port'] as const) await t.test(mode, async t => {
    let invoked = 0
    const destination: Binding = {...node('B', () => {
      invoked++
      return {state: null, consume: [], calls: [], result: done('wrong')}
    }), definition: {name: 'B', description: 'B', input: {type: 'integer'}},
      ...(mode === 'port' ? {port: {input: true, output: false, limits: {messages: 4, bytes: 1000, pending: 2}}} : {})}
    const {control} = await setup([node('A', () => ({state: null, consume: [], calls: [], result: done('local'),
      next: {target: 'B', args: mode === 'input' ? 'not a number' : 1}})), destination])
    t.after(() => control.close())
    const id = await control.start('A', null, ['B'], limits)
    const result = await control.run(id)
    assert.equal(result.status, 'failed')
    assert.match(String(result.content), mode === 'input' ? /integer/ : /compatible invocation ports/)
    assert.equal(invoked, 0)
  })
})

test('a transferred invocation recovers an interrupted background effect as unknown without dispatching it again', async t => {
  let dispatches = 0
  const bindings = [tool(() => {dispatches++; return new Promise(() => {})}, 'effect'),
    node('A', ({state}) => state === null
      ? {state: 1, consume: [], calls: [{target: 'effect', async: true}], again: true}
      : {state: null, consume: [], calls: [], result: done('next'), next: {target: 'B', args: 'next'}}),
    node('B', ({notifications = []}) => notifications.length
      ? {state: null, consume: notifications.map(n => n.id), calls: [], result: done(notifications[0]!.outcome.status)}
      : {state: null, consume: [], calls: []})]
  const first = await setup(bindings)
  t.after(() => first.control.close())
  const id = await first.control.start('A', null, ['effect', 'B'], limits)
  for (let i = 0; i < 4; i++) {await first.control.pump(); await flush()}
  assert.equal(first.control.view(id).position?.target.id, 'B')
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(await Array.fromAsync(first.store.read())))
  t.after(() => restored.control.close())
  assert.deepEqual(await restored.control.run(id), done('unknown'))
  assert.equal(dispatches, 1)
})

test('a Tool receives its original caller permissions during dispatch and recovery after a narrowed transfer', async t => {
  let dispatches = 0, recovered = '', original = ''
  const permissions = ['effect', 'B']
  const bindings: Binding[] = [{id: 'effect', version: '1', tool: {
    definition: {name: 'effect', description: 'Retain an external operation receipt'},
    execute: async (_, call) => {
      assert.deepEqual(call.permissions, permissions)
      original = call.id; dispatches++
      return new Promise(() => {})
    },
    recover: async (_, call) => {
      assert.deepEqual(call.permissions, permissions, 'Recovery observes the admitted caller, not the later empty position')
      recovered = call.id
      return {isError: false, content: 'Original receipt'}
    },
  }}, node('A', ({state, permissions: actual}) => {
    assert.deepEqual(actual, permissions)
    return state === null ? {state: 1, consume: [], calls: [{target: 'effect', async: true, permissions: []}], again: true}
      : {state: null, consume: [], calls: [], result: done(null), next: {target: 'B', permissions: []}}
  }), node('B', ({notifications = [], permissions: actual}) => {
    assert.deepEqual(actual, [])
    return {state: null, consume: notifications.map(item => item.id), calls: [],
      ...(notifications.length ? {result: notifications[0]!.outcome} : {})}
  })]
  const first = await setup(bindings); t.after(() => first.control.close())
  const id = await first.control.start('A', null, permissions, limits)
  for (let i = 0; i < 4; i++) {await first.control.pump(); await flush()}
  assert.equal(first.control.view(id).position?.target.id, 'B')
  assert.equal(dispatches, 1)
  await first.control.close()
  const next = await setup(bindings, new MemoryStore(await Array.fromAsync(first.store.read())))
  t.after(() => next.control.close())
  assert.deepEqual(await next.control.run(id), done('Original receipt'))
  assert.equal(recovered, original)
  assert.equal(dispatches, 1, 'Recovery does not repeat the external operation')
})
