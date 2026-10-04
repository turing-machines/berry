import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import {buildComposition} from '../../native/build.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const read = () => session.api.resource('components', session.signal) as Promise<ComponentSnapshot>
  const initial = await read()
  assert.ok(['computer', 'browser', 'mcp', 'mail', 'web', 'anthropic', 'openrouter'].every(id => initial.selections.some(item => item.id === id)))
  assert.ok(initial.activation.views.some(item => item.owner === 'browser' && item.available))
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Allowed: mail', exact: true}).click()
  await session.page.getByRole('button', {name: 'Save agent access', exact: true}).click()
  const revoked = await session.wait(read, value => !value.permissions.selected.permissions.includes('mail'))
  assert.ok(revoked.permissions.applied.permissions.includes('mail'), 'Saving a ceiling does not rewrite already applied grants')
  await session.page.getByRole('button', {name: 'Blocked: mail', exact: true}).click()
  await session.page.getByRole('button', {name: 'Save agent access', exact: true}).click()
  await session.wait(read, value => value.permissions.selected.permissions.includes('mail'))
  const configuration = [{id: 'fixture', provider: 'resend', address: 'fixture@example.com', secret: 'UNUSED_FIXTURE_CUSTODY_NAME'}]
  await session.page.getByRole('textbox', {name: 'mail configuration', exact: true}).fill(JSON.stringify(configuration))
  await session.page.getByRole('button', {name: 'Save mail settings', exact: true}).click()
  const selected = await session.wait(read, value => JSON.stringify(value.selections.find(item => item.id === 'mail')?.selection?.configuration) === JSON.stringify(configuration))
  assert.notEqual(selected.selections.find(item => item.id === 'mail')!.version, initial.selections.find(item => item.id === 'mail')!.version)
  assert.equal(selected.activation.bindings.find(item => item.id === 'mail')!.appliedVersion, initial.selections.find(item => item.id === 'mail')!.version)
  await session.evidence.json('pending', selected)
  await session.close(); await session.launch(); await session.attachLocal()
  const reopened = await read()
  assert.deepEqual(reopened.permissions.applied, reopened.permissions.selected)
  assert.deepEqual(reopened.selections.find(item => item.id === 'mail')!.selection!.configuration, configuration)
  const source = '---\nname: addresses\ndescription: Inspect configured mailbox identities without network access\nlanguage: javascript\ntools: [mail]\n---\nexport default (_, tools) => tools.mail({action: "addresses"})'
  const content = await session.api.admit(buildComposition([{path: 'addresses.md', content: source}], 'addresses', [], ['mail']), session.signal)
  const prepared = await session.api.prepare(content, ['mail'], session.signal)
  const execution = await session.api.invoke(prepared.root, 'addresses', 'component-mail-addresses', session.signal)
  const observed = await session.wait(() => session.api.inspect(execution, session.signal), value => value.outcome !== null)
  assert.deepEqual(observed.outcome, {status: 'completed', content: {mailboxes: [{id: 'fixture', address: 'fixture@example.com'}]}})
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Remove component mail', exact: true}).click()
  await session.wait(read, value => value.selections.find(item => item.id === 'mail')?.selection === null)
  await session.close(); await session.launch(); await session.attachLocal()
  const removed = await read(), targets = await session.api.targets(session.signal)
  assert.equal(removed.selections.find(item => item.id === 'mail')!.selection, null)
  assert.ok(!targets.some(item => item.id === 'mail'))
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, observed.outcome)
  await session.evidence.json('reopened', reopened)
  await session.evidence.json('removed', removed)
  let inferenceCalls = 0
  for (const instance of await session.api.instances(session.signal)) inferenceCalls += (await session.api.inspect(instance.executionId, session.signal)).calls.length
  assert.equal(inferenceCalls, 0, 'Idle application instances must perform no model work')
  await session.evidence.json('result', {settingsApplied: true, removalRetained: true, originalOutcomeRetained: true,
    permissionSelectionApplied: true, browserViewAvailable: true, mailbox: 'fixture@example.com', inferenceCalls})
}
