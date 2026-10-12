import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {instanceTools} from '../../composition/instance.ts'
import {compose} from '../../composition/compose.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {a2uiRenderer,htmlRenderer} from '../../composition/ui-renderers.ts'
import {models} from '../../composition/models.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {compositionLoader} from '../../composition/native.ts'
import {buildComposition} from '../../native/build.ts'
import {stateTools} from '../../machine/state.ts'
import {packageBundle} from '../../machine/package.ts'
import {Agents} from '../../machine/agents.ts'
import {modelCalls} from './model-calls.ts'
import type {CodeRuntime} from '../../machine/code.ts'

// Real native model routine -> code child -> publication/presentation Tools.
// Only the provider is controlled. The already built conversation publishes UI
// data directly; actions call existing machine Tools without compiling handlers.
export async function inlineUIFixture(code: CodeRuntime & {close(): Promise<void>} = new JavaScript()) {
  const clock=new SystemClock()
  let requests=0
  const catalog=models([new OpenRouterComponent(), new AnthropicComponent()],{openrouter:'controlled'},async(_url,init)=>{
    requests++
    const request=JSON.parse(String(init!.body)), interpreted=modelCalls(request.messages)
    const last=interpreted.messages.filter((m:any)=>!(m.role==='user' && String(m.content).startsWith('Execution budget'))).at(-1)
    let message
    if(interpreted.pending.size) message={role:'assistant',content:'Preparing your form.'}
    else if(last.role==='tool') message={role:'assistant',content:'The form is ready here. Your notes are stored in the machine.'}
    else message={role:'assistant',content:'Here is an interactive note form.',tool_calls:[{id:'make-form',type:'function',function:{name:'form',arguments:'{"input":"{}"}'}}]}
    return Response.json({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:30,completion_tokens:15}})
  },['openrouter-haiku'])
  const grants=['openrouter-haiku',"machine.ui.publish","machine.state.read","machine.state.write"]
  let ui!:UIHost
  const machine=await compose(new MemoryStore(),machine=>{
    ui=new UIHost(machine,clock,[htmlRenderer,a2uiRenderer])
    return [...catalog.bindings,...ui.bindings,...instanceTools(machine,ui.instanceScope),...stateTools(machine.state!,'user')]
  },2,{load:compositionLoader(catalog,grants,code)})
  const document=`<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;padding:20px;font:16px system-ui;color:#1e293b;background:#f8fafc}label{display:block}input,button{font:inherit;padding:10px;margin:8px 0;border-radius:8px}button{background:#185677;color:white;border:0;display:block}output{display:block;margin-top:12px}
  </style></head><body><h2>Conversation form</h2><label>Note <input id="note"></label><button id="save">Save note</button><output id="status"></output>
  <script src="api/client.js"></script><script>
  async function invoke(action,input){
    const id=crypto.randomUUID();await berryUI.submit(action,input,id);
    for(;;){const value=await berryUI.inspect(id);if(value.refused)throw Error(value.refused);
      if(value.outcome){await berryUI.acknowledge(id);if(value.outcome.status!=='completed')throw Error(JSON.stringify(value.outcome));return value.outcome.content;}
      await new Promise(done=>setTimeout(done,30));}
  }
  document.querySelector('#save').onclick=async()=>{
    const button=document.querySelector('#save');button.disabled=true;
    try{const previous=await invoke('load',{key:'inline-notes'});const value=[...(previous.value||[]),document.querySelector('#note').value];
      await invoke('save',{key:'inline-notes',version:previous.version,value});document.querySelector('#status').textContent='Saved: '+value.join(', ');
    }catch(error){document.querySelector('#status').textContent=error.message}finally{button.disabled=false;}
  };
  </script></body></html>`
  const publication={title:'Conversation form',fallback:'Add a note and save it in the machine.',format:'html',document,
    actions:[{name:'load',tool:"machine.state.read",uses:8,limits:{calls:1,steps:3,concurrency:1,timeout:30000}},
      {name:'save',tool:"machine.state.write",uses:8,limits:{calls:1,steps:3,concurrency:1,timeout:30000}}]}
  const sources=[{path:'main.md',content:`---
name: inline
description: Inline form conversation.
conversation: true
model: {select: {operation: generation}}
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}}
tools: [form: {output: true}]
---
Create a form for the user using form; describe its successful publication.`},
    {path:'form.md',content:`---
name: form
description: Publish an interactive conversation component.
language: javascript
input: {type: object}
output: {type: object}
tools: [machine.ui.publish: {output: true}, machine.state.read, machine.state.write]
port: {input: false, output: true, limits: {messages: 8, bytes: 65536, pending: 1}}
---
export default async (_, tools) => {
  return tools["machine.ui.publish"](${JSON.stringify(publication)});
}`}]
  const chatRoot=await machine.prepare(packageBundle(buildComposition(sources,'inline',[],["machine.ui.publish","machine.state.read","machine.state.write"]), {name:'test/inline',version:'1'}, {inline:{title:'Inline form',description:'Conversation with an interactive form',entry:'inline'}}),grants)
  const entry=machine.installations.find(item=>item.root===chatRoot)!.installation.exports[0]!
  await machine.selectInstallation('inline',0,chatRoot)
  const limits={calls:40,steps:128,concurrency:2,timeout:180000}
  const agents=new Agents(machine,{entry,limits},clock)
  const executionId=await agents.open(agents.entry!)
  return {machine,ui,clock,entry,limits,executionId,get requests(){return requests},
    close:async()=>{await ui.close();await machine.close();await code.close()}}
}
