import assert from 'node:assert/strict'
import {join,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {agentWorkspaceFixture} from '../../tests/fixtures/agent-workspace.ts'
import {agentWorkspaceUI} from '../../tests/fixtures/agent-workspace-ui.ts'
import {genUIWorkFixture} from '../../tests/fixtures/gen-ui-work.ts'
import {genUIWorkUI} from '../../tests/fixtures/gen-ui-work-ui.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'

export default async function run(session: DesktopSession) {
  return runWorkspace(session, false)
}

export async function runWorkspace(session: DesktopSession, children: boolean) {
  assert.equal(process.platform, 'win32')
  // Exercise the packaged worker and its native dependencies. A Windows worker
  // cannot follow the Unix package links in an isolated source snapshot.
  const packaged=children ? await import(pathToFileURL(join(dirname(process.execPath),'../host/adapters/code/javascript.ts')).href) : undefined
  const f = children ? await genUIWorkFixture(180000,false,undefined,undefined,new packaged.JavaScript()) : await agentWorkspaceFixture(), peer = await accountService()
  Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-workspace-password', name: 'Workspace evaluator'})
  const vault = new SecretVault('vault', join(session.profile, 'workspace-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Isolated workspace vault', vault)
  const access = new ComponentAccess(f.machine, f.clock, 'workspace-account')
  const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
    stores: () => secrets.snapshot(), credentials: secrets.manage('Workspace account', [{name: 'WORKSPACE_ACCOUNT', destination: 'cloud:workspace-account'}])},
  {id: 'workspace-account', origin: peer.origin, secret: 'WORKSPACE_ACCOUNT'})
  const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, entry: f.entry, executionId: 'home' in f ? f.home : f.id,
    limits: f.limits, clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, ...('communication' in f ? [f.communication.resource] : []), f.ui.resource])
  try {
    await account.start()
    await account.send({action: 'signin', email: peer.email, password: peer.state.password}, session.signal)
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    const errors: string[] = []
    session.page.on('pageerror', error => errors.push(error.message))
    await session.page.setViewportSize({width: 1180, height: 900})
    if (!children) await session.app.evaluate(({shell}) => {
      const opened: string[] = []
      Object.assign(globalThis, {workspaceExternalLinks: opened})
      shell.openExternal = async (url: string) => {opened.push(url)}
    })
    await (children ? genUIWorkUI : agentWorkspaceUI)(session.page, session.expect, async () => f.release(), async (name: string) => {
      await session.evidence.save(name, await session.page.screenshot({fullPage: true}), 'image/png')
    }, async () => {
      const opened = () => session.app.evaluate(() => (globalThis as unknown as {workspaceExternalLinks: string[]}).workspaceExternalLinks)
      assert.deepEqual(await opened(), [])
      const windows = session.app.windows().length
      await session.page.getByRole('link', {name: 'Provider page', exact: true}).click()
      await session.expect.poll(opened).toEqual(['https://example.test/original-job'])
      assert.equal(session.app.windows().length, windows)
    })
    if(!children) assert.equal((await f.ui.surfaces.list()).length,1,'Files use the common gallery; only the work reference publishes UI')
    const instances = (await f.agents.instances()).items.length
    const counts = 'counts' in f ? f.counts() : {starts: f.starts(), notices: 0}
    assert.deepEqual({...counts, instances, errors}, children ? {starts: 2, notices: 0, instances: 1, errors: []} : {starts: 1, notices: 1, instances: 2, errors: []})
    await session.evidence.save('workspace-history.bundle', await f.machine.export(), 'application/json')
    await session.evidence.json('result', {...counts, instances, modelCalls: 0, errors})
  } finally {
    try {await session.capture()} finally {
      await session.close()
      f.release(); await host.close(); await f.close(); await account.close(); vault.close(); await peer.close()
    }
  }
}
