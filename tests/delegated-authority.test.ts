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
import {Bindings} from '../machine/control/bindings.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'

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
    {id:'check',version:'1',tool:{definition:{name:'check',description:'Check the original admitted authority'},delegation:{permissions:['effect'],defaults:[]},execute:async(_args,call)=>{
      observedCall=call.id
      const accepted=await machine.queries.atCall(call.id)
      while(machine.inspect(accepted.id).position?.target.id!=='idle')await setImmediate(undefined,{signal:call.signal})
      const current=machine.inspect(accepted.id)
      assert.deepEqual(current.position?.permissions,[], 'Later authority must not replace the original call position')
      const invoke=new InvocationAccess(machine),recipient=new RecipientAccess(machine,clock)
      const target={root,entry:'work',limits:{calls:2,steps:8,concurrency:1,timeout:5000}}
      if(allowed){await invoke.authorize(root,'work',{kind:'call',call:call.id});await recipient.authorize(target,{kind:'call',call:call.id})}
      else{
        await assert.rejects(invoke.authorize(root,'work',{kind:'call',call:call.id}),/exceeds caller resource grants/)
        await assert.rejects(recipient.authorize(target,{kind:'call',call:call.id}),/exceeds caller resource grants/)
        await recipient.authorize(target,{kind:'delegation',call:call.id})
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

test('privileged invocation uses the explicit original Tool grant, independently of ordinary delegation', async t => {
  const clock = new TestClock(), code = new JavaScript()
  let store = new MemoryStore(), readRoot = '', writeRoot = '', originalCall = ''
  const delegated = ['read'], defaults = ['read']
  const open = () => compose(store, machine => [
    {id: 'entry', version: '1', definition: {name: 'entry', description: 'Call a privileged service'},
      step: ({calls, results}) => calls.length
        ? {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
        : {state: null, consume: [], calls: [{target: 'broker'}]}},
    {id: 'broker', version: '1', tool: {
      definition: {name: 'broker', description: 'Invoke under an independently granted scope'},
      delegation: {permissions: delegated, defaults},
      execute: async (_args, call) => {
        originalCall = call.id
        const access = new InvocationAccess(machine)
        await assert.rejects(access.authorize(readRoot, 'work', {kind: 'call', call: call.id}), /exceeds caller resource grants/)
        await assert.rejects(access.authorize(writeRoot, 'work', {kind: 'delegation', call: call.id}), /exceeds caller resource grants/)
        const authority = await access.authorize(readRoot, 'work', {kind: 'delegation', call: call.id})
        assert.deepEqual(authority, {source: {kind: 'delegation', call: call.id}, permissions: ['read']})
        return {isError: false, content: authority}
      },
    }},
    ...['read', 'write'].map(id => ({id, version: '1', tool: {definition: {name: id, description: 'Controlled resource'},
      execute: async () => assert.fail('Authority inspection must not dispatch a resource')}})),
  ], 1, {clock, load: compositionLoader(new ModelCatalog([]), ['read', 'write'], code)})
  let machine = await open()
  t.after(async () => {await machine.close(); await code.close()})
  const prepare = (tool: string) => machine.prepare(buildComposition([{path: 'work.md', content:
    `---\nname: work\ndescription: Use the selected resource\nlanguage: javascript\ntools: [${tool}]\n---\nexport default (input, tools) => tools.${tool}(input)`}],
    'work', [], [tool]), [tool])
  readRoot = await prepare('read'); writeRoot = await prepare('write')
  // Mutating supplier-owned arrays after registration cannot widen a Target.
  delegated.push('write'); defaults.push('write')
  const execution = await machine.start('entry', undefined, ['broker'], {calls: 4, steps: 8, concurrency: 1, deadline: 11000})
  assert.equal((await machine.run(execution)).status, 'completed')
  const original = machine.inspect(execution).calls[0]!
  assert.deepEqual(original.target?.delegation, {permissions: ['read'], defaults: ['read']})
  await machine.close(); store = new MemoryStore(await Array.fromAsync(store.read())); machine = await open()
  assert.deepEqual(machine.targets.find(target => target.id === 'broker')?.delegation?.permissions, ['read', 'write'])
  const access = new InvocationAccess(machine)
  assert.deepEqual((await access.authorize(readRoot, 'work', {kind: 'delegation', call: originalCall}, false)).permissions, ['read'])
  await assert.rejects(access.authorize(writeRoot, 'work', {kind: 'delegation', call: originalCall}, false), /exceeds caller resource grants/)
  assert.deepEqual(machine.inspect(execution).calls[0], original)
})

test('a Tool cannot infer delegation from its name, arguments or an invalid grant declaration', async t => {
  const clock = new TestClock(), code = new JavaScript()
  let root = ''
  const machine = await compose(new MemoryStore(), machine => [
    {id: 'entry', version: '1', definition: {name: 'entry', description: 'Request an ordinary Tool'},
      step: ({calls, results}) => calls.length ? {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
        : {state: null, consume: [], calls: [{target: "machine.package.start", args: {delegation: {permissions: ['read'], defaults: ['read']}}}]}},
    {id: "machine.package.start", version: '1', tool: {definition: {name: "machine.package.start", description: 'An ordinary Tool with no delegation'},
      execute: async (_args, call) => {
        await assert.rejects(new InvocationAccess(machine).authorize(root, 'work', {kind: 'delegation', call: call.id}), /no independent delegation authority/)
        return {isError: false, content: 'refused'}
      }}},
  ], 1, {clock, load: compositionLoader(new ModelCatalog([]), [], code)})
  t.after(async () => {await machine.close(); await code.close()})
  root = await machine.prepare(buildComposition([{path: 'work.md', content: '---\nname: work\ndescription: Empty work\nlanguage: javascript\n---\nexport default () => null'}], 'work'), [])
  const id = await machine.start('entry', undefined, ["machine.package.start"], {calls: 2, steps: 6, concurrency: 1, deadline: 11000})
  assert.deepEqual(await machine.run(id), {status: 'completed', content: 'refused'})
  const invalid: Binding = {id: 'broker', version: '1', tool: {definition: {name: 'broker', description: 'Invalid delegation'},
    delegation: {permissions: ['read'], defaults: ['write']}, execute: async () => assert.fail('Invalid registration must refuse')}}
  assert.throws(() => new Bindings([invalid]), /defaults within that grant/)
  const permitted = {...invalid, tool: {...invalid.tool, delegation: {permissions: ['read'], defaults: ['read']}}}
  assert.notDeepEqual(targetOf(permitted), targetOf({...permitted, tool: {...permitted.tool, delegation: {permissions: ['read', 'write'], defaults: ['read']}}}))
})
