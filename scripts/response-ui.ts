import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {uiResponseFixture} from '../tests/fixtures/ui-response.ts'
import {Host} from '../composition/host.ts'

const directory=mkdtempSync(join(tmpdir(),'berry-response-ui-'))
console.log(`Inline response browser witness: ${directory}`)
const f=await uiResponseFixture({paused:true}),executionId=await f.start(),running=f.machine.run(executionId)
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
const host=new Host(f.machine,{token,entry:{...f.entry,conversation:true},executionId,clientOrigin:assets.url,limits:f.limits},f.clock,[f.ui.resource,
  {name:'witness',read:async()=>null,send:async()=>{f.resume();return true},subscribe:async function*(){yield null}}])
try{
  const machine=await host.listen(),configuration=join(directory,'configuration.json')
  writeFileSync(configuration,JSON.stringify({client:assets.url,machine,token,artifacts:directory}),{mode:0o600})
  const child=spawn(process.execPath,['clients/app/scripts/response.mjs',configuration],{stdio:'inherit',timeout:120000})
  const status=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)})
  assert.equal(status,0)
  assert.equal((await running).status,'completed')
  assert.deepEqual((await f.machine.state!.get('user','inline-record')).value,{note:'Direct response saved'})
  assert.equal(f.machine.executions.flatMap(item=>f.machine.inspect(item.id).calls).filter(call=>call.target?.id==="machine.state.write").length,1)
  console.log('PASS: preview before model completion, inert controls, direct response admission, one durable action, inert replay')
}finally{f.resume();await running;await host.close();await f.close();await assets.close()}
