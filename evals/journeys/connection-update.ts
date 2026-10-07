import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {address} from '../../machine/memory/value.ts'
import {options} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const info = await session.api.info(session.signal), home = info.home!.instanceId!
  assert.equal(info.agents.length, 2, 'Use only a fixture provider key; no search credential is imported')
  await session.wait(() => session.api.inspect(home, session.signal), item => item.waitingInput)
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Keep this Home draft')
  const before = await session.api.cancel(home, session.signal)
  const components = await session.api.resource('components', session.signal) as unknown as ComponentSnapshot
  const secrets = await session.api.resource('secrets', session.signal) as unknown as SecretsSnapshot
  const store = secrets.stores.find(item => item.available && item.writable)!
  const named = await session.api.resource('secrets', session.signal, {action: 'create', store: store.id, identity: store.identity,
    revision: store.revision, name: 'SEARCH_FIXTURE', value: 'fixture-no-search', uses: ['search:serper'], hint: 'No external dispatch'}) as unknown as SecretsSnapshot
  const credential = named.entries.find(item => item.name === 'SEARCH_FIXTURE')!, old = components.selections.find(item => item.id === 'serper')!
  const change = {id: old.id, version: old.version, selection: {package: old.selection!.package.id, revision: old.selection!.package.revision,
    enabled: true, dependencies: old.selection!.dependencies, configuration: {secret: credential.id}}}
  const review = await session.api.resource('components', session.signal, {...change, dryRun: true}) as {review: string}
  await session.api.resource('components', session.signal, {...change, review: review.review})
  await session.close(); await session.launch(); await session.attachLocal()
  const agent = (await session.api.info(session.signal)).agents.find(item => item.id === info.home!.agentId)!
  assert.equal(agent.available, false, 'Changing custody does not alias the previous binding')
  const original = (await session.api.preparations(session.signal)).find(item => item.root === agent.selection!.preparation)!
  const prepared = await session.api.prepare(original.installation.package!.$ref, original.installation.permissions, session.signal)
  await session.api.selectInstallation(agent.selection!.id, agent.selection!.version, prepared.root, session.signal)
  await session.page.getByRole('button', {name: 'Home', exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Keep this Home draft')
  await options(session.page)
  await session.page.getByRole('menuitem', {name: 'Update conversation connections', exact: true}).click()
  await session.expect(session.page.getByRole('button', {name: 'Use selected connections', exact: true})).toBeVisible()
  await session.evidence.save('review.png', await session.page.screenshot(), 'image/png')
  await session.page.getByRole('button', {name: 'Use selected connections', exact: true}).click()
  await session.wait(() => session.api.instances(session.signal), items => items[0]!.executionId !== home && items[0]!.available)
  await session.close(); await session.launch(); await session.attachLocal()
  const final = await session.api.info(session.signal), instances = await session.api.instances(session.signal)
  const oldAfter = await session.api.inspect(home, session.signal), current = await session.api.inspect(instances[0]!.executionId, session.signal)
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Keep this Home draft')
  await session.evidence.json('result', {originalUnchanged: address(before) === address(oldAfter), homeUnchanged: final.home!.instanceId === home,
    draftRetained: true, availableAfterRestart: instances[0]!.available, preparationChanged: prepared.root !== original.root,
    permissionsUnchanged: address(prepared.installation.permissions) === address(original.installation.permissions),
    dispatches: [...oldAfter.calls, ...current.calls].filter(call => call.dispatched).length, instanceCount: instances.length})
}
