import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {models, describeModels} from '../composition/models.ts'
import {compose} from '../composition/compose.ts'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import type {Json} from '../machine/memory/value.ts'

// Only generators and classifiers in the delivered bundle. The evaluator starts
// a root and observes history; it does not select edges or schedule iterations.
const directory=resolve(process.argv[2]??join('.berry/evals/control-flow',new Date().toISOString().replace(/[:.]/g,'-')))
mkdirSync(directory,{recursive:true})
const sources=readdirSync('bundles/control-flow').filter(name=>name.endsWith('.md')).sort()
  .map(path=>({path,content:readFileSync(join('bundles/control-flow',path),'utf8')}))
for(const source of sources) assert.doesNotMatch(source.content,/language:\s*javascript|export default/)
const bytes=buildComposition(sources,'pipeline_start',['route_request','for_condition','review','draft'])
const bundle=join(directory,'composition.bundle.json');writeFileSync(bundle,bytes)
const root=importBundle(bytes).root
assert.ok(process.env.OPENROUTER_API_KEY,'OPENROUTER_API_KEY is required')
const descriptors=describeModels([new OpenRouterComponent()]).models
const connections=[modelDefaults.generation.request,modelDefaults.classification]
type Request={model:string;operation:string;status?:number;started:number;headersAt?:number;bodyBytes?:number;bodyFinished?:number;bodyError?:boolean}
let requests:Request[]=[]
const catalog=models([new OpenRouterComponent(), new AnthropicComponent()],{openrouter:process.env.OPENROUTER_API_KEY},async(url,init)=>{
  const body=JSON.parse(String(init?.body)),classification=body.questions!==undefined
  assert.equal(body.model,descriptors.find(item=>item.connection===(classification?modelDefaults.classification:modelDefaults.generation.request))!.id)
  assert.ok(requests.length<32,'Provider call bound exceeded')
  const entry:Request={model:body.model,operation:classification?'classification':'generation',started:Date.now()};requests.push(entry)
  const response=await fetch(url,init);entry.status=response.status;entry.headersAt=Date.now()
  if(!response.body)return response
  const reader=response.body.getReader()
  const responseBody=new ReadableStream<Uint8Array>({
    async pull(controller){
      try{const chunk=await reader.read();if(chunk.done){entry.bodyFinished=Date.now();controller.close()}
        else{entry.bodyBytes=(entry.bodyBytes??0)+chunk.value.byteLength;controller.enqueue(chunk.value)}}
      catch(error){entry.bodyError=true;controller.error(error)}
    },cancel(reason){return reader.cancel(reason)},
  })
  return new Response(responseBody,{status:response.status,statusText:response.statusText,headers:response.headers})
},connections)
const facts=['Audit exports are retained for 45 days.','Database backups are retained for 90 days.']
const question='How long are audit exports and database backups retained? Give both durations.'
const valid='Audit exports are retained for 45 days. Database backups are retained for 90 days.'
const wrong='All exports and backups are retained forever.'
type Stage={name:string;input:Json|undefined;output:Json}
type Scenario={name:string;entry:string;input:Json;verify:(value:any,stages:Stage[])=>void}
const scenarios:Scenario[]=[
  {name:'generator-pipeline',entry:'pipeline_start',input:'Start',verify(value,stages){
    assert.equal(value,'HELLO WORLD');assert.deepEqual(stages.map(s=>s.name),['pipeline_start','pipeline_finish'])
    assert.equal(stages[1]!.input,'HELLO')
  }},
  ...(['billing','technical','other'] as const).map((branch,index)=>({name:'switch-'+branch,entry:'route_request',input:[
    'My invoice charged me twice. How can I request a refund?',
    'The desktop application crashes when opening Settings.',
    'What is the capital of France?',
  ][index]!,verify(value:any,stages:Stage[]){
    assert.equal((stages[0]!.output as any).topic,branch)
    assert.deepEqual(stages.map(s=>s.name),branch==='other'?['route_request']:['route_request',branch+'_answer'])
    if(branch!=='other'){assert.match(value,new RegExp('^'+branch+':','i'));assert.equal(stages[1]!.input,stages[0]!.input)}
  }})),
  ...([[],['alpha'],['alpha','beta','gamma']]).map(items=>({name:'for-'+items.length,entry:'for_condition',input:{items,index:0,results:[]},
    verify(value:any,stages:Stage[]){
      assert.equal(value.decision,'done')
      assert.deepEqual(stages.map(s=>s.name),[...items.flatMap(()=>['for_condition','for_item']),'for_condition'])
      const end=stages.at(-1)!.input as any
      assert.equal(end.index,items.length);assert.deepEqual(end.results,items.map(s=>s.toUpperCase()))
      const iterations=stages.filter(s=>s.name==='for_item')
      iterations.forEach((s,index)=>{assert.equal((s.input as any).index,index);assert.equal((s.output as any).index,index+1)})
    }})),
  ...([
    {name:'while-zero',entry:'review',candidate:valid,missing:false,iterations:0,verdict:'accept'},
    {name:'while-revise',entry:'review',candidate:wrong,missing:false,iterations:1,verdict:'accept'},
    {name:'while-exhaustion',entry:'review',candidate:'Unknown.',missing:true,iterations:2,verdict:'exhausted'},
    {name:'until-accept',entry:'draft',candidate:valid,missing:false,iterations:1,verdict:'accept'},
    {name:'until-exhaustion',entry:'draft',candidate:'',missing:true,iterations:2,verdict:'exhausted'},
  ]).map(s=>({name:s.name,entry:s.entry,input:{question:s.missing?'What is the exact unpublished seven-digit code of cabinet Z?':question,
    facts:s.missing?[]:facts,candidate:s.candidate,attempt:0,max_attempts:2},verify(value:any,stages:Stage[]){
      assert.equal(value.decision,s.verdict)
      assert.equal(stages.filter(x=>x.name==='draft').length,s.iterations)
      assert.deepEqual(stages.map(x=>x.name),[...(s.entry==='review'?['review']:[]),...Array.from({length:s.iterations},()=>['draft','review']).flat()])
      assert.equal((stages.at(-1)!.input as any).attempt,s.iterations)
      for(let i=1;i<stages.length;i++){
        const previous=stages[i-1]!,current=stages[i]!
        assert.deepEqual(current.input,previous.name==='review'?previous.input:previous.output)
      }
      if(s.verdict==='accept'){const candidate=(stages.at(-1)!.input as any).candidate;assert.match(candidate,/45/);assert.match(candidate,/90/)}
    }})),
]
const report:{root:string;bundle:string;results:any[]}={root,bundle,results:[]}
const selected = process.argv[3] ? scenarios.filter(s => new RegExp(process.argv[3]!).test(s.name)) : scenarios
assert.ok(selected.length, 'No matching flow scenarios')
console.log(JSON.stringify({directory,root,total:selected.length}))
for(const scenario of selected){
  requests=[];const started=Date.now(),path=join(directory,scenario.name+'.sqlite')
  let machine:Awaited<ReturnType<typeof compose>>|undefined
  const result:any={name:scenario.name,status:'failed',input:scenario.input,entry:scenario.entry,path}
  try{
    machine=await compose(path,catalog.bindings,4,{load:compositionLoader(catalog,connections)})
    const prepared=await machine.prepare(bytes,connections)
    const id=await machine.invoke(prepared,scenario.entry,scenario.input,{calls:48,steps:120,concurrency:4,deadline:Date.now()+600000})
    const outcome=await machine.run(id)
    result.outcome=outcome;result.id=id;result.prepared=prepared
    // Read the same accepted events used by recovery, not inferred model prose.
    const events: import('../machine/control/events.ts').Event[]=[]
    let after=0
    for(;;){
      const page=await machine.queries.events(id,{signal:new AbortController().signal,after,limit:128})
      events.push(...page.events);after=page.cursor
      if(!page.more)break
    }
    result.events=events
    const stages:Stage[]=[]
    let name=scenario.entry,input:Json|undefined=scenario.input
    for(const event of events as any[]){
      if(event.type==='execution.advanced'){
        stages.push({name,input,output:event.outcome.content})
        name=event.target.definition.name;input=event.input===null?undefined:await machine.value(event.input)
      }
    }
    stages.push({name,input,output:outcome.content});result.stages=stages
    assert.equal(outcome.status,'completed',JSON.stringify(outcome))
    scenario.verify(outcome.content,stages)
    assert.ok(requests.every(r=>r.status===200))
    const snapshot=await machine.export(),count=requests.length
    await machine.close();machine=await compose(path,catalog.bindings,4,{load:compositionLoader(catalog,connections)})
    assert.deepEqual(await machine.export(),snapshot)
    assert.deepEqual(await machine.run(id),outcome);assert.equal(requests.length,count)
    result.status='passed';result.restored=true
  }catch(error){result.error=error instanceof Error?error.message:String(error);process.exitCode=1}
  finally{
    await machine?.close();result.requests=requests;result.elapsed_ms=Date.now()-started;report.results.push(result)
    writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2))
    console.log(JSON.stringify({name:result.name,status:result.status,calls:requests.length,error:result.error}))
  }
}
console.log(JSON.stringify({directory,passed:report.results.filter(r=>r.status==='passed').length,total:selected.length}))
