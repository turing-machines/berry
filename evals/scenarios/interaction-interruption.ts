import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {models} from '../../composition/models.ts'
import {contextTool} from '../../composition/context.ts'
import {Communication} from '../../composition/communication.ts'
import {Host} from '../../composition/host.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents} from '../../machine/agents.ts'
import {Usage} from '../../machine/usage.ts'
import {packageBundle} from '../../machine/package.ts'
import {buildComposition} from '../../native/build.ts'
import type {CompositionLoader} from '../../machine/installations.ts'
import type {Binding} from '../../machine/control/step.ts'

// The conversation and worker use real inference. The long resource operation
// and foreground status read are controlled barriers, so Stop has an exact
// reproducible boundary without inventing a provider cancellation outcome.
export default scenario({id:'interaction-interruption',version:'1',boundary:'api',modelMode:'live',
  timeoutMs:600000,evidenceBytes:134217728,
  description:'Real model conversation delegates once, is interrupted during a foreground read, accepts an edited message and receives the original worker completion. Controlled IO; no claim of shipped Builder workflow acceptance.',
  async run(context){
    assert.ok(process.env.OPENROUTER_API_KEY)
    const budget=String(context.input.budgetUSD)
    assert.ok(Number(budget)>0&&Number(budget)<=1)
    const clock=new SystemClock(),code=new JavaScript(),work=Promise.withResolvers<void>(),status=Promise.withResolvers<void>()
    const connections=[modelDefaults.generation.stream,modelDefaults.generation.request]
    const grants=[...connections,'render_clip','inspect_progress',"machine.context.read"]
    let native!:CompositionLoader,usage!:Usage,communication!:Communication,rendering=false,reading=false,dispatches=0,count=0
    const requests:{model:string;status:number}[]=[]
    const load:CompositionLoader=(...args)=>native(...args)
    load.describe=(...args)=>native.describe?.(...args)??{}
    const machine=await compose(join(context.directory,'machine.sqlite'),machine=>{
      usage=new Usage(machine.state!,machine.revision,budget, context.log)
      const catalog=models([new OpenRouterComponent()],{openrouter:process.env.OPENROUTER_API_KEY!},async(url,init)=>{
        assert.ok(++count<=20,'Finite live request allowance')
        const response=await fetch(url,init)
        requests.push({model:JSON.parse(String(init?.body)).model,status:response.status})
        return response
      },connections,usage,connections)
      native=compositionLoader(catalog,grants,code)
      communication=new Communication(machine,clock,grants)
      const bindings:Binding[]=[...catalog.bindings,
        contextTool({atCall:machine.queries.atCall.bind(machine.queries),value:machine.value.bind(machine),describeState:machine.describeState.bind(machine)}),
        {id:'render_clip',version:'controlled',tool:{definition:{name:'render_clip',description:'Render the requested clip once. Completion is delivered when the original operation finishes.',input:{type:'object',properties:{subject:{type:'string'}},required:['subject'],additionalProperties:false}},
          async execute(args,call){dispatches++;rendering=true;await work.promise;call.signal.throwIfAborted();return{isError:false,content:{subject:(args as any).subject,file:'skyline.webm',status:'completed'}}}}},
        {id:'inspect_progress',version:'controlled',tool:{definition:{name:'inspect_progress',description:'Read current progress of the already admitted worker. Never starts work.',input:{type:'object',properties:{},additionalProperties:false}},
          async execute(_args,call){reading=true;await status.promise;call.signal.throwIfAborted();return{isError:false,content:{status:'running'}}}}}]
      return bindings
    },4,{log: context.log, clock,load})
    const limits={calls:80,steps:240,concurrency:4,timeout:600000}
    const host=new Host(machine,{token:randomBytes(32).toString('hex'),limits},clock, undefined, undefined, undefined, context.log)
    context.defer('owners',async()=>{work.resolve();status.resolve();await host.close();await communication.observations.close();await machine.close();await code.close()})
    context.collect('evidence',async()=>{
      await context.evidence.json('requests',requests)
      await context.evidence.json('usage',await usage.read())
      await context.evidence.save('history.bundle',await machine.export(),'application/json')
    })
    const bundle=packageBundle(buildComposition([{path:'conversation.md',content:`---
name: conversation
description: Discuss an ongoing media task
conversation: true
model: {select: {operation: generation, interaction: stream}, max_output_tokens: 2048}
tools:
  - worker: {async: true, output: true}
  - inspect_progress
port: {input: true, output: true, limits: {messages: 512, bytes: 1048576, pending: 16}}
---
Answer in the user's language. Delegate a requested clip to worker once. An
accepted receipt means work is still running. Do not repeat an accepted call.
For a progress question use inspect_progress. Answer other discussion directly.
If the user stops your response, the existing worker may still be running:
match its original receipt before acting. Report its eventual completion once.
`},{path:'worker.md',content:`---
name: worker
description: Render the requested scene and return its actual result
model: {select: {operation: generation, interaction: stream}, max_output_tokens: 2048}
input: {type: object, properties: {subject: {type: string}}, required: [subject], additionalProperties: false}
tools: [render_clip]
port: {input: false, output: true, limits: {messages: 128, bytes: 262144, pending: 16}}
---
Call render_clip once with the requested subject. Its result is authoritative.
Return a short factual report containing the returned filename. Do not invent
completion before the tool returns and do not render the same request again.
`}],'conversation',[],grants),{name:'evaluation/response',version:'1'},
      {conversation:{entry:'conversation',title:'Response interruption',description:'Live model lifecycle witness'}})
    const root=await machine.prepare(bundle,grants)
    await machine.selectInstallation('response',0,root)
    const agents=new Agents(machine,{limits},clock),id=await agents.open(agents.list()[0]!.id)
    await host.listen()
    const wait=async(ready:()=>boolean,message:string)=>{
      const end=Math.min(context.deadline,Date.now()+120000)
      while(!ready()){context.signal.throwIfAborted();assert.ok(Date.now()<end,message);assert.equal(machine.inspect(id).outcome,null);await delay(25,undefined,{signal:context.signal})}
    }
    await machine.send(id,{id:'original',content:'Сделай видео с ночным городом. Запусти один раз и сообщи, когда оно будет готово.'})
    await wait(()=>rendering&&machine.inspect(id).waitingInput,'The real models must delegate and begin the original resource operation')
    const original=machine.inspect(id).calls.find(call=>call.async)!
    assert.ok(original?.childId)
    await machine.send(id,{id:'progress',content:'Проверь, как идёт работа.'})
    await wait(()=>reading,'The real conversation must invoke the foreground status read')
    await context.evidence.json('before-stop',{root:machine.inspect(id),worker:machine.inspect(original.childId)})
    await machine.interrupt(id)
    const stopped=machine.inspect(id)
    assert.equal(stopped.waitingInput,true);assert.equal(stopped.outcome,null)
    assert.equal(stopped.calls.find(call=>call.id===original.id)!.outcome,null)
    assert.equal(machine.inspect(original.childId).outcome,null)
    assert.equal(stopped.calls.find(call=>call.target?.definition.name==='inspect_progress')!.outcome?.status,'cancelled')
    status.resolve()
    await machine.send(id,{id:'edited',content:'Не запускай заново. Просто подтверди, что исходная фоновая работа продолжается, и дождись её результата.'})
    await wait(()=>machine.inspect(id).waitingInput&&!machine.inspect(id).ports[id]!.pending.length,'The edited message must be answered')
    assert.equal(machine.inspect(id).calls.filter(call=>call.async).length,1)
    assert.equal(dispatches,1)
    work.resolve()
    await wait(()=>!!machine.inspect(id).calls.find(call=>call.id===original.id)!.outcome&&machine.inspect(id).status==='idle','The original worker must complete and the parent must settle')
    const page=await machine.read(id,0,128)
    const answers=page.records.filter(record=>record.direction==='output'&&(record.content as any)?.type==='response.completed')
      .map(record=>(record.content as any).response.content)
    assert.ok(answers.at(-1)?.includes('skyline.webm'),JSON.stringify(answers))
    assert.equal(machine.inspect(id).calls.filter(call=>call.async).length,1);assert.equal(dispatches,1)
    assert.equal(machine.executions.length,2)
    const accounting=await usage.read() as any
    assert.equal(accounting.pending,0);assert.equal(accounting.unknown,0)
    await context.evidence.json('acceptance',{passed:true,id,call:original.id,child:original.childId,dispatches,answers,
      interruptedRead:stopped.calls.find(call=>call.target?.definition.name==='inspect_progress')!.id,
      final:machine.inspect(id),worker:machine.inspect(original.childId)})
  },
  graders:[{id:'original-work-survives',version:'1',required:true,async assess(evidence){
    const result=await evidence.json<any>('acceptance'),requests=await evidence.json<any[]>('requests'),usage=await evidence.json<any>('usage')
    return{status:result.passed&&result.dispatches===1&&requests.length>0&&requests.every(item=>item.status===200)&&usage.pending===0&&usage.unknown===0?'pass':'fail',
      explanation:'Real model parent and worker preserve one task through foreground Stop and edited input, then deliver its real recorded completion. IO barriers are controlled; this is not shipped Builder acceptance.',
      evidence:['acceptance','before-stop','requests','usage','history.bundle']}
  }}],
})
