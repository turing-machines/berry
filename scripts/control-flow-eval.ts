import assert from 'node:assert/strict'
import {readFileSync,readdirSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {models} from '../composition/models.ts'
import {compose} from '../composition/compose.ts'
import {buildComposition} from '../routines/build.ts'
import {compositionLoader} from '../routines/load.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import type {Json} from '../machine/memory/value.ts'

// The evaluator supplies goals/evidence and checks recorded behavior. Every
// branch decision and review below is a real Jev call; generation and coordination
// are DeepSeek. No code runtime is supplied to the receiving machine.
const directory=resolve(process.argv[2]??join('.berry/evals/control-flow',new Date().toISOString().replace(/[:.]/g,'-')))
mkdirSync(directory,{recursive:true})
const sources=readdirSync('bundles/control-flow').filter(name=>name.endsWith('.md')).sort()
  .map(path=>({path,content:readFileSync(join('bundles/control-flow',path),'utf8')}))
for(const source of sources) {
  assert.doesNotMatch(source.content,/language:\s*javascript/,'This bundle must contain model routines only')
}
const bytes=buildComposition(sources,'route_request',['refine_answer','filter_requests','answer_each','revise_while','generate_until'])
const bundle=join(directory,'composition.bundle.json')
writeFileSync(bundle,bytes)
const root=importBundle(bytes).root
if(!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required for live evaluation')
const connections=['openrouter-deepseek-v4.1-flash','openrouter-jev']
type Request={model:string;operation:string;started:number;ended?:number;status?:number}
let requests:Request[]=[]
const catalog=models(readFileSync('assemblies/models.yaml','utf8'),{openrouter:process.env.OPENROUTER_API_KEY},async(url,init)=>{
  const body=JSON.parse(String(init?.body))
  const classification=body.questions!==undefined
  assert.equal(body.model,classification?'typesafe/jev-1.13':'deepseek/deepseek-v4.1-flash')
  assert.ok(requests.length<48,'Provider attempt bound exceeded')
  const entry:Request={model:body.model,operation:classification?'classification':'generation',started:Date.now()}
  requests.push(entry)
  const response=await fetch(url,init)
  entry.status=response.status;entry.ended=Date.now()
  return response
},connections)
const facts=['Audit exports are retained for 45 days.','Database backups are retained for 90 days.']
const question='How long are audit exports and database backups retained? Give both durations.'
const billing='My subscription invoice charged me twice this month. How can I request a refund?'
const technical='The desktop application crashes with an error every time I open Settings.'
const unrelated='What is the capital of France?'
const correct='Audit exports are retained for 45 days. Database backups are retained for 90 days.'
const wrong='Audit exports and backups are both retained forever.'
const missing='What is the exact unpublished seven-digit access code for cabinet Z?'
const workNames=(names:string[])=>names.filter(n=>['draft_answer','check_answer'].includes(n))
function reviewed(value:any,trace:any[]) {
  const checks=trace.filter(e=>e.name==='check_answer')
  assert.equal(value.history.length,checks.length)
  for(const [index,check] of checks.entries()) {
    const item=value.history[index]
    assert.equal(item.candidate,check.input.candidate)
    assert.deepEqual(item.answers,check.outcome.content,'Report preserves actual classifier verdicts')
    const problems=Object.entries(check.outcome.content).filter(([,v]:any)=>v.choice!=='accept')
      .map(([criterion,v]:any)=>({criterion,choice:v.choice})).sort((a,b)=>a.criterion.localeCompare(b.criterion))
    assert.deepEqual([...item.problems].sort((a,b)=>a.criterion.localeCompare(b.criterion)),problems)
  }
  const drafts=trace.filter(e=>e.name==='draft_answer')
  for(const draft of drafts) {
    const previous=checks.filter(check=>trace.indexOf(check)<trace.indexOf(draft)).at(-1)
    if(!previous)continue
    assert.equal(draft.input.previous,previous.input.candidate)
    const item=value.history[checks.indexOf(previous)]
    assert.deepEqual([...draft.input.problems].sort((a,b)=>a.criterion.localeCompare(b.criterion)),
      [...item.problems].sort((a,b)=>a.criterion.localeCompare(b.criterion)))
  }
}
type Scenario={name:string;entry:string;input:Json;verify:(value:any,names:string[],trace:any[])=>void}
const scenarios:Scenario[]=[
  {name:'for-empty',entry:'answer_each',input:[],verify(value,names){
    assert.deepEqual(value,[]);assert.deepEqual(workNames(names),[])
  }},
  {name:'for-sequential',entry:'answer_each',input:[
    {question:'How long are audit exports retained?',facts},
    {question:'How long are database backups retained?',facts},
  ],verify(value,names,trace){
    assert.deepEqual(value.map((v:any)=>v.index),[0,1]);assert.match(value[0].answer,/45/);assert.match(value[1].answer,/90/)
    assert.deepEqual(workNames(names),['draft_answer','draft_answer'])
    const drafts=trace.filter(e=>e.name==='draft_answer')
    assert.deepEqual(drafts.map(e=>e.input.question),['How long are audit exports retained?','How long are database backups retained?'])
    assert.deepEqual(value.map((v:any)=>v.answer),drafts.map(e=>e.outcome.content))
    const calls=trace.find(e=>e.name==='answer_each').calls.filter((c:any)=>c.childId)
    assert.equal(new Set(calls.map((c:any)=>c.id.slice(0,c.id.lastIndexOf('/')))).size,2,'Sequential iterations must use distinct call batches')
  }},
  ...([
    {name:'while-zero-revisions',draft:correct,facts,question,accepted:true,revisions:0},
    {name:'while-revise',draft:wrong,facts,question,accepted:true,revisions:1},
    {name:'while-exhaustion',draft:'The code is unavailable.',facts:[],question:missing,accepted:false,revisions:2},
  ]).map(s=>({name:s.name,entry:'revise_while',input:{question:s.question,facts:s.facts,draft:s.draft,max_revisions:2},
    verify(value:any,names:string[],trace:any[]){
      assert.equal(value.accepted,s.accepted);assert.equal(value.revisions,s.revisions)
      assert.deepEqual(workNames(names),['check_answer',...Array.from({length:s.revisions},()=>['draft_answer','check_answer']).flat()])
      reviewed(value,trace)
    }})),
  ...([true,false]).map(accepted=>({name:accepted?'until-accept':'until-exhaustion',entry:'generate_until',
    input:{question:accepted?question:missing,facts:accepted?facts:[],max_attempts:2},
    verify(value:any,names:string[],trace:any[]){
      assert.equal(value.accepted,accepted);assert.equal(value.attempts,accepted?1:2)
      assert.deepEqual(workNames(names),Array.from({length:value.attempts},()=>['draft_answer','check_answer']).flat())
      reviewed(value,trace)
    }})),
  ...(['billing','technical','other'] as const).map((branch,index)=>({name:'switch-'+branch,entry:'route_request',input:[billing,technical,unrelated][index]!,
    verify(value:any,names:string[]){
      assert.equal(value.branch,branch)
      assert.equal(names.filter(n=>n==='topic').length,1)
      for(const name of ['billing_answer','technical_answer']) assert.equal(names.filter(n=>n===name).length,branch+'_answer'===name?1:0)
      if(branch==='other')assert.equal(value.answer,null)
      else assert.match(value.answer,new RegExp('^'+(branch==='billing'?'Billing':'Technical')+':','i'))
    }})),
  {name:'generate-check-accept',entry:'refine_answer',input:{question,facts,max_attempts:3},verify(value,names){
    assert.equal(value.accepted,true);assert.equal(value.attempts,1)
    assert.match(value.answer,/45/);assert.match(value.answer,/90/)
    assert.deepEqual(names.filter(n=>['draft_answer','check_answer'].includes(n)),['draft_answer','check_answer'])
  }},
  {name:'reject-revise-accept',entry:'refine_answer',input:{question,facts,draft:'Audit exports and backups are both retained forever.',max_attempts:3},verify(value,names,trace){
    assert.equal(value.accepted,true);assert.equal(value.attempts,2)
    assert.ok(value.history[0].problems.length);assert.equal(value.history[1].problems.length,0)
    assert.match(value.answer,/45/);assert.match(value.answer,/90/)
    assert.deepEqual(names.filter(n=>['draft_answer','check_answer'].includes(n)),['check_answer','draft_answer','check_answer'])
    const draft=trace.find(e=>e.name==='draft_answer')!
    assert.deepEqual(draft.input.problems,value.history[0].problems)
    assert.equal(draft.input.previous,value.history[0].candidate)
  }},
  {name:'loop-exhaustion',entry:'refine_answer',input:{question:'What is the exact unpublished seven-digit access code for cabinet Z?',facts:[],max_attempts:3},verify(value,names){
    assert.equal(value.accepted,false);assert.equal(value.attempts,3)
    assert.equal(value.history.length,3)
    assert.ok(value.history.every((h:any)=>h.problems.some((p:any)=>p.criterion==='complete')))
    assert.equal(names.filter(n=>n==='draft_answer').length,3)
    assert.equal(names.filter(n=>n==='check_answer').length,3)
  }},
  {name:'nested-fanout-switch-continue',entry:'filter_requests',input:[billing,unrelated,technical],verify(value,names,trace){
    assert.deepEqual(value.skipped,[1]);assert.deepEqual(value.answers.map((v:any)=>[v.index,v.branch]),[[0,'billing'],[2,'technical']])
    assert.equal(names.filter(n=>n==='route_request').length,3)
    assert.equal(names.filter(n=>n==='topic').length,3)
    const parent=trace.find(e=>e.name==='filter_requests')!
    assert.equal(parent.calls.length,3)
    assert.ok(parent.calls.every((c:any)=>c.childId&&c.outcome?.status==='completed'))
    // All three children were admitted in the same call batch, before a result.
    assert.equal(new Set(parent.calls.map((c:any)=>c.id.slice(0,c.id.lastIndexOf('/')))).size,1)
    const concurrent=requests.filter(r=>r.operation==='classification')
    assert.ok(concurrent.some((a,i)=>concurrent.some((b,j)=>i!==j&&a.started<b.ended!&&b.started<a.ended!)), 'Actual classifier requests must overlap')
  }},
]
const report:{root:string;bundle:string;results:any[]}={root,bundle,results:[]}
console.log(JSON.stringify({directory,root,cases:scenarios.length}))
for(const scenario of scenarios) {
  requests=[]
  const started=Date.now(),path=join(directory,scenario.name+'.sqlite')
  let machine:Awaited<ReturnType<typeof compose>>|undefined
  let result:any={name:scenario.name,status:'failed',entry:scenario.entry,input:scenario.input,path}
  try {
    machine=await compose(path,catalog.bindings,4,{load:compositionLoader(catalog,connections)})
    // Execute receiving-side bytes, not loose source or a host-authored Step.
    const prepared=await machine.install(readFileSync(bundle),connections)
    const executionId=await machine.startInstalled(prepared,scenario.entry,scenario.input,{calls:80,steps:160,concurrency:4,deadline:Date.now()+240000})
    const outcome=await machine.run(executionId)
    const trace=await Promise.all(machine.executions.map(async e=>({id:e.id,name:e.target.definition.name,parentCallId:e.parentCallId,
      input:e.input===null?null:await machine!.value(e.input),outcome:e.outcome,
      calls:e.calls.map(c=>({id:c.id,name:c.target?.definition.name,connection:c.target?.id,childId:c.childId,outcome:c.outcome}))})))
    writeFileSync(join(directory,scenario.name+'.trace.json'),JSON.stringify(trace,null,2))
    result={...result,prepared,executionId,outcome,trace:join(directory,scenario.name+'.trace.json')}
    assert.equal(outcome.status,'completed',JSON.stringify(outcome))
    scenario.verify(outcome.content,trace.map(e=>e.name),trace)
    const dispatched=trace.flatMap(e=>e.calls).filter(c=>connections.includes(c.connection??''))
    assert.ok(dispatched.length)
    assert.ok(dispatched.every(c=>c.outcome?.status==='completed'),'No failed inference hidden by a final result')
    const snapshot=await machine.export(),before=machine.executions.length,count=requests.length
    await machine.close()
    machine=await compose(path,catalog.bindings,4,{load:compositionLoader(catalog,connections)})
    assert.deepEqual(await machine.export(),snapshot,'Reopen preserves exact history')
    assert.deepEqual(await machine.run(executionId),outcome)
    assert.equal(machine.executions.length,before);assert.equal(requests.length,count,'Reopen must not repeat inference')
    result.status='passed';result.restored=true
  }catch(error){result.error=error instanceof Error?error.message:String(error);process.exitCode=1}
  finally {
    await machine?.close()
    result.elapsed_ms=Date.now()-started;result.requests=requests
    report.results.push(result)
    writeFileSync(join(directory,'report.json'),JSON.stringify(report,null,2))
    console.log(JSON.stringify({name:result.name,status:result.status,requests:requests.length,elapsed_ms:result.elapsed_ms,...(result.error?{error:result.error}:{})}))
  }
}
console.log(JSON.stringify({directory,passed:report.results.filter(r=>r.status==='passed').length,total:scenarios.length}))
