import {ControlledGeneration} from './model-resource.ts'
import {instanceTools} from '../../composition/instance.ts'
import {compose} from '../../composition/compose.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {jsonRenderer} from '../../composition/ui-renderers.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {Generation,GenerationResult} from '../../machine/models/generation.ts'
import {compositionLoader} from '../../composition/native.ts'
import {buildComposition} from '../../native/build.ts'
import {stateTools} from '../../machine/state.ts'
import type {Json} from '../../machine/memory/value.ts'

export const spec={root:'root',state:{form:{key:'inline-record',version:0,value:{note:''}}},elements:{
  root:{type:'Card',props:{title:'Inline note'},children:['note','save']},
  note:{type:'Input',props:{label:'Note',name:'note',value:{$bindState:'/form/value/note'}}},
  save:{type:'Button',props:{label:'Save note'},on:{press:{action:'submit',params:{action:"machine.state.write",input:{$state:'/form'}}}}},
}}
export const inlineText='Here is your note.\n```spec\n'+Object.entries(spec).map(([key,value])=>JSON.stringify({op:'add',path:'/'+key,value})).join('\n')+'\n```\nSaved in the machine when you submit.'
const port={input:false,output:true,limits:{messages:128,bytes:1048576,pending:1}}
const descriptor:GenerationDescriptor={connection:'model',version:'1',provider:'controlled',id:'inline',operation:'generation',
  input_modalities:['text'],output_modalities:['text'],interaction:'stream',tools:true,tool_choice:['auto','none','allowed_tools'],structured_output:true,port,
  context_length:100000,max_output_tokens:10000,settings:{type:'object',properties:{max_output_tokens:{type:'integer'}},additionalProperties:false},
  defaults:{max_output_tokens:5000},pricing:null,source:'Controlled UI response witness',observed_at:'2026-09-30'}

export async function uiResponseFixture(options:{text?:string;chunks?:readonly string[];paused?:boolean;answerOnly?:boolean;timeoutMs?:number;conversation?:boolean;status?:GenerationResult['status'];granted?:boolean;fragmentId?:string}={}){
  const clock=new SystemClock(),chunks=options.chunks??[options.text??inlineText],text=chunks.join('')
  const gates=chunks.slice(1).map(()=>Promise.withResolvers<void>())
  let next=0
  const ready=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>()
  if(!options.paused)resume.resolve()
  const generation:Generation={definition:{name:'generate',description:'UI output witness',input:{},output:{}},prepare:input=>input as Json,
    async execute(_input,call){
      for(const [index,chunk] of chunks.entries()){
        await call.port!.emit({id:options.fragmentId??`fragment-${index}`,kind:'message',content:chunk})
        if(index===0)ready.resolve()
        if(gates[index])await Promise.race([gates[index]!.promise,new Promise<void>((_,reject)=>call.signal.addEventListener('abort',()=>reject(call.signal.reason),{once:true}))])
      }
      await Promise.race([resume.promise,new Promise<void>((_,reject)=>call.signal.addEventListener('abort',()=>reject(call.signal.reason),{once:true}))])
      return {isError:false,content:{status:options.status??'completed',text,calls:[],continuation:null,usage:null,metadata:null}}
    }}
  const catalog=new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'controlled-model'})]),grants=options.granted===false?['model','machine.state.write']:['model','machine.ui.publish','machine.state.write']
  let ui!:UIHost
  const code=options.answerOnly?new JavaScript():undefined
  const machine=await compose(new MemoryStore(),machine=>{ui=new UIHost(machine,clock,[jsonRenderer]);return [...catalog.bindings,...ui.bindings,...instanceTools(machine,ui.instanceScope),...stateTools(machine.state!,'user')]},2,
    {load:compositionLoader(catalog,grants,code)})
  const source=(name:string)=>({path:name+'.md',content:`---
name: ${name}
description: Compose a form as ordinary model output.
model: {select: {operation: generation, interaction: stream}}
${options.answerOnly?'configure: {routine: answer_only, fields: [tools]}':''}
${options.conversation?'conversation: true':''}
tools: ${options.granted===false?'[machine.state.write]':'[machine.ui.publish, machine.state.write]'}
port: ${JSON.stringify(options.conversation?{...port,input:true}:port)}
---
Return the requested inline spec under the installed UI contract.`})
  const permissions=options.granted===false?grants.filter(id=>id!=='machine.ui.publish'):grants
  const sources=[source('first'),source('second')]
  if(options.answerOnly)sources.push({path:'answer_only.md',content:'---\nname: answer_only\ndescription: Render an answer without deciding any Tool call.\nlanguage: javascript\n---\nexport default () => ({tools: []})'})
  const root=await machine.prepare(buildComposition(sources,'first',['second'],options.granted===false?["machine.state.write"]:["machine.ui.publish","machine.state.write"]),permissions)
  const entry=machine.installations.find(item=>item.root===root)!.installation.exports[0]!
  const limits={calls:8,steps:24,concurrency:1,timeout:options.timeoutMs??30000}
  const start=(name='first')=>machine.invoke(root,name,'Create a note',{...limits,deadline:clock.now()+limits.timeout})
  return {machine,ui,clock,entry,limits,start,ready:ready.promise,advance:()=>gates[next++]?.resolve(),resume:()=>resume.resolve(),
    close:async()=>{gates.forEach(gate=>gate.resolve());resume.resolve();await ui.close();await machine.close();await code?.close()}}
}

export const inlineChunks=[
  'Here is your note.\n```spec\n'+[
    {op:'add',path:'/root',value:spec.root},{op:'add',path:'/state',value:spec.state},
    {op:'add',path:'/elements/root',value:{...spec.elements.root,children:[]}},
  ].map(value=>JSON.stringify(value)).join('\n')+'\n',
  [{op:'add',path:'/elements/note',value:spec.elements.note},{op:'add',path:'/elements/save',value:spec.elements.save},
    {op:'replace',path:'/elements/root/children',value:spec.elements.root.children},
  ].map(value=>JSON.stringify(value)).join('\n')+'\n```\nSaved in the machine when you submit.',
]
