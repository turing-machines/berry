import assert from 'node:assert/strict'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {importBundle, exportBundle} from '../../machine/memory/bundle.ts'
import {isReference, reference} from '../../machine/memory/memory.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {readHarnesses} from '../../server/harnesses.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import workflow from './harness-workflows.ts'

export default async function run(session: DesktopSession, input: Parameters<typeof workflow>[1]) {
  await session.connectLocal()
  await session.close()
  const openHistory = () => History.open(new FileStore(join(session.profile, 'machine/machine.sqlite')),
    () => {throw new Error('Expected the isolated trial history')})
  const history = await openHistory()
  const omitted = ['request_user_interaction', 'submit_user_interaction', 'request_user_terminal']
  let retained
  try {
    // Seed only this isolated profile with a pre-interaction catalog. The
    // predecessor must fail on it before the candidate can qualify the repair.
    const state = new State(history), source = await state.get('machine.configuration', 'source')
    assert.ok(isReference(source.value))
    const {memory, root} = importBundle(await history.export(source.value.$ref))
    const data = memory.get(root)
    assert.ok(isObject(data) && Array.isArray(data.capabilities))
    const older = memory.put({...data, capabilities: data.capabilities.filter(id => !omitted.includes(String(id)))})
    await history.admit(exportBundle(memory, older))
    retained = await state.set('machine.configuration', 'source', source.version, reference(older))
    const authority = new MachinePermissions(state), ceiling = await authority.read()
    await authority.select(ceiling.version, ceiling.permissions.filter(id => !omitted.includes(id)))
  } finally {await history.close()}
  await session.launch(); await session.attachLocal()
  const before = {
    targets: await session.api.targets(session.signal),
    components: await session.api.resource('components', session.signal) as {selections: unknown; permissions: unknown},
    installations: await session.api.installations(session.signal),
  }
  assert.ok(omitted.every(id => !before.targets.some(target => target.id === id)))
  await allAgents(session.page)
  const discovery = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)),
    value => !value.scanning && value.candidates.some(item => item.title === input.title && item.location === input.location && item.path === input.executable))
  const candidate = discovery.candidates.find(item => item.title === input.title && item.location === input.location && item.path === input.executable)!
  await session.page.getByRole('button', {name: `Add ${input.title} from ${input.location}`, exact: true}).click()
  await session.expect(session.page.getByText('This change could not be completed. Refresh to check what was saved before trying again.', {exact: true})).toBeVisible()
  assert.deepEqual(await session.api.installations(session.signal), before.installations)
  const refused = await session.api.resource('components', session.signal) as typeof before.components
  assert.deepEqual(refused.selections, before.components.selections)
  assert.deepEqual(refused.permissions, before.components.permissions)
  await session.evidence.json('retained-catalog-before', {candidate, omitted, retained, reproduced: true,
    targets: before.targets.map(target => ({id: target.id, identity: address(target)})),
    components: {selections: address(before.components.selections as Json), permissions: address(before.components.permissions as Json)},
    installations: before.installations})
  await session.evidence.save('retained-catalog-refusal.png', await session.page.screenshot(), 'image/png')
  await session.close(); session.selectCandidate(); await session.launch(); await session.attachLocal()
  const targets = await session.api.targets(session.signal)
  for (const target of before.targets) assert.ok(targets.some(value => JSON.stringify(value) === JSON.stringify(target)), target.id)
  assert.ok(omitted.every(id => targets.some(target => target.id === id)))
  const after = await session.api.resource('components', session.signal) as typeof before.components
  assert.deepEqual(after.selections, before.components.selections)
  assert.deepEqual(after.permissions, before.components.permissions, 'Publishing a catalog must not grant its new operations')
  assert.deepEqual(await session.api.installations(session.signal), before.installations)
  await workflow(session, input)
  await session.close()
  const finished = await openHistory()
  try {assert.deepEqual(await new State(finished).get('machine.configuration', 'source'), retained)}
  finally {await finished.close()}
  await session.launch(); await session.attachLocal()
  await session.evidence.json('retained-catalog-result', {reproduced: true, existingTargetsRetained: before.targets.length,
    ungrantedCatalogPublished: true, configurationRetained: true})
}
