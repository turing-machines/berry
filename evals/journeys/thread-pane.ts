import assert from 'node:assert/strict'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {threadPaneFixture} from '../../tests/fixtures/thread-pane.ts'
import {threadPaneUI} from '../../tests/fixtures/thread-pane-ui.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'

// The packaged client against a controlled machine whose conversations start
// threads and show their cards as the Assistant's thread connection does.
export default async function run(session: DesktopSession) {
  assert.equal(process.platform, 'win32')
  const f = await threadPaneFixture(), peer = await accountService()
  Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-thread-password', name: 'Thread evaluator'})
  const vault = new SecretVault('vault', join(session.profile, 'thread-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Isolated thread vault', vault)
  const access = new ComponentAccess(f.machine, f.clock, 'thread-account')
  const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state,
    stores: () => secrets.snapshot(), credentials: secrets.manage('Thread account', [{name: 'THREAD_ACCOUNT', destination: 'cloud:thread-account'}])},
  {id: 'thread-account', origin: peer.origin, secret: 'THREAD_ACCOUNT'})
  const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, entry: f.entry, executionId: f.home,
    limits: f.limits, clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, f.communication.resource, f.ui.resource])
  try {
    await account.start()
    await account.send({action: 'signin', email: peer.email, password: peer.state.password}, session.signal)
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    const errors: string[] = []
    session.page.on('pageerror', error => errors.push(error.message))
    await threadPaneUI(session.page, session.expect, async () => f.release(), async (name: string) => {
      await session.evidence.save(name, await session.page.screenshot(), 'image/png')
    }, f.ended)
    // Home, its thread with Trip planner and that thread's own with Researcher.
    const sessions = (await f.agents.sessions()).items.length
    assert.deepEqual({sessions, errors}, {sessions: 3, errors: []})
    await session.evidence.save('thread-history.bundle', await f.machine.export(), 'application/json')
    await session.evidence.json('result', {sessions, modelCalls: 0, errors})
  } finally {
    try {await session.capture()} finally {
      await session.close()
      await host.close(); await f.close(); await account.close(); vault.close(); await peer.close()
    }
  }
}
