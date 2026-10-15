import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import {websiteConversation} from '../../tests/fixtures/website-conversation.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'

export default async function run(session: DesktopSession) {
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const f = await websiteConversation(undefined, 180000, new packaged.JavaScript())
  const peer = await accountService(), password = 'controlled-state-restart-password'
  Object.assign(peer.state, {registered: true, verified: true, password, name: 'State restart evaluator'})
  const vault = new SecretVault('vault', join(session.profile, 'state-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'State restart fixture vault', vault)
  const access = new ComponentAccess(f.machine, f.clock, 'state-account')
  const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
    stores: () => secrets.snapshot(), credentials: secrets.manage('State restart account', [{name: 'STATE_ACCOUNT', destination: 'cloud:state-account'}])},
  {id: 'state-account', origin: peer.origin, secret: 'STATE_ACCOUNT'})
  const token = randomBytes(32).toString('hex')
  const host = new Host(f.machine, {token, entry: f.entry, executionId: f.id, limits: f.limits,
    clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, f.ui.resource])
  try {
    await account.start()
    await account.send({action: 'signin', email: peer.email, password}, session.signal)
    const url = await host.listen()
    const update = (body: object) => fetch(url + '/instances/' + encodeURIComponent(f.id) + '/update', {
      method: 'POST', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: JSON.stringify(body), signal: session.signal})
    await session.connectRemote({url, token, sameHost: true})
    await f.agents.sendInput(f.id, {id: 'original', content: 'Remember my NOCTURNE website'}, {...f.limits, deadline: f.clock.now() + f.limits.timeout})
    await session.expect(session.page.getByText('Remembered the NOCTURNE website.', {exact: true})).toBeVisible()
    await session.expect.poll(() => f.machine.inspect(f.machine.queries.latest(f.id)).status).toBe('idle')
    const previous = await f.machine.details(f.machine.queries.latest(f.id))
    const preparation = f.machine.selections.find(item => item.id === 'builder')!.preparation!
    const requests = f.requests.length, generation = f.machine.generation
    const input = {executionId: previous.id, preparation, resetState: true}
    const reviewed = await update({...input, dryRun: true})
    assert.equal(reviewed.status, 200)
    const review = await reviewed.json() as {review: string}
    assert.equal((await update({...input, resetState: undefined, review: review.review})).status, 409)
    const accepted = await update({...input, review: review.review})
    assert.equal(accepted.status, 200)
    const next = await accepted.json() as {executionId: string}
    assert.deepEqual(await (await update({...input, review: review.review})).json(), next)
    assert.equal(f.requests.length, requests, 'Restarting saved state dispatches no inference')
    assert.equal(f.machine.inspect(next.executionId).resetState, true)
    assert.equal(f.machine.generation, generation)
    const original = await f.machine.details(previous.id)
    for (const key of ['state', 'ports', 'calls'] as const) assert.deepEqual(original[key], previous[key])
    await session.page.reload()
    await session.expect(session.page.getByText('Remembered the NOCTURNE website.', {exact: true})).toBeVisible()
    await session.expect(session.page.getByText('Remember my NOCTURNE website', {exact: true})).toBeVisible()
    await f.agents.sendInput(f.id, {id: 'fresh', content: 'Start a fresh task'}, {...f.limits, deadline: f.clock.now() + f.limits.timeout})
    await session.expect.poll(() => f.requests.length).toBe(requests + 1)
    await session.expect.poll(() => f.machine.inspect(f.machine.queries.latest(f.id)).status).toBe('idle')
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1).messages), /Remember my NOCTURNE website|Remembered the NOCTURNE website\./)
    await session.evidence.save('retained-history.png', await session.page.screenshot({fullPage: true}), 'image/png')
    await session.evidence.json('result', {retainedHistory: true, freshState: true, noReplay: f.effects.length === 0,
      sameInstance: f.machine.queries.first(next.executionId) === f.id, sameGeneration: f.machine.generation === generation})
  } finally {
    try {await session.capture()}
    finally {await session.close(); await host.close(); await f.close(); await account.close(); vault.close(); await peer.close()}
  }
}
