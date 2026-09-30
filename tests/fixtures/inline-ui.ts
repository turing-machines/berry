import {readFileSync} from 'node:fs'
import {compose} from '../../composition/compose.ts'
import {Presentation} from '../../composition/presentation.ts'
import {a2uiRenderer,htmlRenderer} from '../../composition/ui-renderers.ts'
import {models} from '../../composition/models.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {compositionLoader} from '../../routines/load.ts'
import {buildComposition} from '../../routines/build.ts'
import {stateTools} from '../../machine/state.ts'
import {Agents} from '../../machine/agents.ts'
import {modelCalls} from './model-calls.ts'

// Real native model routine -> code child -> publication/presentation Tools.
// Only the provider is controlled; actions use actual immutable native handlers.
export async function inlineUIFixture() {
  const clock=new SystemClock(),code=new JavaScript()
  let requests=0
  const catalog=models(readFileSync('assemblies/models.yaml','utf8'),{openrouter:'controlled'},async(_url,init)=>{
    requests++
    const request=JSON.parse(String(init!.body)), interpreted=modelCalls(request.messages)
    const last=interpreted.messages.filter((m:any)=>!(m.role==='user' && String(m.content).startsWith('Execution budget remaining'))).at(-1)
    let message
    if(interpreted.pending.size) message={role:'assistant',content:'Preparing your form.'}
    else if(last.role==='tool') message={role:'assistant',content:'The form is ready here. Your notes are stored in the machine.'}
    else message={role:'assistant',content:'Here is an interactive note form.',tool_calls:[{id:'make-form',type:'function',function:{name:'form',arguments:'{}'}}]}
    return Response.json({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:30,completion_tokens:15}})
  },['openrouter-haiku'])
  const grants=['openrouter-haiku','publish_ui','present_ui','get_state','set_state']
  let ui!:Presentation
  const machine=await compose(new MemoryStore(),machine=>{
    ui=new Presentation(machine,clock,[htmlRenderer,a2uiRenderer])
    return [...catalog.bindings,...ui.bindings,...stateTools(machine.state!,'user')]
  },2,{load:compositionLoader(catalog,grants,code)})
  const components=[{id:'root',component:'Column',children:['title','note','save']},
    {id:'title',component:'Text',text:'Conversation form',variant:'h3'},
    {id:'note',component:'TextField',label:'Note',value:{path:'/note'}},
    {id:'save',component:'Button',child:'label',variant:'primary',action:{event:{name:'save',context:{note:{path:'/note'}}}}},
    {id:'label',component:'Text',text:'Save note'}]
  const document=[{version:'v0.9.1',createSurface:{surfaceId:'notes',catalogId:'urn:berry:a2ui:forms:1'}},
    {version:'v0.9.1',updateComponents:{surfaceId:'notes',components}},
    {version:'v0.9.1',updateDataModel:{surfaceId:'notes',path:'/',value:{note:''}}}].map(x=>JSON.stringify(x)).join('\n')
  const handler={path:'save.md',content:`---
name: save
description: Append a note durably.
language: javascript
input: {type: object}
output: {type: object}
tools: [get_state, set_state]
---
export default async (input, tools) => {
  const previous = await tools.get_state({key:'inline-notes'});
  return tools.set_state({key:'inline-notes',version:previous.version,value:[...(previous.value ?? []),input.message.action.context.note]});
}`}
  const root=await machine.install(buildComposition([handler],'save',[],['get_state','set_state'],[],
    [{uri:'file:///form.jsonl',mimeType:'application/jsonl',blob:Buffer.from(document).toString('base64')}]),['get_state','set_state'])
  const publication={title:'Conversation form',fallback:'Add a note and save it in the machine.',root,index:'file:///form.jsonl',format:'a2ui',
    actions:[{name:'save',entry:'save',uses:8,limits:{calls:8,steps:24,concurrency:1,timeout:30000}}]}
  const sources=[{path:'main.md',content:`---
name: inline
description: Inline form conversation.
conversation: true
model: {select: {operation: generation}}
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}}
tools: [form]
forward: [form]
---
Create a form for the user using form; describe its successful publication.`},
    {path:'form.md',content:`---
name: form
description: Publish an interactive conversation component.
language: javascript
input: {type: object}
output: {type: object}
tools: [publish_ui, present_ui, get_state, set_state]
forward: [present_ui]
port: {input: false, output: true, limits: {messages: 8, bytes: 65536, pending: 1}}
---
export default async (_, tools) => {
  const source=await tools.publish_ui(${JSON.stringify(publication)});
  await tools.present_ui({presentation:[{text:'Before the inline form'},source,{text:'After the inline form'}]});
  return source;
}`}]
  const chatRoot=await machine.install(buildComposition(sources,'inline',[],['publish_ui','present_ui','get_state','set_state']),grants)
  const entry=machine.installations.find(item=>item.root===chatRoot)!.installation.exports[0]!
  const limits={calls:40,steps:128,concurrency:2,timeout:180000}
  const agents=new Agents(machine,{entry,limits},clock)
  const executionId=await agents.open(entry.target)
  return {machine,ui,clock,entry,limits,executionId,get requests(){return requests},
    close:async()=>{await ui.close();await machine.close();await code.close()}}
}
