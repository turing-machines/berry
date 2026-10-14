import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {Component} from '../machine/component.ts'
import type {ComponentContribution, ComponentContributions} from '../components/contracts.ts'
import type {ComponentHost} from '../components/host.ts'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {compose} from '../composition/compose.ts'
import {Host} from '../composition/host.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {buildComposition} from '../native/build.ts'
import {Logger} from '../utils/log.ts'
import type {ComponentRecord, ComponentSnapshot} from '../machine/components.ts'

for (const refuse of [false, true]) test(`independent implementation loading and shared dependency construction survive a ${refuse ? 'refused' : 'blocked'} peer`, {timeout: 10000}, async t => {
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), admitted = Promise.withResolvers<void>()
  const events: string[] = []
  let loads = 0, constructions = 0
  class Slow extends Component<ComponentContribution> {
    static readonly package = {id: 'slow', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start() {events.push('slow started'); return {bindings: []}}
  }
  class Peer extends Component<ComponentContribution> {
    static readonly package = {id: 'peer', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id); constructions++}
    start() {events.push('peer started'); return {bind: () => {events.push('peer admitted'); return {value: {bindings: []}}}}}
    override async close() {events.push('peer closed')}
  }
  class Child extends Component<ComponentContribution> {
    static readonly package = {id: 'child', revision: '1', dependencies: ['peer'], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {super(record.id, [...dependencies.values()])}
    start() {
      assert.ok(events.includes('peer admitted'))
      events.push(this.id + ' started')
      return {bind: () => {
        events.push(this.id + ' admitted')
        if (events.includes('first admitted') && events.includes('second admitted')) admitted.resolve()
        return {value: {bindings: []}}
      }}
    }
    override async close() {events.push(this.id + ' closed')}
  }
  const machine = await compose(new MemoryStore(), [], 1)
  const components = await new HostComponents(undefined, undefined, {packages: [{package: 'slow@1'}, {package: 'peer@1'},
    {package: 'child@1', id: 'first'}, {package: 'child@1', id: 'second'}]}, [], [], [
    {package: Slow.package, contributes: Slow.contributes, load: async () => {entered.resolve(); await gate.promise; if (refuse) throw Error('Original import refusal'); return Slow}},
    {package: Peer.package, contributes: Peer.contributes, load: async () => {loads++; return Peer}}, Child,
  ]).open()
  const opening = components.bind(machine, [], {version: 'controlled', entries: () => []})
  t.after(async () => {gate.resolve(); await opening.catch(() => {}); await components.close(); await machine.close()})
  await entered.promise
  await admitted.promise
  assert.equal(events.includes('slow started'), false)
  assert.equal(loads, 1)
  assert.equal(constructions, 1, 'Two consumers borrow the same constructed dependency')
  const during = await components.channels(machine).find(item => item.name === 'components')!.read(t.signal) as ComponentSnapshot
  assert.equal(during.activation.bindings.find(item => item.id === 'slow')!.status, 'pending')
  assert.equal(during.activation.bindings.find(item => item.id === 'peer')!.status, 'ready')
  gate.resolve(); await opening
  const after = await components.channels(machine).find(item => item.name === 'components')!.read(t.signal) as ComponentSnapshot
  assert.equal(after.activation.bindings.find(item => item.id === 'slow')!.status, refuse ? 'failed' : 'ready')
  if (refuse) assert.match(after.activation.bindings.find(item => item.id === 'slow')!.reason!, /Original import refusal/)
  await components.release(machine)
  for (const id of ['first', 'second']) assert.ok(events.indexOf(id + ' closed') < events.indexOf('peer closed'))
  assert.equal(events.filter(event => event === 'peer closed').length, 1)
})

test('declared independent contributions admit before a blocked peer while dependents await their actual supplier', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-independent-acquisition-'))
  const gate = Promise.withResolvers<void>(), slowStarted = Promise.withResolvers<void>(), peerStarted = Promise.withResolvers<void>(), peerAdmitted = Promise.withResolvers<void>()
  const events: string[] = []
  class Slow extends Component<ComponentContribution> {
    static readonly package = {id: 'slow', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    async start(): Promise<ComponentContribution> {
      slowStarted.resolve(); await gate.promise
      return {bind: () => {events.push('slow admitted'); return {value: {bindings: []}}}}
    }
  }
  class Child extends Component<ComponentContribution> {
    static readonly package = {id: 'child', revision: '1', dependencies: ['slow'], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {super(record.id, [...dependencies.values()])}
    start(): ComponentContribution {
      assert.ok(events.includes('slow admitted'), 'A dependent cannot borrow a contribution before its admission')
      events.push('child started')
      return {bind: () => {events.push('child admitted'); return {value: {bindings: []}}}}
    }
  }
  class Peer extends Component<ComponentContribution> {
    static readonly package = {id: 'peer', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start(): ComponentContribution {
      peerStarted.resolve()
      return {bind: () => {events.push('peer admitted'); peerAdmitted.resolve(); return {value: {bindings: []}}}}
    }
  }
  const path = join(directory, 'machine.yaml')
  await writeFile(path, stringify({packages: {slow: {version: '1'}, child: {version: '1'}, peer: {version: '1'}},
    capabilities: [], permissions: [], entry: null, limits: {calls: 1, steps: 4, concurrency: 1, timeout: 10000}}))
  const components = await new HostComponents(undefined, undefined, undefined, [], [], [Slow, Child, Peer]).open()
  const opening = openAssembly(new MemoryStore(), await buildAssembly(path), components, {}, async () => {throw Error('No model requests')}, components.code)
  t.after(async () => {gate.resolve(); const opened = await opening; await components.close(); await opened.machine.close(); await rm(directory, {recursive: true, force: true})})
  await slowStarted.promise
  await peerStarted.promise
  await peerAdmitted.promise
  assert.deepEqual(events, ['peer admitted'], 'Independent admission cannot join the unrelated gate')
  gate.resolve(); await opening
  assert.deepEqual(events, ['peer admitted', 'slow admitted', 'child started', 'child admitted'])
})

for (const boundary of ['start', 'load'] as const) for (const failure of [false, true]) test(`only overlapping contribution names wait across ${boundary}, with deterministic ownership after ${failure ? 'failed' : 'successful'} admission`, {timeout: 10000}, async t => {
  const gate = Promise.withResolvers<void>(), independent = Promise.withResolvers<void>(), events: string[] = []
  let effects = 0
  const binding = (id: string, version: string) => ({id, version, tool: {definition: {name: id, description: 'Controlled declared capability'},
    execute: async () => {effects++; return {isError: false, content: version}}}})
  class First extends Component<ComponentContribution> {
    static readonly package = {id: 'first', revision: '1', dependencies: [], capabilities: ['shared']}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    async start() {
      await gate.promise
      return {bind: () => {events.push('first admitted'); if (failure) throw Error('Controlled admission refusal'); return {value: {bindings: [binding('shared', 'first')]}}}}
    }
  }
  class Second extends Component<ComponentContribution> {
    static readonly package = {id: 'second', revision: '1', dependencies: [], capabilities: ['shared']}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start() {return {bind: () => {events.push('second admitted'); return {value: {bindings: [binding('shared', 'second')]}}}}}
  }
  class Independent extends Component<ComponentContribution> {
    static readonly package = {id: 'independent', revision: '1', dependencies: [], capabilities: ['independent']}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start() {return {bind: () => {events.push('independent admitted'); independent.resolve(); return {value: {bindings: [binding('independent', 'original')]}}}}}
  }
  const machine = await compose(new MemoryStore(), [], 1)
  const components = await new HostComponents(undefined, undefined, {packages: [{package: 'first@1'}, {package: 'second@1'}, {package: 'independent@1'}]},
    [], [], [boundary === 'load' ? {package: First.package, contributes: First.contributes, load: async () => {await gate.promise; return First}} : First,
      Second, Independent]).open()
  const opening = components.bind(machine, [], {version: 'controlled', entries: () => []})
  t.after(async () => {gate.resolve(); await opening.catch(() => {}); await components.close(); await machine.close()})
  await independent.promise
  assert.deepEqual(events, ['independent admitted'])
  gate.resolve()
  const admitted = await opening
  assert.equal(admitted.find(item => item.id === 'shared')!.version, failure ? 'second' : 'first')
  assert.equal(effects, 0, 'Contribution declaration and admission execute no Tool')
  const snapshot = await components.channels(machine).find(item => item.name === 'components')!.read(t.signal) as ComponentSnapshot
  assert.equal(snapshot.activation.bindings.find(item => item.id === (failure ? 'first' : 'second'))!.status, 'failed')
})

test('undeclared channel ownership refuses the provisional scope before publication', {timeout: 10000}, async t => {
  let released = 0
  const declaration: ComponentContributions = {channels: ['original-*']}
  class Supplier extends Component<ComponentContribution> {
    static readonly package = {id: 'supplier', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = declaration
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start() {return {bind: () => ({value: {bindings: [], channels: [{name: 'unexpected', read: async () => null,
      send: async () => null, subscribe: async function* () {yield null}}]}, close: async () => {released++}})}}
  }
  const machine = await compose(new MemoryStore(), [], 1)
  const components = await new HostComponents(undefined, undefined, {packages: [{package: 'supplier@1'}]}, [], [], [Supplier]).open()
  t.after(async () => {await components.close(); await machine.close()})
  // The declaration is captured by the host before asynchronous construction.
  const submitted = declaration.channels as string[]
  submitted.push('unexpected')
  await components.bind(machine, [], {version: 'controlled', entries: () => []})
  const snapshot = await components.channels(machine).find(item => item.name === 'components')!.read(t.signal) as ComponentSnapshot
  const observed = snapshot.activation.bindings.find(item => item.id === 'supplier')!
  assert.equal(observed.status, 'failed')
  assert.match(observed.reason!, /Undeclared component channels/)
  assert.equal(components.channels(machine).some(item => item.name === 'unexpected'), false)
  await components.close()
  assert.equal(released, 1)
})

test('release joins an original module load while preventing late construction and joining ready component cleanup', {timeout: 10000}, async t => {
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>()
  let late = 0, closed = 0
  class Slow extends Component<ComponentContribution> {
    static readonly package = {id: 'slow', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id); late++}
    start(): never {throw Error('A withdrawn construction cannot activate')}
  }
  class Peer extends Component<ComponentContribution> {
    static readonly package = {id: 'peer', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start() {return {bind: () => {ready.resolve(); return {value: {bindings: []}}}}}
    override async close() {closed++}
  }
  const machine = await compose(new MemoryStore(), [], 1)
  const components = await new HostComponents(undefined, undefined, {packages: [{package: 'slow@1'}, {package: 'peer@1'}]}, [], [], [
    {package: Slow.package, contributes: Slow.contributes, load: async () => {entered.resolve(); await gate.promise; return Slow}}, Peer,
  ]).open()
  const opening = components.bind(machine, [], {version: 'controlled', entries: () => []})
  void opening.catch(() => {})
  t.after(async () => {gate.resolve(); await opening.catch(() => {}); await components.close(); await machine.close()})
  await entered.promise; await ready.promise
  let settled = false
  const closing = components.release(machine).then(() => {settled = true})
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'An in-process module import remains owned until its original loading settles')
  gate.resolve()
  await assert.rejects(opening, /clos|abort/i)
  await closing
  assert.equal(late, 0)
  assert.equal(closed, 1)
  assert.throws(() => components.channels(machine), /unavailable/)
})

for (const role of ['models', 'channels'] as const) test(`${role} namespaces order possible conflicts without holding independent admission`, {timeout: 10000}, async t => {
  const gate = Promise.withResolvers<void>(), independent = Promise.withResolvers<void>(), events: string[] = []
  class First extends Component<ComponentContribution> {
    static readonly package = {id: 'first', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes: ComponentContributions = {[role]: ['shared-*']}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    async start() {await gate.promise; return {bind: () => {events.push('first'); return {value: {bindings: []}}}}}
  }
  class Second extends Component<ComponentContribution> {
    static readonly package = {id: 'second', revision: '1', dependencies: [], capabilities: role === 'models' ? ['shared-operation'] : []}
    static readonly contributes: ComponentContributions = role === 'channels' ? {channels: ['shared-channel']} : {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start(): ComponentContribution {return {bind: () => {
      events.push('second')
      return {value: {bindings: role === 'models' ? [{id: 'shared-operation', version: 'original', tool: {
        definition: {name: 'shared-operation', description: 'Independent capability with an overlapping possible model name'},
        execute: async () => {throw Error('Admission must not execute the operation')},
      }}] : [], channels: role === 'channels' ? [{name: 'shared-channel', read: async () => null,
        send: async () => null, subscribe: async function* () {yield null}}] : []}}
    }}}
  }
  class Independent extends Component<ComponentContribution> {
    static readonly package = {id: 'independent', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start() {return {bind: () => {events.push('independent'); independent.resolve(); return {value: {bindings: []}}}}}
  }
  const machine = await compose(new MemoryStore(), [], 1)
  const components = await new HostComponents(undefined, undefined, {packages: [{package: 'first@1'}, {package: 'second@1'}, {package: 'independent@1'}]},
    [], [], [First, Second, Independent]).open()
  const opening = components.bind(machine, [], {version: 'controlled', entries: () => []})
  t.after(async () => {gate.resolve(); await opening.catch(() => {}); await components.close(); await machine.close()})
  await independent.promise
  assert.deepEqual(events, ['independent'])
  gate.resolve(); await opening
  assert.deepEqual(events, ['independent', 'first', 'second'])
})

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-acquisition-'))
  const ready = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  let acquired = false, closed = false, effects = 0, proposals = 0
  class Supplier extends Component<ComponentContribution> {
    static readonly package = {id: 'supplier', revision: '1', dependencies: [], capabilities: ['supplier']}
    readonly access: ComponentHost['access']
    constructor(host: ComponentHost) {super('supplier'); this.access = host.access}
    start(): ComponentContribution {
      const definition = {name: 'remote', description: 'Original operation', input: {type: 'object' as const}}
      return {bindings: [{id: 'supplier', version: 'original', tool: {definition: {name: 'supplier', description: 'Original supplier'},
        execute: async () => {throw new Error('Requires exact selection')}, catalog: {
          ready: async () => {proposals++; await ready.promise; if (closed) throw new Error('Supplier closed')},
          list: () => acquired ? [{name: 'remote', selection: 'original', definition}] : [],
          resolve: selection => selection === 'original' ? {definition, execute: async () => {effects++; return {isError: false, content: 'original result'}}} : undefined,
        }}}], channels: [{name: 'supplier', open: async () => {entered.resolve(); await ready.promise; if (!closed) acquired = true},
          read: async () => ({state: closed ? 'closed' : acquired ? 'ready' : 'connecting'}), send: async () => null,
          subscribe: async function* () {yield null}}]}
    }
    override async close() {
      closed = true; ready.resolve()
      await this.access!.state.set('termination', 'original', 0, {closed: true})
    }
  }
  const path = join(directory, 'machine.yaml')
  await writeFile(path, stringify({packages: {supplier: {version: '1'}}, capabilities: ['supplier'], permissions: ['supplier'], entry: null,
    limits: {calls: 8, steps: 24, concurrency: 2, timeout: 10000}}))
  const components = await new HostComponents(undefined, undefined, undefined, [], [], [Supplier]).open()
  let host: Host | undefined
  t.after(async () => {ready.resolve(); await host?.close(); await components.close(); await rm(directory, {recursive: true, force: true})})
  const {machine, assembly} = await openAssembly(new MemoryStore(), await buildAssembly(path), components, {},
    async () => {throw new Error('No inference is authorized')}, components.code)
  let captured = false
  host = new Host(machine, {token: 'a'.repeat(32), limits: assembly.limits}, new SystemClock(), () => components.channels(machine),
    undefined, async () => {
      assert.equal(machine.available, false, 'Control is closed before resource termination and final capture')
      assert.equal(closed, true)
      captured = true
    }, Logger.silent(), () => components.release(machine))
  await entered.promise
  const url = await host.listen()
  return {machine, host, url, ready, acquired: () => acquired, captured: () => captured, effects: () => effects, proposals: () => proposals}
}

test('HTTP and an independent agent remain usable while a granted supplier connects', {timeout: 15000}, async t => {
  const f = await fixture(t)
  const response = await fetch(f.url + '/machine', {headers: {authorization: 'Bearer ' + 'a'.repeat(32)}, signal: t.signal})
  assert.equal(response.status, 200); assert.equal((await response.json()).machineId, f.machine.id)
  assert.equal(f.acquired(), false)
  const prepare = async (name: string, body: string, permissions: string[]) => f.machine.prepare(buildComposition([{path: name + '.md',
    content: `---\nname: ${name}\ndescription: Controlled independent work\nlanguage: javascript\n---\nexport default ${body}`}], name), permissions)
  const waiting = await prepare('waiting', '(_, tools) => tools.remote({})', ['supplier'])
  const independent = await prepare('independent', '() => 42', [])
  const limits = {calls: 8, steps: 24, concurrency: 2, deadline: Date.now() + 10000}
  const id = await f.machine.invoke(waiting, 'waiting', {}, limits)
  while (!f.proposals()) await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.proposals(), 1); assert.equal(f.effects(), 0)
  const peer = await f.machine.invoke(independent, 'independent', {}, limits)
  assert.deepEqual(await f.machine.run(peer), {status: 'completed', content: 42})
  assert.equal(f.effects(), 0)
  f.ready.resolve()
  assert.deepEqual(await f.machine.run(id), {status: 'completed', content: 'original result'})
  assert.equal(f.effects(), 1)
})

test('shutdown cancels component acquisition before final capture without waiting for remote readiness', {timeout: 15000}, async t => {
  const f = await fixture(t)
  assert.equal(f.acquired(), false)
  await f.host.close(); await f.host.closed
  assert.equal(f.captured(), true)
  assert.equal(f.acquired(), false, 'A late acquisition cannot publish after release')
  assert.equal(f.effects(), 0)
})
