import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {inlineUIFixture} from '../tests/fixtures/inline-ui.ts'
import {Host} from '../composition/host.ts'

const directory=mkdtempSync(join(tmpdir(),'berry-inline-ui-'))
console.log(`Inline conversation UI witness: ${directory}`)
const f=await inlineUIFixture()
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
const host=new Host(f.machine,{token,entry:f.entry,executionId:f.executionId,clientOrigin:assets.url,limits:f.limits},f.clock,[f.ui.resource])
try {
  const machine=await host.listen(),configuration=join(directory,'configuration.json')
  writeFileSync(configuration,JSON.stringify({client:assets.url,machine,token,artifacts:directory}),{mode:0o600})
  const child=spawn(process.execPath,['clients/app/scripts/inline-ui.mjs',configuration],{stdio:'inherit',timeout:120000})
  assert.equal(await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}),0)
  assert.deepEqual((await f.machine.state!.get('user','inline-notes')).value,['Saved inline'])
  assert.equal((await f.ui.surfaces.list()).length,1)
  assert.equal(f.machine.installations.length,1,'Only the initial conversation agent is prepared; UI adds no composition')
  console.log('PASS: native conversation -> nested code -> direct UI in message -> granted Tool -> durable State; inert history; adaptive height; no duplicate action')
} finally {await host.close();await f.close();await assets.close()}
