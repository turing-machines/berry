import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {ComponentManager, type ComponentRecord, type ComponentSnapshot} from '../../machine/components.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {retiredSearchBinding} from '../../tests/fixtures/retired-search.ts'

export default async function run(session: DesktopSession) {
  // Seed only this evaluation machine. The fixture represents Web v1's
  // accepted search binding; the measured upgrade runs in the packaged backend.
  // Preserve the trial's bootstrap, credential store and machine identity.
  await session.connectLocal()
  const initialComponents = await session.api.resource('components', session.signal) as ComponentSnapshot
  await session.close()
  const state = join(session.profile, 'machine', 'machine.sqlite')
  const runtime = new JavaScript(), search = retiredSearchBinding('duckduckgo')
  const recorded = {id: 'prior-observation', version: 'controlled-v1', definition: {name: 'prior_observation', description: 'Controlled completed work before component migration'},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed' as const, content: 'retained before upgrade'}})}
  const machine = await compose(state, [search, recorded], 1,
    {load: compositionLoader(new ModelCatalog([]), ['web_search'], runtime)})
  let execution: string, selection: typeof machine.selections[number], outcome: Awaited<ReturnType<typeof machine.inspect>>['outcome']
  let retainedComponents: readonly ComponentRecord[]
  try {
    const old = {id: 'web', revision: '1', dependencies: [], capabilities: ['web_search', 'web.fetch', 'web.preview']}
    const manager = new ComponentManager(machine.state!, [old])
    await manager.select('web', (await manager.read('web')).version, {package: 'web', revision: '1', enabled: true, configuration: {}})
    retainedComponents = await manager.list()
    const source = '---\nname: upgrade_witness\ndescription: Retained agent with the original search provider\nlanguage: javascript\ntools: [web_search]\n---\nexport default () => "retained before upgrade"\n'
    const bundle = packageBundle(buildComposition([{path: 'agent.md', content: source}], null, ['upgrade_witness'], ['web_search']),
      {name: 'fixture/component-upgrade', version: 'one'}, {upgrade_witness: {title: 'upgrade_witness',
        description: 'Retained agent with the original search provider', entry: 'upgrade_witness'}})
    const prepared = await machine.prepare(bundle, ['web_search'])
    selection = await machine.selectInstallation('upgrade-witness', 0, prepared)
    execution = await machine.start(recorded.id, undefined, [], {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 30000})
    outcome = await machine.run(execution)
    assert.deepEqual(outcome, {status: 'completed', content: 'retained before upgrade'})
    await session.evidence.save('before.bundle', await machine.export(), 'application/vnd.berry.bundle')
  } finally {await machine.close(); await runtime.close()}
  await session.launch(); await session.connectLocal()
  for (let opening = 0; opening < 2; opening++) {
    const info = await session.api.info(session.signal)
    const agent = info.agents.find(item => item.name === 'upgrade_witness')!
    assert.equal(agent?.available, false, 'Supplier-scoped access requires an explicit resource update')
    assert.match(agent.reason!, /web_search/)
    assert.deepEqual(agent.selection, selection)
    const components = await session.api.resource('components', session.signal) as ComponentSnapshot
    assert.deepEqual(components.selections, retainedComponents, 'Reopening cannot select another search supplier or migrate old Web')
    assert.deepEqual(components.permissions, initialComponents.permissions, 'Reopening cannot change the machine grant')
    assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, outcome)
    await session.evidence.save('opening/' + opening, Buffer.from(JSON.stringify({agent, selections: components.selections})), 'application/json')
    await allAgents(session.page)
    await session.expect(session.page.getByText('Retained agent with the original search provider', {exact: true})).toBeVisible()
    if (!opening) {await session.close(); await session.launch(); await session.attachLocal()}
  }
  let inferenceCalls = 0
  for (const instance of await session.api.instances(session.signal))
    inferenceCalls += (await session.api.inspect(instance.executionId, session.signal)).calls.length
  assert.equal(inferenceCalls, 0)
  // An explicit connection maps the package's original local requirement to the
  // chosen installation. Neither names nor a restart can infer this new grant.
  const before = (await session.api.preparations(session.signal)).find(item => item.root === selection.preparation)!
  const permissions = ['serper.search'], connections = {web_search: 'serper.search'}
  const proposed = await session.api.prepare(before.installation.package!.$ref, permissions, session.signal, connections)
  assert.equal(proposed.available, true)
  const review = await session.api.reviewInstallation(selection.id, selection.version, proposed.root, session.signal)
  assert.deepEqual((await session.api.installations(session.signal)).find(item => item.id === selection.id), selection)
  await session.api.applyInstallation(selection.id, selection.version, proposed.root, review.review, session.signal)
  const updated = (await session.api.info(session.signal)).agents.find(item => item.name === 'upgrade_witness')!
  assert.equal(updated.available, true)
  assert.notEqual(updated.selection!.preparation, selection.preparation)
  const preparations = await session.api.preparations(session.signal)
  assert.deepEqual(preparations.find(item => item.root === selection.preparation)!.installation, before.installation)
  const after = preparations.find(item => item.root === updated.selection!.preparation)!
  assert.equal(before.available, false)
  assert.deepEqual(after.installation.composition, before.installation.composition)
  assert.deepEqual(after.installation.permissions, permissions)
  assert.deepEqual(after.installation.connections, connections)
  assert.deepEqual(before.installation.permissions, ['web_search'])
  const next = await session.api.invoke(after.root, 'upgrade_witness', 'explicit-resource-update', session.signal)
  assert.deepEqual((await session.wait(() => session.api.inspect(next, session.signal), view => view.outcome !== null)).outcome, outcome)
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, outcome)
  await session.close(); await session.launch(); await session.attachLocal()
  assert.deepEqual((await session.api.installations(session.signal)).find(item => item.id === selection.id), updated.selection)
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, outcome)
  await session.evidence.json('updated', {before: selection, after: updated.selection, permissions, connections, priorExecution: execution, next, outcome})
  await session.evidence.json('result', {available: true, selectionRetained: true, outcomeRetained: true, resourceUpdated: true, reopenings: 2, inferenceCalls})
}
