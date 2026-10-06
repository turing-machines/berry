import assert from 'node:assert/strict'
import {join} from 'node:path'
import {settings} from '../../tests/fixtures/client-navigation.ts'
import {compose} from '../../composition/compose.ts'
import {ComponentManager, type ComponentSnapshot} from '../../machine/components.ts'
import type {DesktopSession} from '../windows/session.ts'
import {resend, cloud} from '../fixtures/retired-mail.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  await session.close()
  const recorded = {id: 'prior-mail-observation', version: '1', definition: {name: 'prior_mail_observation', description: 'Completed work retained before the component update'},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed' as const, content: 'Retained before the mail update'}})}
  const machine = await compose(join(session.profile, 'machine/machine.sqlite'), [recorded], 1)
  const configurations = {mail: [{id: 'personal', address: 'fixture@example.invalid', secret: 'UNCONFIGURED_FIXTURE'}],
    'cloud-mail': {mailboxes: ['11111111-1111-4111-8111-111111111111'], profile: 'retained-profile'}}
  let execution: string
  try {
    const manager = new ComponentManager(machine.state!, [resend, cloud])
    for (const pkg of [resend, cloud]) {
      const before = (await manager.list()).find(item => item.id === pkg.id)
      await manager.select(pkg.id, before?.version ?? 0, {package: pkg.id, revision: pkg.revision, enabled: true,
        configuration: configurations[pkg.id as keyof typeof configurations]})
    }
    execution = await machine.start(recorded.id, undefined, [], {calls: 0, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
    assert.equal((await machine.run(execution)).status, 'completed')
  } finally {await machine.close()}
  await session.launch(); await session.attachLocal()
  const read = () => session.api.resource('components', session.signal) as Promise<ComponentSnapshot>
  const before = await read(), outcome = (await session.api.inspect(execution, session.signal)).outcome
  await session.evidence.save('before', Buffer.from(JSON.stringify(before)), 'application/json')
  for (const [id, revision, title] of [['mail', '3', 'Berry Resend Mail'], ['cloud-mail', '2', 'Berry Account Mail']]) {
    const old = before.selections.find(item => item.id === id)!
    assert.notEqual(old.selection!.package.revision, revision, 'The old release was not silently upgraded')
    await settings(session.page)
    await session.page.getByRole('button', {name: 'Components', exact: true}).click()
    await session.page.getByRole('button', {name: `Configure ${id}`, exact: true}).click()
    const form = session.page.getByTestId(`component-${id}`)
    await session.expect(form.getByText(title!, {exact: true})).toBeVisible()
    await form.getByRole('button', {name: 'Advanced', exact: true}).click()
    await form.getByRole('button', {name: `Choose revision ${revision}`, exact: true}).click()
    await form.getByRole('button', {name: `Update ${id}`, exact: true}).click()
    const confirm = session.page.getByRole('button', {name: 'Confirm component change', exact: true})
    await confirm.or(form.getByText('Saved. Apply changes or reopen the machine to use these settings.', {exact: true})).waitFor()
    if (await confirm.isVisible()) await confirm.click()
    const changed = await session.wait(read, value => value.selections.find(item => item.id === id)?.selection?.package.revision === revision)
    assert.deepEqual(changed.selections.find(item => item.id === id)!.selection!.configuration, old.selection!.configuration)
    assert.deepEqual(changed.permissions, before.permissions)
    await session.page.getByRole('button', {name: 'Back to components', exact: true}).click()
  }
  await session.evidence.save('selected', Buffer.from(JSON.stringify(await read())), 'application/json')
  await session.close(); await session.launch(); await session.attachLocal()
  const applied = await read()
  for (const [id, revision] of [['mail', '3'], ['cloud-mail', '2']]) {
    const selected = applied.selections.find(item => item.id === id)!
    assert.equal(selected.selection!.package.revision, revision)
    assert.deepEqual(selected.selection!.configuration, configurations[id as keyof typeof configurations])
    assert.equal(applied.activation.bindings.find(item => item.id === id)!.appliedVersion, selected.version)
  }
  assert.deepEqual(applied.permissions, before.permissions)
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, outcome)
  await session.evidence.save('applied', Buffer.from(JSON.stringify(applied)), 'application/json')
  await session.evidence.save('mail-update.png', await session.page.screenshot(), 'image/png')
  await session.evidence.json('result', {reviewed: true, settingsRetained: true, permissionsRetained: true, outcomeRetained: true, applied: true})
}
