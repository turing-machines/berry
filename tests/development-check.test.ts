import {toolNames} from '../native/links.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import { parseSource } from '../native/parse.ts'
import { isRoutine } from '../native/definition.ts'
import {composeRoutines} from '../composition/native.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {models} from '../composition/models.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import {ClassificationOutput} from '../machine/models/classification-output.ts'
import type {Json} from '../machine/memory/value.ts'

const sources = ['check','check_sources','check_runtime'].map(name=>{
  const source=parseSource(readFileSync(`bundles/development/${name}.md`,'utf8'))
  assert.ok(isRoutine(source));return source
})
const criteria = Object.assign({},...sources.filter(source=>'model' in source).map(source=>new ClassificationOutput(source.definition.output!).questions))

test('independent source and runtime review retains exact evidence and fits when their combined task cannot', async t => {
  const evidence = [
    {id:'goal',content:'Build and demonstrate the requested application.'},
    {id:'artifact:1',content:{root:'revision',current:true,composition:{entry:'worker'},resources:[{uri:'file:///index.html',mimeType:'text/html',text:'<html>'+ 'exact-ui '.repeat(1600)+'</html>'}]}},
    {id:'artifact:1/source:1',content:{definition:{name:'worker',input:{type:'object'}},code:'// '+ 'exact-code '.repeat(2200)}},
    {id:'test:1',content:{artifact:'artifact:1',outcome:{status:'completed',content:'exact-test '.repeat(1800)}}},
    {id:'work',content:{calls:[{id:'browser',name:'browser_snapshot',status:'completed',outcome:{status:'completed',content:'exact-browser '.repeat(1600)}}]}},
  ]
  const received: any[] = []
  const catalog = models(readFileSync('assemblies/models.yaml','utf8'),{openrouter:'fixture'},async(_url,init)=>{
    const request=JSON.parse(String(init?.body));received.push(request)
    return Response.json({model:'typesafe/jev-1.13',answers:Object.fromEntries(Object.entries(request.questions).map(([name,q]:[string,any])=>[name,
      {type:'choice',choice:'complete',confidence:1,probabilities:Object.fromEntries(Object.keys(q.criteria).map(choice=>[choice,choice==='complete'?1:0]))}])),usage:{input_tokens:100,output_tokens:8}})
  },['openrouter-jev'])
  const selected=catalog.resolve({select:{operation:'classification'}},{operation:'classification'})
  assert.throws(()=>selected.classification.prepare({state:{input:{evidence}} as Json,questions:criteria},{}),ModelConstraintError)
  const runtime=new JavaScript(), grants=[...catalog.bindings.map(b=>b.id),...sources.map(s=>s.definition.name)]
  const {routines}=composeRoutines(sources,catalog,[],grants,new Map(),false,new Map(),runtime)
  const machine=await compose(new MemoryStore(),[...catalog.bindings,...routines.map(r=>r.binding)],2)
  t.after(async()=>{await machine.close();await runtime.close()})
  const run=await machine.start('developer_check',{evidence} as Json,grants,{calls:8,steps:20,concurrency:2,deadline:Date.now()+20000})
  const result=await machine.run(run)
  assert.equal(result.status,'completed',JSON.stringify(result))
  assert.deepEqual(Object.keys(result.content as object).sort(),Object.keys(criteria).sort())
  assert.equal(received.length,2)
  assert.equal(received.flatMap(request=>Object.keys(request.questions)).length,Object.keys(criteria).length,'Each criterion has one owner')
  const code=received.find(r=>r.questions.code_correctness).state.input.evidence
  const observed=received.find(r=>r.questions.observed_tests).state.input.evidence
  assert.deepEqual(code.filter((r:any)=>r.id.startsWith('artifact:')),evidence.filter(r=>r.id.startsWith('artifact:')))
  assert.deepEqual(observed.filter((r:any)=>r.id==='work'||r.id.startsWith('test:')),evidence.filter(r=>r.id==='work'||r.id.startsWith('test:')))
  for(const request of received) assert.deepEqual(request.state.input.evidence[0],evidence[0])
})

test('review joins both assessments by recorded call identity and never promotes a failed assessment to acceptance', async t=>{
  const runtime=new JavaScript();t.after(()=>runtime.close())
  assert.ok('code' in sources[0]!)
  const step=runtime.compile(sources[0].code,{tools:toolNames(sources[0])})
  const base:any={state:null,input:{evidence:[]},calls:[],messages:[],results:[],budget:{calls:5,steps:5,time_ms:1000}}
  const first=await step(base)
  const success={status:'completed',content:{code_correctness:'complete'}}
  const pending:any={id:'source',target:null,args:null,childId:null,dispatched:false,outcome:null}
  const advance=(calls:any[])=>step({...base,state:first.state,calls,
    results:calls.filter(call=>call.outcome).map(call=>({id:call.id,outcome:call.outcome}))})
  assert.equal((await advance([pending,{...pending,id:'runtime',outcome:success}])).result,undefined)
  for(const status of ['failed','unknown','cancelled']) {
    const outcome={status,content:'Retained diagnostic'}
    const result=await advance([{...pending,outcome:success},{...pending,id:'runtime',outcome}])
    assert.deepEqual(result.result,outcome)
  }
  await assert.rejects(advance([{...pending,outcome:success},{...pending,id:'runtime',outcome:success}]),/Duplicate review criterion/)
})
