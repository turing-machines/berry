import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {htmlRenderer,jsonRenderer,a2uiRenderer,mcpAppRenderer} from '../../composition/ui-renderers.ts'
import {offeredTools} from './model-calls.ts'
import {ControlledGeneration} from './model-resource.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {GenerationInput,GenerationResult} from '../../machine/models/generation.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {Agents} from '../../machine/agents.ts'
import type {Json} from '../../machine/memory/value.ts'

export const tracedQuestion={question:'Как показать видео? Если хотите, допишите в ответе, публиковать ли готовый сайт в ленте сообщества.',options:[
  {id:'background-video',label:'Видео на фоне (рекомендую под ваш запрос): реалистичный фон и кадры на странице, без кино-прокрутки'},
  {id:'animated',label:'Анимация прокруткой: скролл сам проигрывает реалистичный фильм в стиле 2049'}],multiple:false,allowText:true}
export const tracedAnswer={status:'answered',selected:['background-video'],text:'10 секунд какого то нуарного лендскейпа в стиле киберпанка\n'}
const descriptor:GenerationDescriptor={connection:'model',version:'1',provider:'controlled',id:'ui-continuation',operation:'generation',interaction:'request',
  input_modalities:['text'],output_modalities:['text'],tools:true,structured_output:true,context_length:100000,max_output_tokens:2048,
  settings:{type:'object',properties:{max_output_tokens:{type:'integer'}},additionalProperties:false},defaults:{max_output_tokens:2048},
  pricing:null,source:'Original UI answer continuation regression',observed_at:'2026-10-13'}
export const uiContinuationLimits={calls:64,steps:192,concurrency:2,timeout:240000}
export const uiContinuationGrants=['model','machine.user.request','machine.ui.publish','machine.instance.send','continue_work']
const response=(text:string):GenerationResult=>({status:'completed',text,calls:[],continuation:null,usage:null,metadata:null})
const source=(version:number)=>packageBundle(buildComposition([{path:'main.md',content:`---
name: main
description: Continue the same task after a user action.
conversation: true
model: {select: {operation: generation}}
tools: [{machine.user.request: {output: true}}, {machine.ui.publish: {output: true}}, continue_work, worker]
port: {input: true, output: true, limits: {messages: 128, bytes: 262144, pending: 16}}
---
Retain the user task, ask for input and continue the work. Source ${version}.
`},{path:'worker.md',content:`---
name: worker
description: Internal routine whose identity changes in an approved source update.
language: javascript
---
export default () => ${version}
`},{path:'deliver.md',content:`---
name: deliver
description: Send the admitted action to its attached instance.
language: javascript
tools: [machine.instance.send]
---
export default (input, tools) => tools['machine.instance.send'](input)
`}],'main',['deliver'],uiContinuationGrants,[],[{uri:'ui://form/index.html',mimeType:'text/html;profile=mcp-app',blob:Buffer.from('<!doctype html><title>Attached form</title>').toString('base64')}],
[{name:'control',entry:'main',scope:'instance',events:'ag-ui',title:'Attached form',fallback:'Input through the same owner',format:'mcp-app',index:'ui://form/index.html',
  actions:[{name:'answer',entry:'deliver',access:{input:'instance'},uses:1,limits:{calls:4,steps:16,concurrency:1,timeout:60000}}]}]),{name:'test/ui-continuation',version:'1'},
 {assistant:{entry:'main',title:'UI continuation',description:'Updated-source UI answer witness'}})

export async function genUIContinuationFixture(store:string|MemoryStore=new MemoryStore()) {
  const clock=new SystemClock(),code=new JavaScript(),queue:GenerationResult[]=[],requests:GenerationInput[]=[],effects:Json[]=[]
  const catalog=new ModelCatalog([new ControlledGeneration(descriptor,{definition:{name:'generate',description:'Controlled continuation'},prepare:input=>input,
    execute:async input=>{requests.push(input as GenerationInput);const result=queue.shift();assert.ok(result,'No unexpected inference');const offered=offeredTools((input as GenerationInput).tools.map(tool=>tool.name));return{isError:false,content:{...result,calls:result.calls.map(call=>({...call,name:offered.name(offered.has(call.name)?call.name:call.name+'_output')}))}}}})])
  let ui!:UIHost
  const machine=await compose(store,m=>{
    ui=new UIHost(m,clock,[htmlRenderer,jsonRenderer,a2uiRenderer,mcpAppRenderer])
    return [...catalog.bindings,...ui.bindings,{id:'continue_work',version:'1',tool:{definition:{name:'continue_work',description:'Perform the next controlled work step.',input:{},output:{}},
      execute:async(input:Json)=>{effects.push(input);return{isError:false,content:{continued:true}}}}}]
  },2,{clock,load:compositionLoader(catalog,uiContinuationGrants,code)})
  const agents=new Agents(machine,{limits:uiContinuationLimits},clock)
  let id='',version=1
  const idle=async(count:number)=>{
    for(let i=0;i<1000;i++) {
      if(requests.length>=count && machine.inspect(machine.queries.latest(id)).status==='idle')return
      await delay(5)
    }
    assert.fail('Conversation did not settle: '+JSON.stringify({count,requests:requests.length,offered:requests.at(-1)?.tools.map(t=>t.name),executions:machine.executions.map(e=>({id:e.id,outcome:e.outcome,calls:e.calls.map(c=>({target:c.target?.id,outcome:c.outcome}))}))}))
  }
  const invoke=(name:string,args:Json)=>({...response(''),status:'tool_calls' as const,calls:[{id:'call-'+requests.length,name,args}]})
  const warm=async()=>{
    queue.push(response('Original task retained'))
    await agents.sendInput(id,{id:'initial',content:'Make the requested site'},{...uiContinuationLimits,deadline:clock.now()+uiContinuationLimits.timeout})
    await idle(1)
  }
  return {machine,ui,agents,clock,requests,effects,limits:uiContinuationLimits,get id(){return id},idle,warm,
    start:async(run=true)=>{
      const root=await machine.prepare(source(version),uiContinuationGrants)
      await machine.selectInstallation('assistant',0,root)
      id=await agents.start(agents.list()[0]!.id,undefined,'original')
      if(run)await warm()
      return id
    },
    update:async()=>{
      const root=await machine.prepare(source(++version),uiContinuationGrants)
      await machine.selectInstallation('assistant',machine.selections.find(s=>s.id==='assistant')!.version,root)
      const before=machine.queries.latest(id),review=agents.reviewContinuation(id,before,root)
      return agents.updateContinuation(id,before,root,review.review)
    },
    ask:async(args:Json=tracedQuestion,tool='machine.user.request')=>{
      const count=requests.length;queue.push(invoke(tool,args),response('Choose an option in the form'))
      await agents.sendInput(id,{id:'ask-'+count,content:'Ask the user now'},{...uiContinuationLimits,deadline:clock.now()+uiContinuationLimits.timeout})
      await idle(count+2)
      const publication=(await ui.surfaces.list()).filter(p=>p.owner===id).sort((a,b)=>a.request.localeCompare(b.request)).at(-1)!
      assert.ok(publication,JSON.stringify(machine.inspect(machine.queries.latest(id)).calls.filter(c=>c.target?.id===tool).map(c=>c.outcome)));return{surface:publication.surface,revision:publication.revision}
    },
    expectContinuation:()=>{queue.push(invoke('continue_work',{selected:tracedAnswer.selected,text:tracedAnswer.text}),response('Work continued after your answer'))},
    close:async()=>{await ui.close();await machine.close();await code.close()},
  }
}
