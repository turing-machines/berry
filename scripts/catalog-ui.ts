import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {uiCatalogFixture} from '../tests/fixtures/ui-catalog.ts'
import {Host} from '../composition/host.ts'

const directory=mkdtempSync(join(tmpdir(),'berry-catalog-ui-'))
console.log(`Installed catalog browser witness: ${directory}`)
const fixture=await uiCatalogFixture(),published=await fixture.publish()
assert.equal(published.outcome.status,'completed',JSON.stringify(published.outcome))
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
const host=new Host(fixture.machine,{token,entry:fixture.entry,executionId:published.executionId,clientOrigin:assets.url,
  limits:{calls:16,steps:48,concurrency:1,timeout:30000}},fixture.clock,[fixture.ui.resource])
try{
  const machine=await host.listen(),configuration=join(directory,'configuration.json')
  writeFileSync(configuration,JSON.stringify({client:assets.url,machine,token,artifacts:directory}),{mode:0o600})
  const child=spawn(process.execPath,['clients/app/scripts/catalog.mjs',configuration],{stdio:'inherit',timeout:120000})
  const status=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)})
  assert.equal(status,0)
  const record=await fixture.machine.state!.get('user','catalog-record')
  assert.ok(record.version>0)
  assert.equal(fixture.machine.executions.flatMap(execution=>fixture.machine.inspect(execution.id).calls).filter(call=>call.target?.definition.name==="machine.state.write").length,1,'Lost acknowledgement and restart do not repeat the effect')
  assert.deepEqual(record.value,{note:'one retained event'})
  assert.equal(fixture.machine.installations.length,0)
  assert.equal(fixture.machine.executions.length,2)
  console.log('PASS: installed shadcn form, tabs and table; local edits create no work; exact action retry and durable draft; no agent build/install')
}finally{await host.close();await fixture.close();await assets.close()}
