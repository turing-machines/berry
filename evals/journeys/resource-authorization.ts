import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {settings, history} from '../../tests/fixtures/client-navigation.ts'
import {oauthFixture} from '../fixtures/oauth.ts'
import {systemBrowser} from '../fixtures/system-browser.ts'

export default async function run(session: DesktopSession, options: {observe?: (phase: string) => Promise<void>} = {}) {
  const peer = await oauthFixture(undefined, true)
  let browser: Awaited<ReturnType<typeof systemBrowser>> | undefined
  try {
    await session.connectLocal()
    assert.equal(await session.page.evaluate(() => typeof (window as unknown as {berry: {openExternal?: unknown}}).berry.openExternal), 'function')
    for (const url of ['file:///C:/Windows', 'javascript:alert(1)', 'https://user:secret@example.invalid']) {
      const refused = await session.page.evaluate(async url => {
        try {await (window as unknown as {berry: {openExternal(url: string): Promise<void>}}).berry.openExternal(url); return false} catch {return true}
      }, url)
      assert.equal(refused, true, 'External navigation must not open local files, scripts or credential-bearing URLs')
    }
    const initial = await session.api.resource('components', session.signal) as ComponentSnapshot
    const previous = initial.selections.find(item => item.id === 'mcp')!
    const descriptor = previous.selection!.package
    assert.equal(descriptor.id, 'mcp')
    const selected = {package: descriptor.id, revision: descriptor.revision, enabled: true, configuration: {servers: [{id: 'resource', transport: 'http',
      url: peer.origin + '/mcp', tools: [], authorization: {secret: 'RESOURCE_OAUTH', issuer: peer.origin, scopes: ['read']}}]}}
    await session.api.resource('components', session.signal, {id: 'mcp', version: previous.version, selection: selected})
    await session.close(); await session.launch(); await session.attachLocal()
    const snapshot = await session.api.resource('components', session.signal) as ComponentSnapshot
    assert.deepEqual(snapshot.permissions, initial.permissions)
    const view = snapshot.activation.views.find(item => item.profile === 'oauth-connections-v1')!
    assert.ok(view.available)
    const open = async () => {
      await history(session.page)
      await session.page.getByRole('button', {name: 'Tools', exact: true}).click()
      await session.page.getByRole('button', {name: 'Open Resource connections', exact: true}).click()
    }
    const observe = async (phase: string) => {if (options.observe) {await options.observe(phase); await open()}}
    await open()
    await session.expect(session.page.getByText('Not connected', {exact: true})).toBeVisible()
    await observe('before')
    // Initialize the trial's fresh Chrome profile before testing the external
    // handoff. The user's browser profile is outside this witness.
    browser = await systemBrowser(session.profile, peer.origin + '/browser-ready')
    await session.wait(async () => peer.browserReady, ready => ready)
    assert.deepEqual(peer.counts(), {exchanges: 0, registrations: 0})
    await session.page.getByRole('button', {name: 'Connect account', exact: true}).click()
    await session.expect(session.page.getByRole('button', {name: 'Continue in browser', exact: true})).toBeVisible()
    await session.page.getByRole('button', {name: 'Continue in browser', exact: true}).click()
    await session.expect(session.page.getByText('Connected', {exact: true})).toBeVisible({timeout: 60000})
    assert.ok(peer.discoveryRequests.includes('/resource-metadata'), 'The installed OAuth owner follows header-only resource metadata')
    assert.ok(peer.discoveryRequests.every(path => !path.startsWith('/.well-known/')))
    await observe('connected')
    assert.equal(peer.browsers.length, 1)
    assert.match(peer.browsers[0]!, /Mozilla\//)
    assert.ok(!peer.browsers[0]!.includes('Electron/'))
    await session.evidence.json('system-browser', {executable: browser.executable, browser: peer.browsers[0], profile: 'isolated; initialized before the OS handoff'})
    const before = await session.api.resource('secrets', session.signal) as SecretsSnapshot
    const credential = before.entries.find(entry => entry.id === 'RESOURCE_OAUTH')!
    assert.ok(credential.available)
    await session.evidence.save('connected.png', await session.page.screenshot(), 'image/png')
    await session.close(); await session.launch(); await session.attachLocal(); await open()
    await session.expect(session.page.getByText('Connected', {exact: true})).toBeVisible()
    await observe('restarted')
    assert.deepEqual(peer.counts(), {exchanges: 1, registrations: 1})
    await settings(session.page)
    await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
    await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
    const info = await session.api.info(session.signal)
    await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
    await session.wait(() => session.api.info(session.signal).catch(() => undefined), value => !!value && value.generation > info.generation)
    // Backend generation precedes the client's reset navigation. Wait for its
    // fresh Home before opening the resource view, rather than observing the
    // old mounted document while the client is still replacing the machine.
    await session.expect(session.page.getByRole('button', {name: 'Finish setup', exact: true})).toBeVisible()
    await session.attachLocal(); await open()
    await session.expect(session.page.getByText('Connected', {exact: true})).toBeVisible()
    await observe('reset')
    const restored = await session.api.resource('components', session.signal) as ComponentSnapshot
    assert.deepEqual(restored.selections.find(item => item.id === 'mcp')!.selection, snapshot.selections.find(item => item.id === 'mcp')!.selection)
    const custody = await session.api.resource('secrets', session.signal) as SecretsSnapshot
    assert.equal(custody.entries.find(item => item.id === credential.id)!.item, credential.item)
    const chunks = await Array.fromAsync(session.api.export(undefined, session.signal)), exported = Buffer.concat(chunks).toString()
    assert.ok(peer.tokens.every(token => !exported.includes(token)))
    await session.page.getByRole('button', {name: 'Disconnect', exact: true}).click()
    await session.expect(session.page.getByText('Not connected', {exact: true})).toBeVisible()
    await observe('disconnected')
    assert.deepEqual(peer.counts(), {exchanges: 1, registrations: 1})
    await session.evidence.json('result', {connected: true, restarted: true, resetRetained: true, disconnected: true,
      secretsExcluded: true, permissionsUnchanged: true, ...peer.counts(), browsers: peer.browsers, handoff: 'desktop-system-browser'})
  } finally {
    await session.evidence.json('oauth-peer', {...peer.counts(), browsers: peer.browsers})
    await browser?.close()
    await peer.close()
  }
}
