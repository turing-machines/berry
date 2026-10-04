import assert from 'node:assert/strict'
import {mkdir, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {ComponentManager, type ComponentSnapshot} from '../../machine/components.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {DuckDuckGoComponent} from '../../components/web/search-component.ts'

export default async function run(session: DesktopSession) {
  // Seed only this evaluation machine. The fixture represents Web v1's
  // accepted search binding; the measured upgrade runs in the packaged backend.
  // Model-free startup can already create an empty machine before connecting.
  // Retain that bootstrap, stop its owner, then replace only this trial's State.
  await session.close()
  const state = join(session.profile, 'machine', 'machine.sqlite')
  const bootstrap = await readFile(state).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (bootstrap) await session.evidence.save('bootstrap.sqlite', bootstrap, 'application/octet-stream')
  await rm(state, {force: true})
  await mkdir(join(session.profile, 'machine'), {recursive: true})
  const runtime = new JavaScript(), search = new DuckDuckGoComponent({clock: new SystemClock(), environment: {}},
    {id: 'legacy', version: 0, selection: null})
  const recorded = {id: 'prior-observation', version: 'controlled-v1', definition: {name: 'prior_observation', description: 'Controlled completed work before component migration'},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed' as const, content: 'retained before upgrade'}})}
  const machine = await compose(state, [...search.start().bindings!, recorded], 1,
    {load: compositionLoader(new ModelCatalog([]), ['web_search'], runtime)})
  let execution: string, selection: typeof machine.selections[number], outcome: Awaited<ReturnType<typeof machine.inspect>>['outcome']
  try {
    const old = {id: 'web', revision: '1', dependencies: [], capabilities: ['web_search', 'web_fetch', 'web_preview']}
    await new ComponentManager(machine.state!, [old]).select('web', 0, {package: 'web', revision: '1', enabled: true, configuration: {}})
    const source = '---\nname: upgrade_witness\ndescription: Retained agent with the original search provider\nlanguage: javascript\ntools: [web_search]\n---\nexport default () => "retained before upgrade"\n'
    const prepared = await machine.prepare(packageBundle(buildComposition([{path: 'agent.md', content: source}], 'upgrade_witness', [], ['web_search']),
      {name: 'test/component-upgrade-witness', version: '1'},
      {upgrade_witness: {title: 'upgrade_witness', description: 'Retained agent with the original search provider', entry: 'upgrade_witness'}}), ['web_search'])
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
    assert.ok(agent?.available, agent?.reason)
    assert.deepEqual(agent.selection, selection)
    const components = await session.api.resource('components', session.signal) as ComponentSnapshot
    assert.equal(components.selections.find(item => item.id === 'duckduckgo')?.selection?.enabled, true)
    assert.equal(components.selections.find(item => item.id === 'serper')?.selection?.enabled, false)
    assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, outcome)
    await session.evidence.save('opening/' + opening, Buffer.from(JSON.stringify({agent, selections: components.selections})), 'application/json')
    await session.page.getByRole('button', {name: 'Agents', exact: true}).click()
    await session.expect(session.page.getByText('Retained agent with the original search provider', {exact: true})).toBeVisible()
    await session.expect(session.page.getByText(/Unavailable:/)).toHaveCount(0)
    if (!opening) {await session.close(); await session.launch(); await session.attachLocal()}
  }
  let inferenceCalls = 0
  for (const instance of await session.api.instances(session.signal))
    inferenceCalls += (await session.api.inspect(instance.executionId, session.signal)).calls.length
  assert.equal(inferenceCalls, 0)
  // Explicitly choose a different implementation, then review the original agent
  // against it. Preparing and selecting must not rewrite its earlier acceptance.
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  for (const [id, enabled] of [['duckduckgo', false], ['serper', true]] as const) {
    const record = components.selections.find(item => item.id === id)!, current = record.selection!
    await session.api.resource('components', session.signal, {id, version: record.version, selection: {package: current.package.id,
      revision: current.package.revision, enabled, dependencies: current.dependencies, ...(current.configuration === undefined ? {} : {configuration: current.configuration})}})
  }
  await session.close(); await session.launch(); await session.attachLocal()
  const unavailable = (await session.api.info(session.signal)).agents.find(item => item.name === 'upgrade_witness')!
  assert.equal(unavailable.available, false)
  assert.deepEqual(unavailable.selection, selection)
  await session.page.getByRole('button', {name: 'Agents', exact: true}).click()
  await session.page.getByRole('button', {name: 'Manage upgrade_witness', exact: true}).click()
  await session.page.getByRole('button', {name: 'Review resource update for upgrade_witness', exact: true}).click()
  await session.page.getByText('Review updated setup', {exact: true}).waitFor()
  assert.deepEqual((await session.api.installations(session.signal)).find(item => item.id === selection.id), selection)
  await session.page.getByRole('button', {name: 'Use updated resources for upgrade_witness', exact: true}).click()
  await session.page.getByText('Setup updated. Start new work to use it. Earlier conversations are saved.', {exact: true}).waitFor()
  const updated = (await session.api.info(session.signal)).agents.find(item => item.name === 'upgrade_witness')!
  assert.equal(updated.available, true)
  assert.notEqual(updated.selection!.preparation, selection.preparation)
  const preparations = await session.api.preparations(session.signal), before = preparations.find(item => item.root === selection.preparation)!
  const after = preparations.find(item => item.root === updated.selection!.preparation)!
  assert.equal(before.available, false)
  assert.deepEqual(after.installation.composition, before.installation.composition)
  assert.deepEqual(after.installation.permissions, before.installation.permissions)
  const next = await session.api.invoke(after.root, 'upgrade_witness', 'explicit-resource-update', session.signal)
  assert.deepEqual((await session.wait(() => session.api.inspect(next, session.signal), view => view.outcome !== null)).outcome, outcome)
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, outcome)
  await session.evidence.json('updated', {before: selection, after: updated.selection, priorExecution: execution, next, outcome})
  await session.evidence.json('result', {available: true, selectionRetained: true, outcomeRetained: true, resourceUpdated: true, reopenings: 2, inferenceCalls})
}
