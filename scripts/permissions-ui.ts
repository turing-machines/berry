import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {guardWorkload} from './workload.ts'
import {agentPermissionsFixture} from '../tests/fixtures/agent-permissions.ts'
import {Host} from '../composition/host.ts'
import {CloudAccount} from '../composition/cloud-account.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {accountService} from '../evals/fixtures/account-service.ts'

await guardWorkload()
const directory = mkdtempSync(join(tmpdir(), 'berry-permissions-ui-'))
console.log(`Permission UI evidence: ${directory}`)
const f = await agentPermissionsFixture(undefined, 180000, undefined, undefined, 120), peer = await accountService()
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-permissions-password', name: 'Permission evaluator'})
const vault = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
secrets.admit('vault', 'Isolated permissions vault', vault)
const access = new ComponentAccess(f.machine, f.clock, 'permissions-account')
const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
  stores: () => secrets.snapshot(), credentials: secrets.manage('Permission account', [{name: 'PERMISSIONS_ACCOUNT', destination: 'cloud:permissions-account'}])},
{id: 'permissions-account', origin: peer.origin, secret: 'PERMISSIONS_ACCOUNT'})
await account.start()
await account.send({action: 'signin', email: peer.email, password: peer.state.password}, AbortSignal.timeout(10000))
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0), token = randomBytes(32).toString('hex')
const host = new Host(f.machine, {token, entry: f.entry, executionId: f.id, limits: f.limits, clientOrigin: assets.url}, f.clock, [account, f.ui.resource])
try {
  f.stage('publish')
  const machine = await host.listen(), file = join(directory, 'configuration.json')
  writeFileSync(file, JSON.stringify({machine, token, client: assets.url, artifacts: directory}), {mode: 0o600})
  const child = spawn(process.execPath, ['clients/app/scripts/permissions.mjs', file], {stdio: ['ignore', 'inherit', 'inherit', 'ipc'], timeout: 120000})
  child.on('message', message => {
    const operation = (message as {operation: string}).operation
    if (operation === 'publish') assert.equal(f.requests.length, 1, 'UI retry and reload must not start inference')
    if (operation === 'load' || operation === 'malformed' || operation === 'publish' || operation === 'replace') f.stage(operation)
    else if (operation === 'hold') f.hold()
    else if (operation === 'release') f.release()
    child.send({done: operation})
  })
  const code = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(code, 0)
  assert.deepEqual(f.effects, ['balance'])
  assert.equal((await f.agents.instances()).items.length, 1)
  assert.equal(f.machine.selections.length, 1)
  assert.match(JSON.stringify(f.requests[2].messages), /Keep my NOCTURNE website/)
  writeFileSync(join(directory, 'verified.json'), JSON.stringify({at: new Date().toISOString(), effects: f.effects,
    instances: (await f.agents.instances()).items, requests: f.requests.length, settings: await f.agents.settings(f.id)}, null, 2))
  console.log('PASS: inline user permission choice, immediate grant, pending revoke, reload, preserved context and one external fixture effect')
} finally {
  writeFileSync(join(directory, 'history.bundle'), await f.machine.export())
  writeFileSync(join(directory, 'requests.json'), JSON.stringify(f.requests))
  f.release(); await host.close(); await f.close(); await assets.close(); await account.close(); vault.close(); await peer.close()
}
