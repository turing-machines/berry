import {presentationFixture} from './presentation.ts'
import {a2uiRenderer,htmlRenderer} from '../../composition/ui-renderers.ts'
import {catalogId} from '../../adapters/a2ui/catalog.ts'
import {buildComposition} from '../../native/build.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {SurfaceReference} from '../../machine/ui/content.ts'

export const hostileText='</script><script>globalThis.injected=true</script>'
export const messages:Json[]=[
  {version:'v0.9.1',createSurface:{surfaceId:'notes',catalogId,sendDataModel:true}},
  {version:'v0.9.1',updateComponents:{surfaceId:'notes',components:[
    {id:'root',component:'Card',child:'form'},
    {id:'form',component:'Column',children:['title','note','confirm','save','hostile']},
    {id:'title',component:'Text',text:'Declarative notes',variant:'h1'},
    {id:'note',component:'TextField',label:'Note',value:{path:'/note'}},
    {id:'confirm',component:'CheckBox',label:'Confirmed',value:{path:'/confirmed'}},
    {id:'save',component:'Button',child:'save-label',variant:'primary',action:{event:{name:'save',context:{note:{path:'/note'},confirmed:{path:'/confirmed'}}}}},
    {id:'save-label',component:'Text',text:'Save note'},
    {id:'hostile',component:'Text',text:hostileText},
  ]}},
  {version:'v0.9.1',updateDataModel:{surfaceId:'notes',path:'/',value:{note:'',confirmed:false}}},
]
export const documentBytes=(items:readonly Json[]=messages)=>Buffer.from(items.map(item=>JSON.stringify(item)).join('\n'))

export async function a2uiFixture(items: readonly Json[]=messages){
  const f=await presentationFixture(undefined,[htmlRenderer,a2uiRenderer])
  const sources=f.sources.map(source=>({...source,content:source.content.replace('input: {type: string}','input: {type: object}')}))
  const resources=[{uri:'file:///form.jsonl',mimeType:'application/jsonl',blob:documentBytes(items).toString('base64')}]
  const configuration={...f.configuration,title:'Declarative notes',format:'a2ui',document:[...items],actions:[f.configuration.actions[0]!]}
  const root=await f.machine.prepare(buildComposition(sources,'save',['read_notes'],["machine.state.read","machine.state.write"],[],resources,
    [{name:'notes',title:configuration.title,fallback:configuration.fallback,format:'a2ui',index:'file:///form.jsonl',entry:'save',actions:configuration.actions.map(({root,...action})=>action)}]),["machine.state.read","machine.state.write"])
  configuration.actions=configuration.actions.map(action=>({...action,root}))
  const publish=async()=>{
    const executionId=await f.machine.start('publisher',[{target:"machine.ui.publish",args:configuration}],f.entry.permissions,
      {calls:16,steps:48,concurrency:1,deadline:f.clock.now()+30000})
    const result=await f.machine.run(executionId)
    if(result.status!=='completed')throw Error(JSON.stringify(result))
    const source=(result.content as readonly SurfaceReference[])[0]!
    await f.ui.surfaces.resolve(source)
    return {executionId,source}
  }
  return {...f,root,configuration,publish}
}
