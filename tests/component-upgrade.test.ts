import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {ComponentManager} from '../machine/components.ts'
import {DuckDuckGoComponent, SerperComponent} from '../components/web/search-component.ts'
import {targetOf} from '../machine/control/step.ts'
import {retiredSearchBinding} from './fixtures/retired-search.ts'

const legacyWeb = {id: 'web', revision: '1', dependencies: [], capabilities: ['web_search', 'web_fetch', 'web_preview']}
const limits = {calls: 4, steps: 8, concurrency: 1, timeout: 10000}
const noNetwork: typeof fetch = async () => {throw new Error('This upgrade witness dispatches no external work')}

for (const Search of [DuckDuckGoComponent, SerperComponent]) test(`removed Web ownership does not migrate ${Search.package.id} selections or rewrite completed work`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-upgrade-'))
  const runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  await writeFile(join(directory, 'manifest.yaml'), 'package: {name: test/agent, version: "1"}\nagents: {agent: {title: Test agent, description: Controlled application fixture, entry: agent}}\n')
  await writeFile(join(directory, 'agent.md'), '---\nname: agent\ndescription: Retained search-dependent agent\nlanguage: javascript\ntools: [web_search]\n---\nexport default (input, tools) => input === "search" ? tools.web_search({query: "controlled missing resource"}) : "retained outcome"\n')
  await writeFile(join(directory, 'assembly.yaml'), stringify({capabilities: ['web_search'], packages: [{id: 'agent', package: './manifest.yaml'}],
    entry: 'agent', permissions: ['web_search'], limits}))
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const legacyBinding = retiredSearchBinding(Search === DuckDuckGoComponent ? 'duckduckgo' : 'serper')
  let store = new MemoryStore()
  const initial = await openAssembly(store, bytes, [legacyBinding], {}, noNetwork, runtime)
  const manager = new ComponentManager(initial.machine.state!, [legacyWeb])
  await manager.select('web', 0, {package: 'web', revision: '1', enabled: true, configuration: {}})
  const componentSelection = await manager.read('web')
  const selected = initial.machine.selections[0]!, prepared = initial.machine.installations[0]!
  const execution = await initial.machine.invoke(selected.preparation!, 'agent', 'before-upgrade', {...limits, deadline: Date.now() + limits.timeout})
  const outcome = await initial.machine.run(execution)
  assert.deepEqual(outcome, {status: 'completed', content: 'retained outcome'})
  let journal = await Array.fromAsync(store.read())
  await initial.machine.close()
  for (let opening = 0; opening < 2; opening++) {
    store = new MemoryStore(journal)
    const host = await new HostComponents(undefined, undefined, {packages: [{package: 'berry/serper@1'}], capabilities: ['web_search']}).open()
    const reopened = await openAssembly(store, bytes, host, {}, noNetwork, runtime)
    try {
      assert.deepEqual(reopened.machine.selections, [selected], 'No application is re-prepared or re-selected')
      assert.deepEqual(reopened.machine.installations[0]!.installation, prepared.installation)
      assert.equal(reopened.machine.installations[0]!.available, true, 'A missing resource does not block independent work in the retained program')
      assert.match(reopened.machine.installations[0]!.reason!, /Unavailable resources: web_search/)
      assert.deepEqual(reopened.machine.targets.find(target => target.id === 'web_search'), targetOf(legacyBinding), 'The retained refusal surface cannot substitute another supplier')
      if (!opening) {
        const refused = await reopened.machine.invoke(prepared.root, 'agent', 'search', {...limits, deadline: Date.now() + limits.timeout})
        assert.match(JSON.stringify(await reopened.machine.run(refused)), /resource_unavailable/, 'The absent supplier refuses before dispatch')
        const independent = await reopened.machine.invoke(prepared.root, 'agent', 'available-work', {...limits, deadline: Date.now() + limits.timeout})
        assert.deepEqual(await reopened.machine.run(independent), outcome)
      }
      assert.deepEqual(reopened.machine.inspect(execution).outcome, outcome)
      const components = new ComponentManager(reopened.machine.state!, [])
      assert.deepEqual(await components.read('web'), componentSelection, 'Opening cannot migrate a superseded component')
      assert.equal((await components.read('duckduckgo')).version, 0)
      assert.equal((await components.read('serper')).version, 0)
      const next = await Array.fromAsync(store.read())
      if (opening) assert.deepEqual(next, journal, 'Reopening does not mutate retained selections')
      journal = next
    } finally {await host.release(reopened.machine); await reopened.machine.close(); await host.close()}
  }
  // An explicitly different resource still fails exact binding. Diagnosis names
  // the changed capability, not merely a derived agent hash, and retains work.
  const other = Search === DuckDuckGoComponent ? SerperComponent : DuckDuckGoComponent
  const changed = new other({clock: new SystemClock(), environment: {}}, {id: 'other', version: 0, selection: null})
  const incompatible = await openAssembly(new MemoryStore(journal), bytes, (await changed.start()).bindings!, {}, noNetwork, runtime)
  try {
    assert.equal(incompatible.machine.installations[0]!.available, false)
    assert.equal(incompatible.machine.installations[0]!.reason, 'Installed resource is unavailable or changed: web_search')
    assert.deepEqual(incompatible.machine.selections, [selected])
    assert.deepEqual(incompatible.machine.inspect(execution).outcome, outcome)
    const revised = await incompatible.machine.prepare(await incompatible.machine.export(prepared.installation.package?.$ref ?? prepared.installation.composition.$ref), prepared.installation.permissions)
    assert.notEqual(revised, prepared.root, 'Changed resource contracts create another exact preparation')
    const candidate = incompatible.machine.installations.find(item => item.root === revised)!
    assert.equal(candidate.available, true)
    assert.deepEqual(candidate.installation.permissions, prepared.installation.permissions)
    assert.deepEqual(candidate.installation.composition, prepared.installation.composition)
    assert.deepEqual(incompatible.machine.selections, [selected], 'Review does not select or start the proposal')
    await incompatible.machine.selectInstallation(selected.id, selected.version, revised)
    await assert.rejects(incompatible.machine.selectInstallation(selected.id, selected.version, prepared.root), /version conflict/i)
    const updated = await incompatible.machine.invoke(revised, 'agent', 'after-explicit-update', {...limits, deadline: Date.now() + limits.timeout})
    assert.deepEqual(await incompatible.machine.run(updated), outcome)
    assert.equal(incompatible.machine.installations.find(item => item.root === prepared.root)!.available, false, 'Old preparations are never rebound to new semantics')
    assert.deepEqual(incompatible.machine.inspect(execution).outcome, outcome)
  } finally {await incompatible.machine.close(); await changed.close()}
})
