import {access, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {buildComposition} from '../../native/build.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const read = () => session.api.resource('components', session.signal) as Promise<ComponentSnapshot>
  const initial = await read()
  assert.ok(['vault', 'computer', 'browser', 'mcp', 'mail', 'web', 'serper', 'anthropic', 'openrouter'].every(id => initial.selections.some(item => item.id === id)))
  assert.ok(initial.activation.views.some(item => item.owner === 'browser' && item.available))
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  assert.deepEqual(await session.page.getByTestId('settings-tabs').getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['General', 'Components', 'Secrets'])
  await session.page.getByRole('button', {name: 'Secrets', exact: true}).click()
  await session.page.getByRole('button', {name: 'Add credential', exact: true}).click()
  const credential = 'controlled-component-credential-value'
  await session.page.getByLabel('Credential name', {exact: true}).fill('FIXTURE_ROUTER')
  await session.page.getByLabel('Credential value', {exact: true}).fill(credential)
  await session.page.getByLabel('Credential description', {exact: true}).fill('Controlled setup without inference')
  await session.page.getByRole('button', {name: 'Add item to Credential destinations', exact: true}).click()
  await session.page.getByLabel('Credential destinations 1', {exact: true}).fill('model:openrouter')
  await session.page.getByRole('button', {name: 'Store credential', exact: true}).click()
  await session.wait(() => session.api.resource('secrets', session.signal) as Promise<SecretsSnapshot>, value => value.entries.some(entry => entry.name === 'FIXTURE_ROUTER'))
  const custody = join(session.profile, 'machine/machine.sqlite.secrets')
  const protectedKey = JSON.parse(await readFile(join(custody, 'key.sealed'), 'utf8'))
  assert.equal(protectedKey.provider, 'electron-safe-storage-v1')
  await assert.rejects(access(join(custody, 'key')), {code: 'ENOENT'})
  await session.page.getByRole('button', {name: 'Components', exact: true}).click()
  assert.equal(await session.page.getByRole('button', {name: 'API keys & credentials', exact: true}).count(), 0)
  await session.page.getByRole('button', {name: 'Configure openrouter', exact: true}).click()
  const provider = session.page.getByTestId('component-openrouter')
  const setSecret = provider.getByRole('button', {name: 'Set secret', exact: true})
  if (await setSecret.isVisible()) await setSecret.click()
  await provider.getByRole('button', {name: 'FIXTURE_ROUTER', exact: true}).click()
  await provider.getByRole('button', {name: 'Save openrouter settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Confirm component change', exact: true}).click()
  await session.expect(provider.getByText('Changes pending', {exact: true})).toBeVisible()
  await session.page.getByRole('button', {name: 'Apply component changes', exact: true}).click()
  await session.expect(session.page.getByTestId('component-changes-pending')).not.toBeVisible({timeout: 60000})
  await session.attachLocal()
  const configured = await read()
  assert.ok(!JSON.stringify(configured).includes(credential), 'Custody values never appear in component snapshots')
  assert.deepEqual(configured.selections.find(record => record.id === 'openrouter')!.selection!.configuration, {secret: 'FIXTURE_ROUTER'})
  assert.equal(configured.activation.bindings.find(record => record.id === 'openrouter')!.appliedVersion,
    configured.selections.find(record => record.id === 'openrouter')!.version)
  assert.deepEqual((await session.api.info(session.signal)).agents.map(agent => agent.name).sort(), ['agent_builder', 'assistant'])
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Components', exact: true}).click()
  await session.page.getByRole('button', {name: 'Agent access', exact: true}).click()
  await session.page.getByRole('button', {name: 'Allowed: mail', exact: true}).click()
  await session.page.getByRole('button', {name: 'Save agent access', exact: true}).click()
  const revoked = await session.wait(read, value => !value.permissions.selected.permissions.includes('mail'))
  assert.ok(revoked.permissions.applied.permissions.includes('mail'), 'Saving a ceiling does not rewrite already applied grants')
  await session.page.getByRole('button', {name: 'Blocked: mail', exact: true}).click()
  await session.page.getByRole('button', {name: 'Save agent access', exact: true}).click()
  await session.wait(read, value => value.permissions.selected.permissions.includes('mail'))
  await session.page.getByRole('button', {name: 'Back to components', exact: true}).click()
  await session.page.getByRole('button', {name: 'Configure mail', exact: true}).click()
  const configuration = [{id: 'fixture', address: 'fixture@example.com', secret: 'UNUSED_FIXTURE_CUSTODY_NAME'}]
  const mail = session.page.getByTestId('component-mail')
  await mail.getByText('Berry Resend Mail', {exact: true}).waitFor()
  await mail.getByRole('button', {name: 'Add item to mail configuration', exact: true}).click()
  for (const name of ['id', 'address'] as const)
    await mail.getByRole('textbox', {name: 'mail configuration 1 ' + name, exact: true}).fill(configuration[0]![name])
  await mail.getByRole('button', {name: 'Add key', exact: true}).click()
  await mail.getByLabel('Credential name', {exact: true}).fill(configuration[0]!.secret)
  await mail.getByLabel('Credential value', {exact: true}).fill('controlled-mail-custody-value')
  await mail.getByRole('button', {name: 'Store credential', exact: true}).click()
  await mail.getByText('Saved key: ' + configuration[0]!.secret, {exact: true}).waitFor()
  await session.page.getByRole('button', {name: 'Save mail settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Confirm component change', exact: true}).click()
  const selected = await session.wait(read, value => isDeepStrictEqual(value.selections.find(item => item.id === 'mail')?.selection?.configuration, configuration))
  assert.notEqual(selected.selections.find(item => item.id === 'mail')!.version, initial.selections.find(item => item.id === 'mail')!.version)
  assert.equal(selected.activation.bindings.find(item => item.id === 'mail')!.appliedVersion, initial.selections.find(item => item.id === 'mail')!.version)
  await session.evidence.save('pending', Buffer.from(JSON.stringify(selected)), 'application/json')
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
  assert.deepEqual(observed.calls.map(call => call.target?.definition.name), ['mail'], 'The controlled probe performs exactly its one mailbox observation')
  await session.page.getByRole('button', {name: 'Settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Components', exact: true}).click()
  await session.page.getByRole('button', {name: 'Configure mail', exact: true}).click()
  await session.page.getByRole('button', {name: 'Remove component mail', exact: true}).click()
  await session.page.getByRole('button', {name: 'Confirm removal', exact: true}).click()
  await session.page.getByRole('button', {name: 'Confirm component change', exact: true}).click()
  await session.wait(read, value => value.selections.find(item => item.id === 'mail')?.selection === null)
  await session.close(); await session.launch(); await session.attachLocal()
  const removed = await read()
  assert.equal(removed.selections.find(item => item.id === 'mail')!.selection, null)
  assert.ok(!removed.activation.bindings.some(item => item.id === 'mail' && item.status === 'ready'))
  const unavailable = await session.api.invoke(prepared.root, 'addresses', 'component-mail-removed', session.signal)
  const refusal = await session.wait(() => session.api.inspect(unavailable, session.signal), value => value.outcome !== null)
  assert.match(JSON.stringify(refusal.outcome), /resource_unavailable/)
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, observed.outcome)
  await session.evidence.save('reopened', Buffer.from(JSON.stringify(reopened)), 'application/json')
  await session.evidence.save('removed', Buffer.from(JSON.stringify(removed)), 'application/json')
  let inferenceCalls = 0
  for (const instance of await session.api.instances(session.signal)) {
    // This journey deliberately invoked the addresses program above. Its one
    // asserted Mail call is not inference; every other idle instance stays empty.
    if (instance.executionId !== execution && instance.executionId !== unavailable) inferenceCalls += (await session.api.inspect(instance.executionId, session.signal)).calls.length
  }
  assert.equal(inferenceCalls, 0, 'Idle application instances must perform no model work')
  await session.evidence.json('result', {settingsApplied: true, removalRetained: true, originalOutcomeRetained: true,
    permissionSelectionApplied: true, browserViewAvailable: true, credentialsConfigured: true, applyReopened: true, mailbox: 'fixture@example.com', inferenceCalls})
}
