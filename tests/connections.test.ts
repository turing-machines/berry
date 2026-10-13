import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {after, test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Scalar, stringify} from 'yaml'
import {JavaScript} from '../adapters/code/javascript.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor, type ClassificationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Classification, ClassificationInput} from '../machine/models/classification.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'
import {parseSource} from '../native/parse.ts'
import {SourceCapture} from '../composition/build.ts'
import {validateTools} from '../native/links.ts'
import {setup, flush, tool} from './helpers.ts'

const javascript = new JavaScript()

test('connection presentation requires distinct own fields, not a delimiter collision', () => {
  const inherited = Object.assign(Object.create({when: 'accepted', value: null}), {'value,when': true})
  assert.throws(() => validateTools([{child: {presentation: inherited}}]), /Tool connection options/)
  assert.doesNotThrow(() => validateTools([{child: {presentation: {when: 'accepted', value: null}}}]))
})
after(() => javascript.close())
const common = {version:'1', provider:'controlled', input_modalities:['text'], output_modalities:['text'],
  interaction:'request' as const, context_length:100000, settings:{type:'object' as const, additionalProperties:false}, defaults:{},
  pricing:null, source:'Connection witnesses', observed_at:'2026-09-30'}
const generator: GenerationDescriptor = {...common, connection:'generate', id:'generator', operation:'generation',
  tools:true, structured_output:true, max_output_tokens:1000,
  settings:{type:'object',properties:{max_output_tokens:{type:'integer'}},additionalProperties:false},defaults:{max_output_tokens:500}}
const classifier: ClassificationDescriptor = {...common, connection:'classify', id:'classifier', operation:'classification'}
const answer = (text:string):GenerationResult => ({status:'completed', text, calls:[], continuation:null, usage:{}, metadata:null})
const invoke = (name:string, args:Json):GenerationResult => ({...answer(''), status:'tool_calls', calls:[{id:'one',name,args}]})
const taggedRef = (name: string) => { const node = new Scalar(name); node.tag = '!ref'; return node }
const source = (name:string, body:string, fields:Record<string,unknown> = {}) => ({path:name+'.md',
  content:`---\n${stringify({name, description:name, ...fields})}---\n${body}`})
const gen = {model:{select:{operation:'generation'}}}
const output = {type:'object',properties:{route:{type:'object',properties:{choice:{type:'string',description:'Select the relevant document.',
  oneOf:[{const:'guide',description:'Relevant guidance'},{const:'other',description:'Other guidance'}]}},required:['choice'],additionalProperties:false}},required:['route'],additionalProperties:false}
const selected = {route:{choice:'guide'}}
const next = {to:'load',input:{from:{select:'$.output.route.choice',cases:{guide:taggedRef('guide'),other:taggedRef('other')}}}}
// Presentations are retained with the turn that received them; later requests carry them in that turn.
const references = (input:GenerationInput) => [...input.turns.flatMap(turn=>turn.messages??[]),...(input.messages??[])].filter(message=>message.id.startsWith('content:')).map(message => {
  const content = message.content as any
  const receipt = input.turns.flatMap(turn => turn.results).map(result => result.outcome.content as any)
    .find(result => result?.address === content.address && result.value !== undefined)
  return {...message, content: {...content, value: content.value ?? receipt?.value}}
})
const budget = () => ({calls:40,steps:100,concurrency:4,deadline:Date.now()+30000})

function fixture(respond:(input:GenerationInput)=>GenerationResult, choose: string | ((criteria: Record<string, Json>) => string) = 'guide') {
  const generations:GenerationInput[] = [], classifications:ClassificationInput[] = []
  const generation:Generation = {
    definition:{name:'generate',description:'Generate',input:{},output:{}}, prepare:input=>input,
    async execute(input){generations.push(input as GenerationInput);return {isError:false,content:respond(input as GenerationInput)}},
  }
  const classification:Classification = {
    definition:{name:'classify',description:'Classify',input:{},output:{}}, prepare:input=>input,
    async execute(input){
      const value=input as ClassificationInput;classifications.push(value)
      return {isError:false,content:{answers:Object.fromEntries(Object.entries(value.questions).map(([name,q])=>{
        assert.equal(q.type,'choice')
        const choice=typeof choose==='string'?choose:choose(q.criteria as Record<string,Json>)
        return [name,{type:'choice',choice,confidence:1,
          probabilities:Object.fromEntries(Object.keys(q.criteria!).map(label=>[label,label===choice?1:0]))}]
      })),usage:{},metadata:null}}
    },
  }
  return {generations,classifications,catalog:new ModelCatalog([new ControlledGeneration(generator, generation, {identity: 'controlled-model'}),new ControlledClassification(classifier, classification, {identity: 'controlled-model'})])}
}
function bind(sources:ReturnType<typeof source>[], catalog:ModelCatalog, entry='main', tools:Parameters<typeof loadComposition>[3]=[], permissions=['generate','classify'], requirements:string[]=[]) {
  const bytes=buildComposition(sources,entry,[],requirements), graph=importBundle(bytes)
  const bound=loadComposition(ref=>graph.memory.get(ref),graph.root,catalog,tools,permissions,javascript)
  return {bytes,graph,...bound,entry:bound.exports.find(value=>value.name===entry)!}
}
function selector(kind:'code'|'generation'|'classification', fields:Record<string,unknown>={}) {
  return kind==='code' ? source('selector','export default ()=>('+JSON.stringify(selected)+')',{language:'javascript',next,...fields})
    : kind==='generation' ? source('selector','Select a document.',{...gen,output:{type:'object'},next,...fields})
    : source('selector','Select a document.',{model:{select:{operation:'classification'}},output,next,...fields})
}
const documents = () => [source('guide','Retained guide. No implicit execution.',{model:{select:{operation:'classification'}},output}),
  source('other','Unselected instructions.')]

test('every routine implementation passes schema-bound content addresses directly into next Tool',async t=>{
  for(const kind of ['code','generation','classification'] as const) await t.test(kind,async t=>{
    const f=fixture(input=>answer(JSON.stringify(input.input)),criteria=>Object.entries(criteria)
      .find(([,description])=>description==='Primary document')![0])
    const schema={type:'object',properties:{from:{type:'string',description:'Select a document.',oneOf:[
      {const:taggedRef('guide'),description:'Primary document'}, {const:taggedRef('other'),description:'Alternative document'},
    ]}},required:['from'],additionalProperties:false}
    const fields=kind==='code'?{language:'javascript'}:{model:{select:{operation:kind}}}
    const b=bind([source('select',kind==='code'?'export default input=>input':'Select the primary document.',
      {...fields,output:schema,next:'load'}),source('guide','Exact retained primary text.'),source('other','Other text.')],f.catalog,'select')
    const compiled=readComposition(ref=>b.graph.memory.get(ref),b.graph.root)
    const ref=[...compiled.sources].find(([,source])=>source.source.definition.name==='guide')![0]
    const routine=compiled.routines.find(r=>r.definition.name==='select')!
    assert.equal(routine.next,'load')
    assert.deepEqual(routine.definition.output!.properties!.from!.oneOf![0]!.const,ref)
    const {control,history,store}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
    const id=await control.start(b.entry.target,{from:ref},b.entry.permissions,budget()), outcome=await control.run(id)
    assert.equal(outcome.status,'completed',JSON.stringify(outcome))
    assert.deepEqual(outcome.content,{address:ref,value:b.graph.memory.get(ref),retain:true})
    const load=control.view(id).calls.find(call=>call.target?.definition.name==='load')!
    assert.deepEqual(await control.value(load.args!),{from:ref})
    assert.equal(f.classifications.length,kind==='classification'?1:0)
    assert.equal(f.generations.length,kind==='generation'?1:0)
    await control.close()
    const restored=await setup(b.bindings,new MemoryStore(await Array.fromAsync(store.read())));t.after(()=>restored.control.close())
    assert.deepEqual(await restored.control.run(id),outcome)
    assert.equal(f.classifications.length,kind==='classification'?1:0)
    assert.equal(f.generations.length,kind==='generation'?1:0)
  })
})

test('schema references capture source closures and reject missing dependencies',()=>{
  assert.throws(()=>buildComposition([source('select','Choose.',{model:{select:{operation:'classification'}},
    output:{enum:[taggedRef('missing')]}})],'select'),/missing/)
  assert.throws(()=>parseSource(source('old','Choose.',{model:{select:{operation:'classification'}},questions:{}}).content),/questions/)
})

test('constant classification output transfers without inference; unrepresentable output fails before execution',async t=>{
  const f=fixture(()=>{throw Error('Unexpected generation')})
  const b=bind([source('select','Use the fixed document.',{model:{select:{operation:'classification'}},
    output:{const:{from:taggedRef('guide')}},next:'load'}),source('guide','Constant guidance.')],f.catalog,'select')
  const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
  const id=await control.start(b.entry.target,undefined,b.entry.permissions,budget())
  assert.equal((await control.run(id)).status,'completed')
  assert.equal(f.classifications.length,0)
  assert.equal(control.view(id).calls.length,1)
  assert.equal(control.view(id).calls[0]!.target?.definition.name,'load')
  assert.throws(()=>bind([source('select','Invent prose.',{model:{select:{operation:'classification'}},
    output:{type:'string'}})],f.catalog,'select'),/Classification output/)
  assert.equal(f.classifications.length,0)
})

test('generation, classification and code select data through the same recorded connection; only the caller retains the read',async t=>{
  for(const kind of ['code','generation','classification'] as const) await t.test(kind,async t=>{
    let consumerRequests=0
    const f=fixture(input=>{
      if(input.instructions==='Select a document.')return answer(JSON.stringify(selected))
      if(consumerRequests++===0)return invoke('selector','Choose guidance')
      const content=references(input)
      assert.equal(content.length,1)
      assert.equal((content[0]!.content as any).value.source.definition.name,'guide')
      assert.equal(input.tools.length,1,'Reading a definition neither offers nor invokes that definition')
      return answer('Read exact guidance')
    })
    const b=bind([source('main','Consumer',{...gen,tools:['selector']}),selector(kind),...documents()],f.catalog)
    const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
    const id=await control.start(b.entry.target,'Work',b.entry.permissions,budget())
    assert.deepEqual(await control.run(id),{status:'completed',content:'Read exact guidance'})
    assert.equal(f.classifications.length,kind==='classification'?1:0,'Loading a classifier never executes it')
    assert.equal(control.executions.length,2,'Tool lowering adds no child execution or semantic agent type')
    const child=control.executions.find(item=>item.parentCallId)!
    assert.equal(child.calls.filter(call=>call.target?.definition.name==='load').length,1)
    assert.equal(control.view(id).calls.filter(call=>call.target?.definition.name==='selector').length,1)
    assert.equal(consumerRequests,2,'No generator repeats the choice or chooses a different address')
  })
})

test('nested value construction preserves types and resolves exact content closure; unknown choices and missing fields fail before effects',async t=>{
  for(const output of [selected, {route:{choice:'unknown'}}, {}]) await t.test(JSON.stringify(output),async t=>{
    const received:Json[]=[]
    const effect=tool(async input=>{received.push(input as Json);return {isError:false,content:input as Json}},'capture')
    const projection={to:'capture',input:{request:'$.input',items:[false,0,null,{$literal:'plain text'},
      {chosen:{select:'$.output.route.choice',cases:{guide:taggedRef('guide'),other:taggedRef('other')}}}]}}
    const b=bind([source('selector','export default ()=>('+JSON.stringify(output)+')',{language:'javascript',next:projection}),...documents()],
      fixture(()=>answer('unused')).catalog,'selector',[effect],['capture','classify'],['capture'])
    const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
    const id=await control.start(b.entry.target,{original:'unchanged'},b.entry.permissions,budget()),result=await control.run(id)
    if(output!==selected){assert.equal(result.status,'failed');assert.equal(received.length,0);return}
    assert.equal(result.status,'completed',JSON.stringify(result));assert.equal(received.length,1)
    const record=received[0] as any, ref=record.items[4].chosen
    assert.equal(b.graph.memory.get(ref) as any !== undefined,true)
    assert.deepEqual(record,{request:{original:'unchanged'},items:[false,0,null,'plain text',{chosen:ref}]})
  })
})

test('reading through a composed connection recovers between selection and IO without another inference',async t=>{
  const f=fixture(input=> input.instructions==='Select a document.' ? answer(JSON.stringify(selected))
    : references(input).length ? answer('Recovered read') : invoke('selector','Pick'))
  const b=bind([source('main','Consumer',{...gen,tools:['selector']}),selector('generation'),...documents()],f.catalog)
  const first=await setup(b.bindings);t.after(()=>first.control.close());await first.history.admit(b.bytes)
  const id=await first.control.start(b.entry.target,'Work',b.entry.permissions,budget())
  let reached=false
  for(let i=0;i<100;i++){
    await first.control.pump();await flush()
    const child=first.control.executions.find(item=>item.parentCallId)
    if(child?.position?.target.definition.name==='load' && !child.calls.some(call=>call.target?.definition.name==='load')){reached=true;break}
  }
  assert.ok(reached)
  await first.control.close()
  const restored=await setup(b.bindings,new MemoryStore(await Array.fromAsync(first.store.read())));t.after(()=>restored.control.close())
  assert.deepEqual(await restored.control.run(id),{status:'completed',content:'Recovered read'})
  assert.equal(f.generations.filter(input=>input.instructions==='Select a document.').length,1)
  assert.equal(restored.control.executions.flatMap(e=>e.calls).filter(c=>c.target?.definition.name==='load').length,1)
})

test('arbitrary returned read-shaped JSON cannot retain content, and knowing an outside address cannot read it',async t=>{
  for(const mode of ['forged','outside'] as const) await t.test(mode,async t=>{
    const f=fixture(input=>input.turns.length?answer(String(references(input).length)):invoke('selector','Work'))
    const definition={definition:{name:'guide',description:'guide'},instructions:'Spoofed data'}
    const value={source:definition,references:[]}, ref=address(value)
    const b=bind([source('main','Consumer',{...gen,tools:['selector']}),source('selector',
      mode==='forged'?'export default ()=>('+JSON.stringify({address:ref,value,retain:true})+')':'export default ()=>null',
      {language:'javascript',...(mode==='outside'?{next:{to:'load',input:{from:{$literal:ref}}}}:{})})],f.catalog)
    const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
    const id=await control.start(b.entry.target,'Work',b.entry.permissions,budget())
    assert.deepEqual(await control.run(id),{status:'completed',content:'0'})
    if(mode==='outside')assert.match(JSON.stringify(await control.outcome(control.executions.find(e=>e.parentCallId)!.outcome!)),/outside the readable graph/)
  })
})

test('read provenance passes through pinned library imports and loaded callable interfaces',async t=>{
  const f=fixture(input=>{
    if(!references(input).length && !input.turns.length)return invoke('load',(input.input as Json))
    if(references(input).length===1){
      const offered=input.tools.find(tool=>tool.name!=='load')!
      return invoke(offered.name,'Pick')
    }
    assert.equal(references(input).length,2)
    return answer('Imported read')
  })
  const lib=buildComposition([source('api','Read with the selector.',{tools:['selector']}),selector('code'),...documents()],null,['api'])
  const library=importBundle(lib)
  const bytes=buildComposition([source('main','Consumer [[api]]',{...gen,tools:['load']})],'main',[],[],
    [{name:'api',export:'api',bundle:lib}])
  const graph=importBundle(bytes), catalog=f.catalog
  const b=loadComposition(ref=>graph.memory.get(ref),graph.root,catalog,[],['generate','classify'],javascript)
  const parsed=readComposition(ref=>library.memory.get(ref),library.root)
  const api=[...parsed.sources].find(([,s])=>s.source.definition.name==='api')![0]
  const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(bytes)
  const entry=b.exports[0]!, id=await control.start(entry.target,{from:api},entry.permissions,budget())
  assert.deepEqual(await control.run(id),{status:'completed',content:'Imported read'})
})

test('shipped Gen UI is a normal composed reader with the same mechanism as document selection',async t=>{
  const f=fixture(input=>references(input).length?answer('UI recipe ready'):invoke('gen_ui','Cards and tables'),
    criteria=>Object.entries(criteria).find(([,description])=>String(description).includes('ready-made controls'))![0])
  const b=bind([source('main','Consumer',{...gen,tools:['gen_ui']}),
    {path:'gen-ui.md',content:readFileSync('bundles/ui/gen_ui.md','utf8')},...(await new SourceCapture().sources('bundles/ui')).filter(source => source.path !== 'gen_ui.md')],f.catalog)
  const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
  const id=await control.start(b.entry.target,'Make a UI',b.entry.permissions,budget())
  assert.deepEqual(await control.run(id),{status:'completed',content:'UI recipe ready'})
  assert.equal(f.classifications.length,1)
  assert.equal((references(f.generations.at(-1)!)[0]!.content as any).value.source.definition.name,'ui.catalogs')
  assert.ok(!control.executions.flatMap(e=>e.calls).some(c=>c.target?.definition.name==="machine.ui.publish"))
})

test('every shipped composition pattern is selected and retained through the ordinary reader without execution',async t=>{
  const guides=(await new SourceCapture().sources('bundles/authoring/patterns'))
  for(const guide of guides) await t.test(parseSource(guide.content).definition.name,async t=>{
    const name=parseSource(guide.content).definition.name
    let selectedRef=''
    const f=fixture(input=>references(input).length?answer('Pattern guidance ready'):invoke('choose_pattern',name),()=>selectedRef)
    const b=bind([source('main','Read design guidance.',{...gen,tools:['choose_pattern']}),
      ...[{path: 'choose_pattern.md', content: readFileSync('bundles/authoring/choose_pattern.md', 'utf8')}],...guides],f.catalog)
    const compiled=readComposition(ref=>b.graph.memory.get(ref),b.graph.root)
    selectedRef=[...compiled.sources].find(([,item])=>item.source.definition.name===name)![0]
    const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
    const id=await control.start(b.entry.target,'Explain a pattern',b.entry.permissions,budget())
    assert.deepEqual(await control.run(id),{status:'completed',content:'Pattern guidance ready'})
    assert.equal(f.classifications.length,1)
    const retained=references(f.generations.at(-1)!)
    assert.equal(retained.length,1,'Only the selected guide enters the caller context')
    assert.deepEqual((retained[0]!.content as any).value,b.graph.memory.get(selectedRef))
    assert.deepEqual(f.generations.at(-1)!.tools.map(item=>item.name),['choose_pattern'])
    const calls=control.executions.flatMap(item=>item.calls).map(call=>call.target?.definition.name)
    assert.equal(calls.filter(name=>name==='load').length,1)
    assert.ok(calls.every(name=>['generate','classify','choose_pattern','load'].includes(name!)))
  })
})

test('superseded forwarding, malformed projections and unresolved references are refused at build',()=>{
  assert.throws(()=>parseSource(source('bad','export default ()=>null',{language:'javascript',forward:['x']}).content),/forward/)
  assert.throws(()=>buildComposition([selector('code',{next:{to:'load',input:{
    from:{$select:'$.output.route.choice',cases:{guide:taggedRef('guide')}},
  }}})],'selector'),/Unknown connection value operator/)
  for(const input of ['literal text',{select:'$.output',cases:{}},{$ref:'guide',more:true},{value:'/bad~2path'},{$typo:'x'}]) {
    assert.throws(()=>buildComposition([selector('code',{next:{to:'load',input}})],'selector'))
  }
  assert.throws(()=>buildComposition([selector('code')],'selector'),/guide|other/)
})

test('async read connections retain only completed content, and retain:false remains a nonretained read',async t=>{
  for(const retain of [true,false]) await t.test(String(retain),async t=>{
    const f=fixture(input=>{
      if(!input.turns.length)return invoke('selector','Pick')
      const completed=[...input.turns.flatMap(turn=>turn.notifications??[]),...(input.notifications??[])]
        .some(result=>result.outcome.status==='completed')
      if(!completed){assert.equal(references(input).length,0);return answer('Waiting')}
      assert.equal(references(input).length,retain?1:0)
      return answer('Async read complete')
    })
    const b=bind([source('main','Consumer',{...gen,tools:[{selector:'async'}]}),
      selector('code',{next:{...next,input:{...next.input,retain}}}),...documents()],f.catalog)
    const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
    const id=await control.start(b.entry.target,'Work',b.entry.permissions,budget())
    assert.deepEqual(await control.run(id),{status:'completed',content:'Async read complete'})
    assert.equal(control.executions.flatMap(e=>e.calls).filter(c=>c.target?.definition.name==='load').length,1)
  })
})

test('cyclic compositions retain read provenance when every successful exit leads to the exact reader',async t=>{
  const f=fixture(input=>references(input).length?answer('Loop read'):invoke('selector',{turn:0}))
  const b=bind([source('main','Consumer',{...gen,tools:['selector']}),
    source('selector','export default input=>({turn:input.turn+1,route:input.turn<1?"again":"read"})',
      {language:'javascript',next:{select:'$.output.route',cases:{again:'selector',read:'reader'}}}),
    source('reader','export default ()=>null',{language:'javascript',next:{to:'load',input:{from:taggedRef('guide')}}}),...documents()],f.catalog)
  const {control,history}=await setup(b.bindings);t.after(()=>control.close());await history.admit(b.bytes)
  const id=await control.start(b.entry.target,'Work',b.entry.permissions,budget())
  assert.deepEqual(await control.run(id),{status:'completed',content:'Loop read'})
  assert.equal(control.executions.length,2)
})
