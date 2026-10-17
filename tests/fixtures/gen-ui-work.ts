import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {jsonRenderer} from '../../composition/ui-renderers.ts'
import type {UIRenderer} from '../../composition/ui-renderers.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {buildComposition} from '../../native/build.ts'
import {Agents,agentId} from '../../machine/agents.ts'
import {packageBundle} from '../../machine/package.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {CodeRuntime} from '../../machine/code.ts'

const literal=(value:Json)=>({$literal:value})
export const workPresentation={when:'accepted',value:{
  format:literal('json-render'),title:literal('Work'),fallback:literal('Open original work'),
  document:{catalogId:'$.catalogs[0].id',catalogVersion:'$.catalogs[0].version',spec:{
    root:literal('work'),state:literal({}),elements:{work:{type:literal('ReferenceChip'),props:{
      title:literal('Work'),detail:'$.input.goal',reference:{kind:literal('execution'),id:'$.call.executionId'},
    }}},
  }},
}}
const completedPresentation = {
  when: 'completed',
  value: {
    ...workPresentation.value,
    document: {
      ...workPresentation.value.document,
      spec: {
        root: literal('work'),
        state: literal({}),
        elements: {work: {type: literal('Card'), props: {title: '$.output.goal'}}},
      },
    },
  },
}
const port={input:true,output:true,limits:{messages:256,bytes:1048576,pending:8}}
const source=(name:string,fields:Record<string,unknown>,body:string)=>({path:name+'.md',content:`---\n${JSON.stringify({name,description:name+' work witness',language:'javascript',...fields})}\n---\n${body}`})

export async function genUIWorkFixture(timeout=30000, completed=false, store=new MemoryStore(), presentation:Json=workPresentation,
  code:CodeRuntime & {close():Promise<void>}=new JavaScript(), renderers:readonly UIRenderer[]=[jsonRenderer], retained:readonly (readonly UIRenderer[])[]=[]) {
  const clock=new SystemClock(),catalog=new ModelCatalog([])
  const held=Promise.withResolvers<void>(),ready=Promise.withResolvers<void>()
  let starts=0,ui!:UIHost
  const grants=['hold',"machine.ui.publish"]
  const machine=await compose(store,machine=>{
    ui=new UIHost(machine,clock,renderers,retained)
    return [...ui.bindings,{id:'hold',version:'1',tool:{definition:{name:'hold',description:'Hold original work',input:{}},
      async execute(input:Json|undefined,call:{signal:AbortSignal}){
        starts++;if(starts===2)ready.resolve()
        await Promise.race([held.promise,new Promise<void>(resolve=>call.signal.addEventListener('abort',()=>resolve(),{once:true}))])
        return {isError:false,content:input??null}
      }}}]
  },4,{clock,load:compositionLoader(catalog,grants,code)})
  const sources=[
    source('coordinator',{port,conversation:true,tools:[{worker:{async:true,...(completed?{output:true}:{presentation})}},"machine.ui.publish"]},
      `export default async function(input,tools,context){
        context.emit({type:'response.completed',response:{id:'before',content:'Starting two independent tasks.'}})
        const work=input.map(goal=>tools.worker({goal}))
        await Promise.all(work.map(call=>context.receipt(call)))
        context.emit({type:'response.completed',response:{id:'after',content:'Both original tasks are admitted.'}})
        return await Promise.all(work)
      }`),
    source('worker',completed?{port,tools:["machine.ui.publish",{hold:{presentation:completedPresentation}}]}:{port:{...port,input:false},tools:['hold']},
      `export default async function(input,tools,context){
        context.emit({type:'response.completed',response:{id:'started',content:'Working on '+input.goal}})
        const result=await tools.hold(input)
        context.emit({type:'response.completed',response:{id:'finished',content:'Completed '+input.goal}})
        return result
      }`),
  ]
  const root=await machine.prepare(packageBundle(buildComposition(sources,'coordinator',[],grants),{name:'test/work-presentation',version:'1'},
    {coordinator:{entry:'coordinator',title:'Coordinator',description:'Coordinate independent work'}}),grants)
  if(!machine.selections.some(item=>item.id==='coordinator'))await machine.selectInstallation('coordinator',0,root)
  const entry=machine.installations.find(item=>item.root===root)!.installation.exports[0]!
  const limits={calls:32,steps:64,concurrency:4,timeout}
  const agents=new Agents(machine,{entry,limits},clock)
  const id=await agents.start(agentId('coordinator','coordinator'),['Cinema website','Cafe website'],'home')
  return {store,machine,ui,code,clock,agents,entry,id,root,limits,ready:ready.promise,release:()=>held.resolve(),starts:()=>starts,
    close:async()=>{held.resolve();await ui.close();await machine.close();code.close()}}
}
