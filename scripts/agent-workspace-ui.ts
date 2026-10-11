import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {guardWorkload} from './workload.ts'
import {agentWorkspaceFixture} from '../tests/fixtures/agent-workspace.ts'
import {genUIWorkFixture} from '../tests/fixtures/gen-ui-work.ts'
import {Host} from '../composition/host.ts'
import {CloudAccount} from '../composition/cloud-account.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {accountService} from '../evals/fixtures/account-service.ts'

await guardWorkload()
const directory = mkdtempSync(join(tmpdir(), 'berry-agent-workspace-'))
console.log(`Agent workspace UI evidence: ${directory}`)
const children=process.argv.includes('--children')
const f = children ? await genUIWorkFixture(180000) : await agentWorkspaceFixture(), peer = await accountService()
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-workspace-password', name: 'Workspace evaluator'})
const vault = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
secrets.admit('vault', 'Isolated workspace vault', vault)
const access = new ComponentAccess(f.machine, f.clock, 'workspace-account')
const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
  stores: () => secrets.snapshot(), credentials: secrets.manage('Workspace account', [{name: 'WORKSPACE_ACCOUNT', destination: 'cloud:workspace-account'}])},
{id: 'workspace-account', origin: peer.origin, secret: 'WORKSPACE_ACCOUNT'})
await account.start()
await account.send({action: 'signin', email: peer.email, password: peer.state.password}, AbortSignal.timeout(10000))
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0), token = randomBytes(32).toString('hex')
const host = new Host(f.machine, {token, entry: f.entry, executionId: 'id' in f?f.id:f.home, limits: f.limits, clientOrigin: assets.url}, f.clock,
  [account, ...('communication' in f?[f.communication.resource]:[]), f.ui.resource])
try {
  const machine = await host.listen(), file = join(directory, 'configuration.json')
  writeFileSync(file, JSON.stringify({machine, token, client: assets.url, artifacts: directory,children}), {mode: 0o600})
  const child = spawn(process.execPath, ['clients/app/scripts/agent-workspace.mjs', file], {stdio: ['ignore', 'inherit', 'inherit', 'ipc'], timeout: 120000})
  child.on('message', message => {if (message === 'finish-work') f.release()})
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(code, 0)
  if('counts' in f){
    assert.equal(f.counts().starts, 1, 'Opening, switching and reloading never starts replacement work')
    assert.equal(f.counts().notices, 1, 'Only settled work wakes the coordinator')
    assert.equal((await f.agents.instances()).items.length, 2)
  }else assert.equal(f.starts(),2,'Opening either child workspace never repeats work')
  writeFileSync(join(directory, 'verified.json'), JSON.stringify({at: new Date().toISOString(), ...('counts' in f?f.counts():{starts:f.starts()}),
    instances: (await f.agents.instances()).items, modelCalls: 0}, null, 2))
  console.log('PASS: admitted work chips, main/dock parity, independent drafts, reload, narrow layout, files and one settled reply')
} finally {
  writeFileSync(join(directory, 'history.bundle'), await f.machine.export())
  f.release(); await host.close(); await f.close(); await assets.close(); await account.close(); vault.close(); await peer.close()
}
