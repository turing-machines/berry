import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {RecipientAccess} from '../composition/recipient.ts'
import {InvocationAccess} from '../machine/invocation-authority.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import {TestClock} from './helpers.ts'
import {setImmediate} from 'node:timers/promises'

for (const allowed of [false, true]) test(`delegation retains its admitted position across later transfer and recovery: allowed=${allowed}`, async t => {
  const clock = new TestClock(), code = new JavaScript()
  let store = new MemoryStore(), root = '', observedCall = '', checked = false
  const open = () => compose(store, machine => [
    {id:'entry',version:'1',definition:{name:'entry',description:'Narrow before delegation'}, step:()=>({state:null,consume:[],calls:[],
      result:{status:'completed',content:null},next:{target:'delegate',permissions:['check','idle',...(allowed?['effect']:[])]}})},
    {id:'delegate',version:'1',definition:{name:'delegate',description:'Admit delegation and move again'},step:({calls})=>!calls.length
      ? {state:null,consume:[],calls:[{target:'check',async:true}],again:true}
      : {state:null,consume:[],calls:[],result:{status:'completed',content:null},next:{target:'idle',permissions:[]}}},
    {id:'idle',version:'1',definition:{name:'idle',description:'Wait without authority'},step:({results})=>({state:null,
      consume:results.map(item=>item.id),calls:[],...(results.length?{result:{status:'completed',content:null}}:{})})},
    {id:'effect',version:'1',tool:{definition:{name:'effect',description:'Forbidden observable effect'},execute:async()=>assert.fail('No effect may execute in this authority witness')}},
    {id:'check',version:'1',tool:{definition:{name:'check',description:'Check the original admitted authority'},execute:async(_args,call)=>{
      observedCall=call.id
      const accepted=await machine.queries.atCall(call.id)
      while(machine.inspect(accepted.id).position?.target.id!=='idle')await setImmediate(undefined,{signal:call.signal})
      const current=machine.inspect(accepted.id)
      assert.deepEqual(current.position?.permissions,[], 'Later authority must not replace the original call position')
      const invoke=new InvocationAccess(machine),recipient=new RecipientAccess(machine,clock)
      const target={root,entry:'work',limits:{calls:2,steps:8,concurrency:1,timeout:5000}}
      if(allowed){await invoke.authorize(root,'work',{kind:'call',call:call.id});await recipient.authorize(target,call.id)}
      else{
        await assert.rejects(invoke.authorize(root,'work',{kind:'call',call:call.id}),/exceeds caller resource grants/)
        await assert.rejects(recipient.authorize(target,call.id),/exceeds caller resource grants/)
        await new RecipientAccess(machine,clock,['effect']).authorize(target,call.id)
      }
      checked=true;return {isError:false,content:null}
    }}},
  ],2,{clock,load:compositionLoader(new ModelCatalog([]),['effect'],code)})
  let machine=await open()
  t.after(async()=>{await machine.close();await code.close()})
  root=await machine.prepare(buildComposition([{path:'work.md',content:'---\nname: work\ndescription: Require an explicit effect grant\nlanguage: javascript\ntools: [effect]\n---\nexport default (input, tools) => tools.effect(input)'}],'work',[],['effect']),['effect'])
  const id=await machine.start('entry',undefined,['delegate','check','idle','effect'],{calls:4,steps:12,concurrency:2,deadline:11000})
  const outcome=await machine.run(id)
  assert.equal(checked,true,JSON.stringify({outcome,execution:machine.inspect(id)}))
  const original=machine.inspect(id).calls.find(call=>call.id===observedCall)!
  assert.equal(original.outcome?.status,'completed',JSON.stringify(original.outcome))
  await machine.close();store=new MemoryStore(await Array.fromAsync(store.read()));machine=await open()
  const authority=new InvocationAccess(machine)
  if(allowed)assert.deepEqual((await authority.authorize(root,'work',{kind:'call',call:observedCall},false)).permissions,['effect'])
  else await assert.rejects(authority.authorize(root,'work',{kind:'call',call:observedCall},false),/exceeds caller resource grants/)
  assert.deepEqual(machine.inspect(id).calls.find(call=>call.id===observedCall),original)
})
