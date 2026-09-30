import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Presentation} from '../composition/presentation.ts'
import {a2uiRenderer,htmlRenderer,mcpAppRenderer} from '../composition/ui-renderers.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {importBundle} from '../machine/memory/bundle.ts'

const limits=()=>({calls:12,steps:32,concurrency:2,deadline:Date.now()+30000})
const html={uri:'file:///index.html',mimeType:'text/html',text:'<!doctype html><title>Direct UI</title><button>Interactive content</button>'}
const config={title:'Direct UI',fallback:'An ordinary interface',index:html.uri,resources:[html],
  actions:[{name:'load',tool:'get_instance_state',uses:8,access:{state:'instance'},limits:{calls:1,steps:3,concurrency:1,timeout:30000}},
    {name:'save',tool:'set_instance_state',uses:8,access:{state:'instance'},limits:{calls:1,steps:3,concurrency:1,timeout:30000}}]}
const grants=['publish_ui','present_ui','retire_ui','get_instance_state','set_instance_state']

async function fixture(store=new MemoryStore(),capabilityVersion='1',configureActions=true) {
  const clock=new SystemClock()
  let ui!:Presentation
  // The producer already exists; there is no compiler, loader or installation
  // in this machine. It only calls the explicitly supplied UI capabilities.
  const producer:Binding={id:'producer',version:'1',definition:{name:'producer',description:'Use machine UI capabilities',input:{},output:{}},
    port:{input:false,output:true,limits:{messages:16,bytes:65536,pending:1}},
    step:({input,state,results})=>{
      if(state===null)return{state:1,consume:[],calls:[{target:'publish_ui',args:input!}]}
      const result=results[0]!
      if(result.outcome.status!=='completed')return{state,consume:[result.id],calls:[],result:result.outcome}
      if(state===1)return{state:result.outcome.content,consume:[result.id],calls:[{target:'present_ui',args:{presentation:[result.outcome.content]},output:true}]}
      return{state,consume:[result.id],calls:[],result:{status:'completed',content:state}}
    }}
  const capability:Binding={id:'echo',version:capabilityVersion,tool:{definition:{name:'echo',description:'An explicitly versioned capability',input:{},output:{}},
    execute:async input=>({isError:false,content:input as Json})}}
  const machine=await compose(store,m=>{ui=new Presentation(m,clock,[htmlRenderer,a2uiRenderer,mcpAppRenderer]);return[producer,capability,...ui.bindings.filter(binding=>configureActions||binding.id!=='ui_action')]},2)
  const publish=async(input:Json=config,permissions=grants)=>{
    const id=await machine.start('producer',input,permissions,limits())
    return{id,outcome:await machine.run(id)}
  }
  return{machine,ui,publish,close:async()=>{await ui.close();await machine.close()}}
}

test('an existing agent publishes interactive UI and durable Tool actions without any agent build, preparation or installation',async t=>{
  const f=await fixture();t.after(f.close)
  const {id,outcome}=await f.publish()
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  const source=outcome.content as {surface:string;revision:number}
  assert.equal(f.machine.installations.length,0)
  assert.deepEqual(f.machine.inspect(id).calls.map(call=>call.target!.definition.name),['publish_ui','present_ui'])
  const records=(await f.machine.read(id)).records
  assert.deepEqual(records[0]!.content,{presentation:[source]})
  const before=f.machine.revision,url=await f.ui.mount(source,'direct-mount')
  assert.match(await(await fetch(url)).text(),/Interactive content/)
  assert.equal(f.machine.revision,before,'Rendering does not create work')
  const save=await f.ui.surfaces.accept(source,'save',{key:'notes',version:0,value:['Kept']},'save-once')
  const saved=await f.machine.run(save.executionId!)
  assert.equal(saved.status,'completed')
  const load=await f.ui.surfaces.accept(source,'load',{key:'notes'},'load-once')
  assert.deepEqual((await f.machine.run(load.executionId!)).content,saved.content)
  assert.deepEqual(f.machine.inspect(save.executionId!).calls.map(call=>call.target!.definition.name),['set_instance_state'])
  assert.equal((await f.ui.surfaces.accept(source,'save',{key:'notes',version:0,value:['Kept']},'save-once')).executionId,save.executionId)
  assert.equal(f.machine.installations.length,0)
  const retained=await f.ui.surfaces.resolve(source)
  const closure=importBundle(await f.machine.export((retained.document.content as {resources:{$ref:string}}).resources.$ref))
  assert.ok(Array.isArray(closure.memory.get(closure.root)))
})

test('UI publication cannot turn document content into capability grants or widen an existing instance',async t=>{
  const f=await fixture();t.after(f.close)
  assert.equal((await f.publish({...config,actions:[]},[])).outcome.status,'failed')
  const denied=await f.publish(config,['publish_ui','present_ui'])
  assert.equal(denied.outcome.status,'failed')
  assert.match(JSON.stringify(denied.outcome.content),/already granted Tool/)
  assert.equal((await f.ui.surfaces.list()).length,0)
  const excessive=await f.publish({...config,actions:config.actions.map(action=>({...action,uses:256}))})
  assert.equal(excessive.outcome.status,'failed')
  assert.match(JSON.stringify(excessive.outcome.content),/uses.*128/)
  assert.equal((await f.ui.surfaces.list()).length,0)
  const malformed=await f.publish({...config,resources:[{...html,blob:'dGV4dA=='}]})
  assert.equal(malformed.outcome.status,'failed')
  assert.equal((await f.ui.surfaces.list()).length,0)
  const noAccess=await f.publish({...config,actions:config.actions.map(({access,...action})=>action)})
  assert.equal(noAccess.outcome.status,'completed')
  const source=noAccess.outcome.content as {surface:string;revision:number}
  const action=await f.ui.surfaces.accept(source,'save',{key:'notes',version:0,value:'forbidden'},'denied')
  assert.equal((await f.machine.run(action.executionId!)).status,'failed')
})

test('missing action execution capability refuses binding before publishing unusable controls',async t=>{
  const f=await fixture(new MemoryStore(),'1',false);t.after(f.close)
  const result=await f.publish()
  assert.equal(result.outcome.status,'failed')
  assert.match(JSON.stringify(result.outcome.content),/execution is not configured/)
  assert.equal((await f.ui.surfaces.list()).length,0)
  assert.equal((await f.publish({...config,actions:[]})).outcome.status,'completed','Rendering needs no action runner')
})

test('direct documents and their exact Tool receipts survive host restart without installing a composition',async t=>{
  const store=new MemoryStore(),f=await fixture(store)
  t.after(f.close)
  const source=(await f.publish()).outcome.content as {surface:string;revision:number}
  const input={key:'notes',version:0,value:['Survives restart']}
  const accepted=await f.ui.surfaces.accept(source,'save',input,'retained-save')
  assert.equal((await f.machine.run(accepted.executionId!)).status,'completed')
  const records:string[]=[];for await(const record of store.read())records.push(record)
  await f.close()
  const reopened=await fixture(new MemoryStore(records));t.after(reopened.close)
  assert.equal(reopened.machine.installations.length,0)
  const before=reopened.machine.executions.length
  assert.equal((await reopened.ui.surfaces.accept(source,'save',input,'retained-save')).executionId,accepted.executionId)
  assert.equal(reopened.machine.executions.length,before)
  const url=await reopened.ui.mount(source,'after-restart')
  assert.match(await(await fetch(url)).text(),/Interactive content/)
  const load=await reopened.ui.surfaces.accept(source,'load',{key:'notes'},'read-after-restart')
  assert.deepEqual((await reopened.machine.run(load.executionId!)).content,(await reopened.machine.run(accepted.executionId!)).content)
})

test('a changed Tool cannot replace the exact retained action, while accepted outcomes remain recoverable',async t=>{
  const store=new MemoryStore(),f=await fixture(store);t.after(f.close)
  const actions=[{name:'echo',tool:'echo',uses:8,limits:{calls:1,steps:3,concurrency:1,timeout:30000}}]
  const source=(await f.publish({...config,actions},[...grants,'echo'])).outcome.content as {surface:string;revision:number}
  const first=await f.ui.surfaces.accept(source,'echo',{message:'Original'},'original')
  assert.equal((await f.machine.run(first.executionId!)).status,'completed')
  const records:string[]=[];for await(const record of store.read())records.push(record)
  await f.close()
  const reopened=await fixture(new MemoryStore(records),'2');t.after(reopened.close)
  assert.equal((await reopened.ui.surfaces.accept(source,'echo',{message:'Original'},'original')).executionId,first.executionId)
  const before=reopened.machine.executions.length
  await assert.rejects(reopened.ui.surfaces.accept(source,'echo',{message:'New'},'new'),/unavailable or changed/)
  assert.equal(reopened.machine.executions.length,before,'A changed Tool must not be invoked by an old publication')
})
