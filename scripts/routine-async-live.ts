import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {writeFileSync, mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {models} from '../composition/models.ts'
import {composeRoutines} from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Control} from '../machine/control/control.ts'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Bindings} from '../machine/control/bindings.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

// Real model decisions over the ordinary receipt/completion contract. The leaf
// waits on an input port so elapsed provider latency cannot fake concurrency.
if(!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory=mkdtempSync(join(tmpdir(),'berry-async-live-'))
console.log(directory)
const selection=[modelDefaults.generation.request]
let requests=0
const catalog=models([new OpenRouterComponent(), new AnthropicComponent()],{openrouter:process.env.OPENROUTER_API_KEY},(url,init)=>{
  assert.equal(JSON.parse(String(init?.body)).model,generationModel)
  assert.ok(++requests<=8,'Unexpected repeated model decisions')
  return fetch(url,init)
},selection)
const source = parseRoutine
const port='port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 16}}'
const code=new JavaScript()
const {routines}=composeRoutines([
  source(`---
name: main
description: Responsive conversation
conversation: true
model: {provider: openrouter, id: ${generationModel}, max_output_tokens: 4096}
tools: [worker: async]
${port}
---
When asked to start work, call worker exactly once with the supplied text. Report that work started after its acceptance receipt. Do not poll or duplicate the call.
Handle further user messages while it runs. When asked for PONG, reply exactly PONG.
When the accepted worker completes, reply ONLY with its returned text, without any prefix, explanation or Markdown. Do not infer completion from an acceptance receipt.`),
  source(`---
name: worker
description: Delegates work to a waiting leaf
language: javascript
tools: [leaf]
---
export default async (input,tools)=>await tools.leaf(input)`),
  source(`---
name: leaf
description: Waits for work result
language: javascript
${port}
---
export default async (_,tools,context)=>(await context.receive()).content`),
],catalog,[],[...selection,'worker','leaf'],new Map(),false,new Map(),code)
const control=await Control.open(await History.open(new FileStore(join(directory,'machine.sqlite')),()=> 'async-live'),
  new Bindings([...catalog.bindings,...routines.map(r=>r.binding)]),new SystemClock(),4)
const deadline=Date.now()+240000
try {
  const main=routines.find(r=>r.binding.id==='main')!
  const id=await control.start('main',undefined,main.permissions,{calls:24,steps:64,concurrency:4,deadline})
  const until=async(condition:()=>boolean)=>{
    while(!condition()) {
      await control.pump()
      assert.equal(control.view(id).outcome,null,JSON.stringify(control.view(id).outcome))
      assert.ok(Date.now()<deadline,'Live responsiveness deadline exceeded')
      await delay(20)
    }
  }
  const idle=()=>{const v=control.view(id);return v.waitingInput&&!v.again&&!v.inbox.length&&!v.ports[id]!.pending.length}
  await control.send(id,{id:'start',content:'Start work with the text: prepare result.'})
  await until(()=>idle()&&control.executions.some(e=>e.target.id==='leaf'&&e.waitingInput))
  const leaf=control.executions.find(e=>e.target.id==='leaf')!
  await control.send(id,{id:'ping',content:'While the worker is pending, reply exactly PONG.'})
  await until(idle)
  const responsive=await control.value(control.view(id).state!) as any
  assert.equal(responsive.context.turns.at(-1).response.text.trim(),'PONG')
  assert.equal(control.view(leaf.id).outcome,null,'PONG must precede completion')
  assert.equal(control.executions.length,3,'No duplicated descendants')
  await control.send(leaf.id,{id:'result',content:'READY'})
  await until(()=>idle()&&!!control.view(leaf.id).outcome&&control.view(id).calls.every(c=>c.outcome))
  const final=await control.value(control.view(id).state!) as any
  assert.equal(final.context.turns.at(-1).response.text.trim(),'READY')
  assert.equal(final.context.turns.flatMap((t:any)=>t.notifications??[]).length,1)
  const report={status:'passed',model:generationModel,requests,executions:3,pongBeforeCompletion:true,completion:'READY',directory}
  writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
}finally{await control.close();await code.close()}
