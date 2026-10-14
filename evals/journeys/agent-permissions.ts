import assert from 'node:assert/strict'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {agentPermissionsFixture} from '../../tests/fixtures/agent-permissions.ts'
import {agentPermissionsUI} from '../../tests/fixtures/agent-permissions-ui.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'

export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const f = await agentPermissionsFixture(undefined, 180000, new packaged.JavaScript(), undefined, 120), peer = await accountService()
  Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-permissions-password', name: 'Permission evaluator'})
  const vault = new SecretVault('vault', join(session.profile, 'permissions-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Isolated permissions vault', vault)
  const access = new ComponentAccess(f.machine, f.clock, 'permissions-account')
  const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
    stores: () => secrets.snapshot(), credentials: secrets.manage('Permission account', [{name: 'PERMISSIONS_ACCOUNT', destination: 'cloud:permissions-account'}])},
  {id: 'permissions-account', origin: peer.origin, secret: 'PERMISSIONS_ACCOUNT'})
  const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, entry: f.entry, executionId: f.id,
    limits: f.limits, clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, f.ui.resource])
  try {
    await account.start()
    await account.send({action: 'signin', email: peer.email, password: peer.state.password}, session.signal)
    f.stage('publish')
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    const errors: string[] = []
    session.page.on('pageerror', error => errors.push(error.message))
    const continuity = await agentPermissionsUI(session.page, session.expect, async operation => {
      if (operation === 'publish') assert.equal(f.requests.length, 1, 'UI retry and reload must not start inference')
      if (operation === 'load' || operation === 'malformed' || operation === 'publish' || operation === 'replace') f.stage(operation)
      else if (operation === 'hold') f.hold()
      else f.release()
    }, async name => {await session.evidence.save(name, await session.page.screenshot({fullPage: true}), 'image/png')})
    const instances = (await f.agents.instances()).items.length
    assert.deepEqual({effects: f.effects, instances, errors}, {effects: ['balance'], instances: 1, errors: []})
    const nested = f.machine.executions.filter(execution => execution.target.definition.name === 'call_provider')
    assert.ok(nested.some(execution => execution.parentCallId && execution.calls.some(call => call.target?.id === 'higgsfield.mcp' && call.dispatched)),
      'A user grant reaches the undeclared provider two calls inside the workflow')
    assert.match(JSON.stringify(f.requests[2].messages), /Keep my NOCTURNE website/)
    await session.evidence.json('result', {effects: f.effects, instances, errors, provider: 'controlled', requests: f.requests.length, continuity,
      nestedCalls: nested.map(execution => ({id: execution.id, parentCallId: execution.parentCallId, permissions: execution.permissions})),
      settings: await f.agents.settings(f.id)})
  } finally {
    try {await session.evidence.save('permission-history.bundle', await f.machine.export(), 'application/json'); await session.capture()}
    finally {await session.close(); f.release(); await host.close(); await f.close(); await account.close(); vault.close(); await peer.close()}
  }
}
