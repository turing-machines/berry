import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {History} from '../../machine/history/history.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {isObject} from '../../utils/object.ts'
import {lifeHistoryEvidence} from '../fixtures/life-history-evidence.ts'
import {assessLifeAnswer} from '../fixtures/life-history-cases.ts'
import {largeLifeCases} from '../fixtures/life-history-large.ts'
import {selectImplicitLifeCases} from '../fixtures/life-history-implicit.ts'
import {guardWorkload} from '../../scripts/workload.ts'
import {SystemClock} from '../../adapters/clock/system.ts'

// Regrade sealed answers from original call receipts and public messages.
// No component, model, Control pump, original file or verdict is changed.
await guardWorkload()
const [given,output]=process.argv.slice(2)
if(!given||!output||process.argv.length!==4)throw Error('Usage: life-history-regrade.ts <closed-trial> <new-report>')
const directory=join(resolve(given),'evidence'),index=JSON.parse(await readFile(join(directory,'index.json'),'utf8'))
assert.equal(index.sealed,true);assert.deepEqual(index.gaps,[])
async function bytes(name:string) {
  const entry=index.entries.find((v:{name:string})=>v.name===name);assert.ok(entry)
  const value=await readFile(join(directory,'objects',entry.hash))
  assert.equal(value.length,entry.bytes);assert.equal(createHash('sha256').update(value).digest('hex'),entry.hash)
  return value
}
const result=JSON.parse((await bytes('desktop/result')).toString('utf8'))
const dataset=JSON.parse((await bytes('desktop/dataset')).toString('utf8'))
const seed=JSON.parse((await bytes('desktop/seed')).toString('utf8'))
const history=await History.open(new MemoryStore(),()=>{throw Error('Original History is required')},
  {bundle:await bytes('desktop/history.bundle'),bundleLimits:{bytes:536870912,values:100000}})
try {
  const control=await Control.open(history,new Bindings([]),new SystemClock(),1)
  const queries=control.queries,positions=new Map<string,{id:string;text:string}>()
  for(const [source,instance] of Object.entries(seed.instances)) {
    const records=new Map(dataset.records.filter((v:{source:string})=>v.source===source).map((v:{id:string;text:string})=>[v.text,v]))
    let after=0
    for(;;) {
      const page=queries.messageReferences(String(instance),after,undefined,32)
      for(const message of page.records) if(message.record.direction==='input'&&message.record.kind==='message') {
        const value=await history.value(message.record.content)
        if(typeof value==='string') {
          const record=records.get(value) as {id:string;text:string}|undefined
          if(record)positions.set(String(instance)+':'+message.position,record)
        }
      }
      if(!page.more)break
      after=page.cursor
    }
  }
  assert.equal(positions.size,result.originalRecords)
  const outcomes=new Map<string,unknown>()
  for(const commit of history.commits)for(const event of commit.events)
    if(isObject(event)&&event.type==='call.completed'&&typeof event.callId==='string'&&typeof event.outcome==='string')
      outcomes.set(event.callId,await history.value(event.outcome))
  const cases=[]
  for(const original of result.results) {
    const evidence=JSON.parse((await bytes('desktop/cases/'+original.id)).toString('utf8'))
    const calls=evidence.calls.calls.map((call:{id:string})=>({...call,outcome:outcomes.get(call.id)}))
    const found=lifeHistoryEvidence(calls,(execution,position,text)=>{
      const record=positions.get(execution+':'+position)
      return record?.text===text?record.id:undefined
    })
    const item=[...largeLifeCases,...selectImplicitLifeCases()].find(v=>v.id===original.id);assert.ok(item)
    cases.push({originalPass:original.pass,...assessLifeAnswer(item,original.answer,found.verified),
      allVerified:found.verified,retrieved:found.retrieved,answer:original.answer,prompt:original.prompt,
      directSearchCalls:calls.filter((v:{name?:string})=>v.name==='machine.history.search').length})
  }
  await writeFile(output,JSON.stringify({originalResult:index.entries.find((v:{name:string})=>v.name==='desktop/result').hash,
    originalVerdictUnchanged:true,originalRecords:positions.size,cases},null,2)+'\n',{flag:'wx',mode:0o600})
  console.log(JSON.stringify({output,cases:cases.map(v=>({id:v.id,originalPass:v.originalPass,regradedPass:v.pass,verified:v.allVerified.length}))}))
} finally {await history.close()}
