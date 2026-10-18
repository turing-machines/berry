import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {ComponentManager} from '../machine/components.ts'
import {DuckDuckGoComponent, SerperComponent} from '../components/web/search-component.ts'
import {targetOf} from '../machine/control/step.ts'
import {retiredSearchBinding} from './fixtures/retired-search.ts'
import {Component} from '../machine/component.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import {WebComponent} from '../components/web/component.ts'
import type {Target} from '../machine/control/call.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'

const legacyWeb = {id: 'web', revision: '1', dependencies: [], capabilities: ['web_search', 'web_fetch', 'web_preview']}
const limits = {calls: 4, steps: 8, concurrency: 1, timeout: 10000}
const noNetwork: typeof fetch = async () => {throw new Error('This upgrade witness dispatches no external work')}

test('an explicit Web component update preserves prior Targets, work and grants across the disabled transition', async t => {
  class BeforeUpload extends Component<ComponentContribution> {
    static readonly package = {id:'web',revision:'3',dependencies:[],capabilities:['web_fetch','web_preview','download_file']}
    constructor() {super('web')}
    start(): ComponentContribution {
      // Exact predecessor Targets captured from the baseline; no retired
      // transport implementation is reconstructed by this fixture.
      const targets = JSON.parse(readFileSync(new URL('./fixtures/web-tools-v4.json', import.meta.url), 'utf8')) as Target[]
      return {bindings: targets.map(target => ({id: target.id, version: target.version, tool: {definition: target.definition,
        execute: async () => {throw Error('Historical Web fixture cannot dispatch')}}}))}
    }
  }
  const directory = await mkdtemp(join(tmpdir(),'berry-web-upgrade-')), runtime = new JavaScript()
  t.after(async()=>{await runtime.close();await rm(directory,{recursive:true,force:true})})
  await writeFile(join(directory,'package.yaml'),"kind: agent\nname: test/web-user\nversion: \"1\"\ntitle: Web user\ndescription: Retained Web user\nentry: agent\n")
  await writeFile(join(directory,'agent.md'),'---\nname: agent\ndescription: Retained Web user\nlanguage: javascript\ntools: [web_fetch]\n---\nexport default () => "independent retained work"\n')
  await writeFile(join(directory,'assembly.yaml'),stringify({capabilities:['web_fetch'],packages:{"web": {version: "3"}, "test/web-user": {version: "1", source: './package.yaml'}},entry:"test/web-user",permissions:['web_fetch'],limits}))
  const bytes = await buildAssembly(join(directory,'assembly.yaml'))
  let store = new MemoryStore()
  let host = await new HostComponents(undefined,undefined,assemblyConfiguration(bytes),[],undefined,[BeforeUpload]).open()
  let opened = await openAssembly(store,bytes,host,{},noNetwork,runtime)
  t.after(async()=>{await host.release(opened.machine);await opened.machine.close();await host.close()})
  const original = opened.machine.installations[0]!, targets = opened.machine.targets, selected = opened.machine.selections
  assert.ok(original,JSON.stringify({selected,components:await host.channels(opened.machine).find(channel=>channel.name==='components')!.read(AbortSignal.timeout(10000))}))
  const execution = await opened.machine.invoke(original.root,'agent',null,{...limits,deadline:Date.now()+limits.timeout})
  const outcome = await opened.machine.run(execution)
  const current = new ComponentManager(opened.machine.state!,[WebComponent.package]);await current.open()
  assert.equal(WebComponent.package.revision,'5')
  assert.equal((await current.plan()).get('web')?.reason,'Selected package revision is unavailable','A changed capability contract must not alias the old revision')
  const administration = () => host.channels(opened.machine).find(channel=>channel.name==='components')!
  const update = async (revision:string,enabled:boolean) => {
    const state = await administration().read(AbortSignal.timeout(10000)) as any
    const held = state.selections.find((record:any)=>record.id==='web')
    const request = {id:'web',version:held.version,selection:{package:'web',revision,enabled,dependencies:{}}}
    const review = await administration().send({...request,dryRun:true},AbortSignal.timeout(10000)) as any
    await administration().send({...request,review:review.review},AbortSignal.timeout(10000))
    return (await administration().read(AbortSignal.timeout(10000)) as any).permissions
  }
  const permissions = (await administration().read(AbortSignal.timeout(10000)) as any).permissions
  assert.deepEqual(await update('3',false),permissions)
  for(const phase of ['disabled','enabled']) {
    const journal = await Array.fromAsync(store.read())
    await host.release(opened.machine);await opened.machine.close();await host.close()
    store = new MemoryStore(journal)
    host = await new HostComponents(undefined,undefined,{packages:[],capabilities:["web.fetch"]}).open()
    opened = await openAssembly(store,bytes,host,{},noNetwork,runtime)
    assert.deepEqual(opened.machine.installations.find(item=>item.root===original.root)?.installation,original.installation)
    assert.deepEqual(opened.machine.selections,selected)
    assert.deepEqual(await opened.machine.outcome(opened.machine.inspect(execution).outcome!), outcome)
    for(const target of targets.filter(item=>original.installation.bindings.some(binding=>binding.id===item.id)))
      assert.deepEqual(opened.machine.installations[0]!.installation.bindings.find(item=>item.id===target.id),target)
    assert.equal(opened.machine.hasTarget(targets.find(target=>target.id==='web_fetch')!),false,'A retained definition is not a callable replacement')
    assert.equal(opened.machine.installations.find(item=>item.root===original.root)?.available,true)
    assert.deepEqual((await administration().read(AbortSignal.timeout(10000)) as any).permissions,permissions)
    if(phase==='disabled') {
      const independent = await opened.machine.invoke(original.root,'agent','while-disabled',{...limits,deadline:Date.now()+limits.timeout})
      assert.deepEqual(await opened.machine.run(independent),outcome)
      assert.deepEqual(await update('5',true),permissions)
    }
    else {
      const state = await administration().read(AbortSignal.timeout(10000)) as any
      assert.equal(state.activation.bindings.find((item:any)=>item.id==='web').status,'ready')
    }
  }
  await host.release(opened.machine);await opened.machine.close();await host.close()
})

for (const Search of [DuckDuckGoComponent, SerperComponent]) test(`removed Web ownership does not migrate ${Search.package.id} selections or rewrite completed work`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-upgrade-'))
  const runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  await writeFile(join(directory, 'package.yaml'), "kind: agent\nname: test/agent\nversion: \"1\"\ntitle: Test agent\ndescription: Controlled application fixture\nentry: agent\n")
  await writeFile(join(directory, 'agent.md'), '---\nname: agent\ndescription: Retained search-dependent agent\nlanguage: javascript\ntools: [web_search]\n---\nexport default (input, tools) => input === "search" ? tools.web_search({query: "controlled missing resource"}) : "retained outcome"\n')
  await writeFile(join(directory, 'assembly.yaml'), stringify({capabilities: ['web_search'], packages: {"test/agent": {version: "1", source: './package.yaml'}},
    entry: "test/agent", permissions: ['web_search'], limits}))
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
      assert.deepEqual(reopened.machine.installations[0]!.installation.bindings.find(target => target.id === 'web_search'), targetOf(legacyBinding), 'The retained contract cannot substitute another supplier')
      assert.equal(reopened.machine.hasTarget(targetOf(legacyBinding)), false, 'An absent supplier exposes no callable implementation')
      if (!opening) {
        const refused = await reopened.machine.invoke(prepared.root, 'agent', 'search', {...limits, deadline: Date.now() + limits.timeout})
        assert.match(JSON.stringify(await reopened.machine.run(refused)), /resource_unavailable/, 'The absent supplier refuses before dispatch')
        const independent = await reopened.machine.invoke(prepared.root, 'agent', 'available-work', {...limits, deadline: Date.now() + limits.timeout})
        assert.deepEqual(await reopened.machine.run(independent), outcome)
      }
      assert.deepEqual(await reopened.machine.outcome(reopened.machine.inspect(execution).outcome!), outcome)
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
  const nextBindings = (await changed.start()).bindings!, nextGrant = nextBindings[0]!.id
  const incompatible = {machine: await compose(new MemoryStore(journal), nextBindings, 1,
    {load: compositionLoader(new ModelCatalog([]), [...prepared.installation.permissions, nextGrant], runtime)})}
  try {
    assert.equal(incompatible.machine.installations[0]!.available, true, 'Independent retained work can still run')
    assert.match(incompatible.machine.installations[0]!.reason!, /Unavailable resources: web_search/)
    const unavailable = await incompatible.machine.invoke(prepared.root, 'agent', 'search', {...limits, deadline: Date.now() + limits.timeout})
    assert.match(JSON.stringify(await incompatible.machine.run(unavailable)), /resource_unavailable/, 'A newly named supplier cannot satisfy the retained grant')
    assert.deepEqual(incompatible.machine.selections, [selected])
    assert.deepEqual(await incompatible.machine.outcome(incompatible.machine.inspect(execution).outcome!), outcome)
    const revised = await incompatible.machine.prepare(await incompatible.machine.export(prepared.installation.package?.$ref ?? prepared.installation.composition.$ref),
      [nextGrant], {web_search: nextGrant})
    assert.notEqual(revised, prepared.root, 'Changed resource contracts create another exact preparation')
    const candidate = incompatible.machine.installations.find(item => item.root === revised)!
    assert.equal(candidate.available, true)
    assert.deepEqual(candidate.installation.permissions, [nextGrant], 'The replacement requires an explicit grant and connection choice')
    assert.deepEqual(candidate.installation.composition, prepared.installation.composition)
    assert.deepEqual(incompatible.machine.selections, [selected], 'Review does not select or start the proposal')
    await incompatible.machine.selectInstallation(selected.id, selected.version, revised)
    await assert.rejects(incompatible.machine.selectInstallation(selected.id, selected.version, prepared.root), /version conflict/i)
    const updated = await incompatible.machine.invoke(revised, 'agent', 'after-explicit-update', {...limits, deadline: Date.now() + limits.timeout})
    assert.deepEqual(await incompatible.machine.run(updated), outcome)
    assert.match(incompatible.machine.installations.find(item => item.root === prepared.root)!.reason!, /Unavailable resources: web_search/, 'Old preparations are never rebound to new semantics')
    assert.deepEqual(incompatible.machine.installations.find(item => item.root === prepared.root)!.installation, prepared.installation)
    assert.deepEqual(await incompatible.machine.outcome(incompatible.machine.inspect(execution).outcome!), outcome)
  } finally {await incompatible.machine.close(); await changed.close()}
})

// Incident 2026-10-18: a retained machine kept Browser on revision 2 after the
// app shipped only revision 3, so it had no browser Tools and its bundled
// agents could not follow the app. A component the machine's declaration
// installed follows the app's revision while it is still on the one the app
// last applied; the person's choices and a renamed predecessor stay.
test('a component the app ships follows its revision, keeping the person\'s choices; a removal, a chosen revision and a renamed predecessor stay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-follow-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  const declaration = (computer: string, calls: number) => stringify({packages: {'berry/web': {version: '4'}, 'berry/serper': {version: '1'},
    'berry/local-computer': {version: computer}}, capabilities: ['web_fetch'], entry: null, permissions: [], limits: {calls, steps: 32, concurrency: 1, timeout: 10000}})
  let store = new MemoryStore(), host!: HostComponents, opened!: Awaited<ReturnType<typeof openAssembly>>
  const open = async (yaml: string) => {
    await writeFile(join(directory, 'assembly.yaml'), yaml)
    const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
    host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
    opened = await openAssembly(store, bytes, host, {}, noNetwork, runtime)
  }
  const reopen = async (yaml: string) => {
    await host.release(opened.machine); await opened.machine.close(); await host.close()
    store = new MemoryStore(await Array.fromAsync(store.read()))
    await open(yaml)
  }
  await open(declaration('2', 16))
  t.after(async () => {await host.release(opened.machine); await opened.machine.close(); await host.close()})
  const state = () => opened.machine.state!, manager = () => new ComponentManager(state(), [WebComponent.package]).open()
  const shipped = (await (await manager()).read('web')).selection!
  assert.equal((await (await manager()).read('computer')).selection!.package.revision, '2')
  // The machine as an earlier app left it: Web on a revision this app no longer
  // ships and disabled by the person, Serper removed by the person.
  const web = await state().get('machine.components', 'web'), applied = await state().get('machine.configuration', 'components.declared')
  await state().set('machine.components', 'web', web.version, {...shipped, enabled: false, package: {...shipped.package, revision: 'retired'}})
  await state().set('machine.configuration', 'components.declared', applied.version,
    {distribution: null, components: {...(applied.value as {components: Record<string, string>}).components, web: 'retired'}})
  const serper = await (await manager()).read('serper')
  await (await manager()).select('serper', serper.version, null)
  await reopen(declaration('3', 16))
  const followed = (await (await manager()).read('web')).selection!
  assert.equal(followed.package.revision, WebComponent.package.revision, 'The app\'s revision replaces the retired one')
  assert.equal(followed.enabled, false, 'The person\'s choice to keep it disabled stays')
  assert.equal((await (await manager()).read('serper')).selection, null, 'A removal is the person\'s choice')
  assert.equal((await (await manager()).read('computer')).selection!.package.revision, '2',
    'A shipped predecessor whose Tools the newer revision renamed stays until the person reviews the update')
  // The person then chooses another revision of Web; a newer app keeps it.
  const current = await state().get('machine.components', 'web')
  await state().set('machine.components', 'web', current.version, {...followed, package: {...followed.package, revision: 'chosen'}})
  await reopen(declaration('3', 32))
  assert.equal((await (await manager()).read('web')).selection!.package.revision, 'chosen', 'A revision the person chose stays theirs')
})
