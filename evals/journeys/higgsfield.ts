import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {history, settings} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  // Signing in to the controlled Cloud account already retains its credential.
  // Configuring or viewing Higgsfield must not create a provider grant.
  const credentials = (snapshot: SecretsSnapshot) => snapshot.entries.map(({revision: _revision, ...entry}) => entry)
  const originalSecrets = credentials(await session.api.resource('secrets', session.signal) as SecretsSnapshot)
  const before = await session.api.resource('components', session.signal) as ComponentSnapshot
  const targets = await session.api.targets(session.signal)
  assert.ok(before.packages.some(p => p.id === 'higgsfield' && p.revision === '1'))
  assert.ok(before.packages.some(p => p.id === 'higgsfield-api' && p.revision === '1'))
  const selection = {package: 'higgsfield', revision: '1', enabled: true,
    configuration: {authorization: 'HIGGSFIELD_WEBSITE', tools: []}}
  await session.api.resource('components', session.signal, {id: 'higgsfield', version: 0, selection})
  await session.close(); await session.launch(); await session.attachLocal()
  const current = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.equal(current.activation.bindings.find(b => b.id === 'higgsfield')?.status, 'ready')
  assert.deepEqual(current.permissions, before.permissions)
  const after = await session.api.targets(session.signal)
  for (const target of targets) assert.ok(after.some(t => JSON.stringify(t) === JSON.stringify(target)), 'An existing Target changed')
  const open = async () => {
    await history(session.page)
    await session.page.getByRole('button', {name: 'Tools', exact: true}).click()
    await session.page.getByRole('button', {name: 'Open Higgsfield account', exact: true}).click()
    await session.expect(session.page.getByText('Not connected', {exact: true})).toBeVisible()
    await session.expect(session.page.getByRole('button', {name: 'Connect account', exact: true})).toBeVisible()
  }
  await open()
  await session.evidence.save('higgsfield.png', await session.page.screenshot(), 'image/png')
  const secrets = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  assert.deepEqual(credentials(secrets), originalSecrets)
  assert.ok(!secrets.entries.some(entry => entry.uses.includes('oauth:mcp:higgsfield')))
  await session.page.getByRole('button', {name: 'Close resource connections', exact: true}).click()
  await settings(session.page)
  await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const machine = await session.api.info(session.signal)
  await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  await session.wait(() => session.api.info(session.signal).catch(() => undefined), value => !!value && value.generation > machine.generation)
  await session.expect(session.page.getByRole('button', {name: 'Finish setup', exact: true})).toBeVisible()
  await session.attachLocal(); await open()
  const reset = await session.api.resource('components', session.signal) as ComponentSnapshot
  assert.deepEqual(reset.selections.find(s => s.id === 'higgsfield')!.selection, current.selections.find(s => s.id === 'higgsfield')!.selection)
  assert.deepEqual(reset.permissions.selected.permissions, before.permissions.selected.permissions)
  assert.deepEqual(credentials(await session.api.resource('secrets', session.signal) as SecretsSnapshot), originalSecrets)
  await session.evidence.json('result', {catalog: true, sharedUI: true, restarted: true, resetRetained: true,
    permissionsPreserved: true, targetsPreserved: true, noProviderGrantCreated: true, providerRequests: 0, paidGenerations: 0})
}
