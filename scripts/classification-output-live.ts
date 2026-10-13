import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Scalar, stringify} from 'yaml'
import {FileStore} from '../adapters/stores/file.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SourceCapture} from '../composition/build.ts'
import {models} from '../composition/models.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Control} from '../machine/control/control.ts'
import {History} from '../machine/history/history.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import type {Json} from '../machine/memory/value.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'

// Paid, explicit Jev witness: schema -> native classification -> next load ->
// exact content. Six requests total at most; recovery must issue none.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory=mkdtempSync(join(tmpdir(),'berry-classification-output-live-'))
let attempts=0
const send:typeof fetch=async(url,init)=>{
  assert.ok(++attempts<=6,'Live witness exceeded six provider attempts')
  const request=JSON.parse(init!.body as string)
  assert.equal(request.model,'typesafe/jev-1.13')
  assert.equal(new URL(String(url)).pathname,'/api/v1/systemone')
  return fetch(url,init)
}
const grants=['openrouter-jev']
const catalog=models([new OpenRouterComponent(), new AnthropicComponent()],{openrouter:process.env.OPENROUTER_API_KEY},send,grants)
const taggedRef = (name: string) => { const node = new Scalar(name); node.tag = '!ref'; return node }
const source=(name:string,body:string,fields:Record<string,unknown>={})=>({path:name+'.md',
  content:`---\n${stringify({name,description:name,...fields})}---\n${body}`})
const ui=buildComposition([{path:'gen-ui.md',content:readFileSync('bundles/ui/gen_ui.md','utf8')},...(await new SourceCapture().sources('bundles/ui')).filter(source => source.path !== 'gen_ui.md')],'gen_ui')
const documents=buildComposition([
  source('pick','Select the document relevant to the request.',{model:{select:{operation:'classification'}},next:'load',
    output:{type:'object',properties:{from:{type:'string',description:'Which document answers the request?',oneOf:[
      {const:taggedRef('billing'),description:'Charges, refunds and invoices.'},
      {const:taggedRef('shipping'),description:'Parcel delivery, shipping and tracking.'}]}},required:['from'],additionalProperties:false}}),
  source('billing','Billing reference content.'),source('shipping','Shipping reference content.'),
],'pick')
const cases=[
  {name:'ui-catalog',bundle:ui,input:'I need forms, cards, tables and tabs using ready-made UI controls.',expected:'ui.catalogs'},
  {name:'ui-html',bundle:ui,input:'Create a custom interactive HTML canvas animation with hand-authored JavaScript.',expected:'ui.html'},
  {name:'document',bundle:documents,input:'Where is my parcel? I need the delivery tracking instructions.',expected:'shipping'},
]
const report:Json[]=[]
try {
  for (const item of cases) {
    const graph=importBundle(item.bundle), compiled=readComposition(ref=>graph.memory.get(ref),graph.root)
    const bound=loadComposition(ref=>graph.memory.get(ref),graph.root,catalog,[],grants)
    const expected=[...compiled.sources].find(([,source])=>source.source.definition.name===item.expected)![0]
    const entry=bound.exports[0]!, path=join(directory,item.name+'.sqlite')
    const open=async()=>{
      const history=await History.open(new FileStore(path),randomUUID)
      const control=await Control.open(history,new Bindings(bound.bindings),new SystemClock(),2)
      return {history,control}
    }
    let {history,control}=await open()
    try {
      await history.admit(item.bundle)
      const id=await control.start(entry.target,item.input,entry.permissions,
        {calls:6,steps:30,concurrency:2,deadline:Date.now()+90000})
      const outcome=await control.run(id)
      writeFileSync(join(directory,item.name+'.json'),JSON.stringify({id,outcome,calls:control.view(id).calls},null,2))
      assert.equal(outcome.status,'completed',JSON.stringify(outcome))
      assert.deepEqual(outcome.content,{address:expected,value:graph.memory.get(expected),retain:true})
      const calls=(await control.details(id)).calls, inference=calls.find(call=>call.target?.id==='openrouter-jev')!
      const load=calls.find(call=>call.target?.definition.name==='load')!
      assert.ok(inference?.outcome,'The exact classification connection must be recorded')
      assert.equal(inference.outcome.status,'completed')
      assert.ok((inference.outcome.content as any).answers.from.probabilities,'Raw distribution is retained')
      assert.deepEqual(await control.value(load.args!),{from:expected})
      const before=attempts
      await control.close()
      ;({history,control}=await open())
      assert.deepEqual(await control.run(id),outcome)
      assert.equal(attempts,before,'Recovery must not repeat inference or IO')
      report.push({name:item.name,id,selected:item.expected,address:expected,status:'passed',recovered:true})
      console.log(JSON.stringify(report.at(-1)))
    } finally {await control.close()}
  }
} finally {writeFileSync(join(directory,'report.json'),JSON.stringify({attempts,report},null,2))}
console.log(JSON.stringify({directory,passed:report.length,attempts}))
