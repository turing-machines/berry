import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {a2uiFixture,messages} from '../tests/fixtures/a2ui.ts'
import {clientMessage} from '../adapters/a2ui/protocol.ts'
import {Host} from '../composition/host.ts'

const directory=mkdtempSync(join(tmpdir(),'berry-a2ui-ui-'))
console.log(`A2UI browser witness: ${directory}`)
const fixture=await a2uiFixture([...messages,
  {version:'v0.9.1',updateComponents:{surfaceId:'notes',capabilities:[
    {id:'form',component:'Column',children:['title','note','confirm','choice','tags','save','hostile']},
    {id:'choice',component:'ChoicePicker',variant:'mutuallyExclusive',value:{path:'/choice'},options:[{label:'Short',value:'short'},{label:'Detailed',value:'detailed'}]},
    {id:'tags',component:'ChoicePicker',variant:'multipleSelection',value:{path:'/tags'},options:[{label:'Work',value:'work'},{label:'Home',value:'home'}]},
    {id:'save',component:'Button',child:'save-label',action:{event:{name:'save',context:{note:{path:'/note'},confirmed:{path:'/confirmed'},choice:{path:'/choice'},tags:{path:'/tags'}}}}}]}},
  {version:'v0.9.1',updateDataModel:{surfaceId:'notes',path:'/choice',value:[]}},
  {version:'v0.9.1',updateDataModel:{surfaceId:'notes',path:'/tags',value:[]}},
]), published=await fixture.publish()
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
const host=new Host(fixture.machine,{token,entry:fixture.entry,executionId:published.executionId,clientOrigin:assets.url,
  limits:{calls:16,steps:48,concurrency:1,timeout:30000}},fixture.clock,[fixture.ui.resource])
try{
  const machine=await host.listen(),configuration=join(directory,'configuration.json')
  writeFileSync(configuration,JSON.stringify({client:assets.url,machine,token,artifacts:directory}),{mode:0o600})
  const child=spawn(process.execPath,['clients/app/scripts/a2ui.mjs',configuration],{stdio:'inherit',timeout:120000})
  const status=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)})
  assert.equal(status,0)
  const records=(await fixture.machine.state!.get('user','ui-notes')).value as any[]
  assert.equal(records.length,1,'Lost acknowledgement and restart must not repeat the effect')
  const validate=clientMessage()
  assert.equal(validate(records[0].message),true,JSON.stringify(validate.errors))
  assert.deepEqual(records[0].message.action.context,{note:'one retained event',confirmed:true,choice:['detailed'],tags:['work','home']})
  assert.deepEqual(records[0].metadata,{a2uiClientDataModel:{surfaces:{notes:{note:'one retained event',confirmed:true,choice:['detailed'],tags:['work','home']}}}})
  assert.equal(fixture.machine.executions.length,2,'Only publisher and one action; no rendering inference')
  console.log('PASS: packaged A2UI → isolated browser → exact retained event → native handler → durable State; browser restart retry; drafts; hostile text inert')
}finally{await host.close();await fixture.close();await assets.close()}
