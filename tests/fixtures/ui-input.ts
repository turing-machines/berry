import {instanceTools} from '../../composition/instance.ts'
import {compose} from '../../composition/compose.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {SurfaceReference} from '../../machine/ui/content.ts'
import type {Json} from '../../machine/memory/value.ts'

export const question={question:'Which answer format?',options:[{id:'short',label:'Short'},{id:'detailed',label:'Detailed'}],multiple:false,allowText:true}
export const limits=()=>({calls:16,steps:48,concurrency:2,deadline:Date.now()+60000})
export async function inputFixture(store=new MemoryStore(), interaction:boolean|'terminal'=false) {
  const clock=new SystemClock();let ui!:UIHost
  const request=interaction==='terminal' ? 'request_user_terminal' : interaction ? 'request_user_interaction' : 'request_user_input'
  const agent:Binding={id:'agent',version:'input-fixture-1',definition:{name:'agent',description:'Ask and continue existing work',input:{},output:{}},
    port:{input:true,output:true,limits:{messages:32,bytes:65536,pending:8}},resume:({state})=>state,
    step:({input,state,results,messages})=>{
      if(state===null)return{state:1,consume:[],calls:[{target:request,args:input!,output:true}]}
      if(state===1){const result=results[0]!;return{state:2,consume:[result.id],calls:[],
        result:result.outcome.status==='completed'?{status:'completed',content:'Waiting for your answer'}:result.outcome}}
      if(interaction)return{state,consume:[],consumeMessages:messages.map(item=>item.id),calls:[],result:{status:'completed',content:messages[0]!.content}}
      const value=messages[0]!.content as {inputResponse:{labels:string[];text:string;status:string}}
      const text=`Continued: ${value.inputResponse.status==='declined' ? 'declined' : [...value.inputResponse.labels,value.inputResponse.text].filter(Boolean).join(' · ')}`
      return{state,consume:[],consumeMessages:messages.map(item=>item.id),calls:[],updates:[{kind:'message',content:{type:'response.completed',response:{id:messages[0]!.id,content:text}}}],result:{status:'completed',content:value as Json}}
    }}
  const machine=await compose(store,m=>{ui=new UIHost(m,clock);return[agent,...ui.bindings,...instanceTools(m,ui.instanceScope)]},2)
  const ask=async(input:Json=question)=>{
    const id=await machine.start('agent',input,[request],limits())
    const result=await machine.run(id)
    if(result.status!=='completed')throw Error(JSON.stringify(result))
    const source=machine.inspect(id).calls[0]!.outcome!.content as SurfaceReference
    return{id,source}
  }
  const act=(source:SurfaceReference,input:Json,requestId='answer')=>ui.resource.send!({operation:'act',machineId:machine.id,generation:machine.generation,source,action:'answer',input,requestId},new AbortController().signal)
  return{machine,ui,clock,store,ask,act,entry:{target:'agent',permissions:['request_user_input'],conversation:true as const},
    close:async()=>{await ui.close();await machine.close()}}
}
