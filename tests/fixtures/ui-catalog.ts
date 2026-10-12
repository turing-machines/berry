import {instanceTools} from '../../composition/instance.ts'
import {compose} from '../../composition/compose.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {htmlRenderer,jsonRenderer,type UIRenderer} from '../../composition/ui-renderers.ts'
import {descriptor} from '../../adapters/json-render/catalog.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {stateTools} from '../../machine/state.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {SurfaceReference} from '../../machine/ui/content.ts'

export const document={catalogId:descriptor.id,catalogVersion:descriptor.version,spec:{root:'root',state:{tab:'edit',form:{key:'catalog-record',version:0,value:{note:''}}},elements:{
  root:{type:'Card',props:{title:'Installed component catalog'},children:['tabs','edit','records']},
  tabs:{type:'Tabs',props:{tabs:[{label:'Edit',value:'edit'},{label:'Records',value:'records'}],value:{$bindState:'/tab'}}},
  edit:{type:'Stack',props:{direction:'vertical'},visible:{$state:'/tab',eq:'edit'},children:['note','save','hostile']},
  note:{type:'Input',props:{label:'Note',name:'note',value:{$bindState:'/form/value/note'}}},
  save:{type:'Button',props:{label:'Save note'},on:{press:{action:'submit',params:{action:'save',input:{$state:'/form'}}}}},
  hostile:{type:'Text',props:{text:'</script><script>globalThis.injected=true</script>'}},
  records:{type:'Stack',visible:{$state:'/tab',eq:'records'},props:{direction:'vertical'},children:['table','carousel']},
  table:{type:'Table',props:{columns:['Product','Quantity'],rows:[['Apples','3'],['Milk','1']]}},
  carousel:{type:'Carousel',props:{items:[{title:'Choose',description:'Select a product'},{title:'Review',description:'Review the list'},{title:'Save',description:'Save your choices'}]}},
}}}
export const configuration={title:'Catalog form',fallback:'Edit a note or view records',format:'json-render',document,
  actions:[{name:'save',tool:"machine.state.write",uses:8,limits:{calls:1,steps:4,concurrency:1,timeout:30000}}]}

export async function uiCatalogFixture(store=new MemoryStore(),renderers:readonly UIRenderer[]=[htmlRenderer,jsonRenderer]){
  const clock=new SystemClock();let ui!:UIHost
  const publisher:Binding={id:'publisher',version:'1',definition:{name:'publisher',description:'Publish using existing machine capabilities',input:{},output:{}},
    port:{input:false,output:true,limits:{messages:8,bytes:65536,pending:1}},step:({input,state,results})=>{
      if(state===null)return{state:1,calls:[{target:"machine.ui.publish",args:input!,output:true}],consume:[]}
      const result=results[0]!
      if(result.outcome.status!=='completed')return{state,calls:[],consume:[result.id],result:result.outcome}
      return{state,calls:[],consume:[result.id],result:{status:'completed',content:result.outcome.content}}
    }}
  const machine=await compose(store,m=>{ui=new UIHost(m,clock,renderers);return[publisher,{...publisher,id:'second',definition:{...publisher.definition,name:'second'}},...ui.bindings,...instanceTools(m,ui.instanceScope),...stateTools(m.state!,'user')]},2)
  const entry={target:'publisher',permissions:["machine.ui.publish","machine.state.write"],conversation:true as const}
  const publish=async(config:Json=configuration,target='publisher')=>{
    const executionId=await machine.start(target,config,entry.permissions,{calls:8,steps:24,concurrency:1,deadline:clock.now()+30000})
    const outcome=await machine.run(executionId)
    return{executionId,outcome,source:outcome.content as SurfaceReference}
  }
  let closed=false
  return{machine,ui,clock,entry,store,publish,close:async()=>{if(closed)return;closed=true;await ui.close();await machine.close()}}
}
