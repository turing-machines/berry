import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {inputFixture} from '../tests/fixtures/ui-input.ts'
import {Host} from '../composition/host.ts'
import {CloudAccount} from '../composition/cloud-account.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {accountService} from '../evals/fixtures/account-service.ts'

const directory=mkdtempSync(join(tmpdir(),'berry-input-ui-')),fixture=await inputFixture()
console.log(`Structured input acceptance: ${directory}`)
const published=await fixture.ask()
const {serveAssets}=await import(new URL('../clients/desktop/assets.mjs',import.meta.url).href)
const assets=await serveAssets(resolve('clients/app/dist'),0),token=randomBytes(32).toString('hex')
// Exercise the ordinary account gate with an isolated account service. A bare
// machine without an account no longer admits the application workspace.
const peer = await accountService(), vault = new SecretVault('vault', join(directory, 'vault'))
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-input-password', name: 'Input evaluator'})
const access = new ComponentAccess(fixture.machine, fixture.clock, 'input-account')
const secrets = new Secrets(fixture.machine.state!, vault.storeIdentity)
secrets.admit('vault', 'Input evaluation vault', vault)
const account = new CloudAccount({clock: fixture.clock, machineId: fixture.machine.id, state: access.state, content: access.content,
  stores: () => secrets.snapshot(), credentials: secrets.manage('Input account', [{name: 'INPUT_ACCOUNT', destination: 'cloud:input-account'}])},
  {id: 'input-account', origin: peer.origin, secret: 'INPUT_ACCOUNT'})
await account.start()
await account.send({action: 'signin', email: peer.email, password: peer.state.password}, AbortSignal.timeout(15000))
const host=new Host(fixture.machine,{token,entry:fixture.entry,executionId:published.id,clientOrigin:assets.url,
  limits:{calls:16,steps:48,concurrency:2,timeout:60000}},fixture.clock,[fixture.ui.resource,account])
try {
  const machine=await host.listen(),configuration=join(directory,'configuration.json')
  writeFileSync(configuration,JSON.stringify({client:assets.url,machine,token,artifacts:directory}),{mode:0o600})
  const child=spawn(process.execPath,['clients/app/scripts/input.mjs',configuration],{stdio:'inherit',timeout:120000})
  assert.equal(await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}),0)
  const next=fixture.machine.executions.filter(item=>item.previousExecutionId===published.id)
  assert.equal(next.length,1)
  const messages=(await fixture.machine.read(next[0]!.id)).records.filter(item=>item.direction==='input')
  assert.equal(messages.length,1)
  assert.equal(fixture.machine.installations.length,0)
  writeFileSync(join(directory,'report.json'),JSON.stringify({passed:true,continuations:next.length,answers:messages.length,installations:0},null,2))
  console.log('PASS: native choices → lost acknowledgement → same-instance continuation → retained answer after browser restart; no iframe, build or installation')
}finally{await host.close();await fixture.close();await assets.close();await account.close();vault.close();await peer.close()}
