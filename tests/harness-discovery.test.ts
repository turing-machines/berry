import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {parse} from 'yaml'
import {LocalExecutableSource} from '../adapters/discovery/locations.ts'
import {HarnessDiscovery} from '../composition/harnesses.ts'
import {HostComponents} from '../composition/components.ts'
import {componentStateNamespace} from '../composition/component-access.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {distribution} from '../composition/distribution.ts'
import {ComponentManager} from '../machine/components.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {Agents} from '../machine/agents.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {readHarnesses, readHarnessReview, type HarnessReview} from '../server/harnesses.ts'
import {FaultStore} from './helpers.ts'
import type {Store} from '../machine/history/store.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import type {HostChannel} from '../server/channel.ts'

const linux = {skip: process.platform !== 'linux'}, clock = new SystemClock()
const signal = () => AbortSignal.timeout(20000)
async function fixture(t: TestContext, initial: Store = new MemoryStore(), omittedCapabilities: readonly string[] = [], live = false, independentHost = false) {
  const root = await mkdtemp(join(tmpdir(), 'berry-harness-')), workspace = join(root, 'workspace'), home = join(root, 'home'), bin = join(home, '.local', 'bin')
  await mkdir(workspace); await mkdir(bin, {recursive: true})
  const command = join(bin, 'opencode'), state = join(root, 'machine.sqlite')
  await writeFile(command, '#!' + process.execPath + '\n' + await readFile(new URL('./fixtures/acp-peer.mjs', import.meta.url), 'utf8'), {mode: 0o700})
  const declaration = join(root, 'assembly.yaml')
  const desktop = parse(await readFile(new URL('../assemblies/assistant/machine.yaml', import.meta.url), 'utf8')) as {capabilities: string[]}
  await writeFile(declaration, 'packages: {berry/local-computer: {version: "3"}}\ncapabilities: ' + JSON.stringify(desktop.capabilities.filter(id => !omittedCapabilities.includes(id))) + '\nentry: null\npermissions: []\nlimits: {calls: 256, steps: 2048, concurrency: 4, timeout: 60000}\n')
  const bytes = await buildAssembly(declaration), configuration = assemblyConfiguration(bytes)
  let store = initial
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {PATH: bin,
      ANTHROPIC_API_KEY: 'obsolete-key-must-not-override-native-login', OPENAI_API_KEY: 'unrelated-host-key'}}, undefined, configuration).open()
    const {machine, assembly} = await openAssembly(store, bytes, host, {}, async () => {throw new Error('No external network in this fixture')}, host.code)
    const manager = new ComponentManager(machine.state!, distribution.types.map(type => type.package)), authority = new MachinePermissions(machine.state!)
    const local = new LocalExecutableSource(workspace, {PATH: bin}, home)
    const source = independentHost ? {
      location: {...local.location, id: 'controlled-host', label: 'Independent host'},
      endpoint: {kind: 'wsl' as const, distribution: 'controlled-distribution', principal: 'controlled-user'},
      scan: local.scan.bind(local), review: local.review.bind(local), close: local.close.bind(local),
    } : local
    const discovery = new HarnessDiscovery(machine, manager, authority, clock, workspace, {}, async () => ({
      sources: [source], unavailable: [],
    }), live ? (ids, signal) => host.activate(machine, ids, signal) : undefined)
    return {host, machine, assembly, manager, authority, discovery}
  }
  let owner = await open()
  const close = async () => {await owner.discovery.close(); await owner.host.close(); await owner.machine.close()}
  t.after(async () => {await close(); await rm(root, {recursive: true, force: true})})
  const scan = async () => readHarnesses(await owner.discovery.send({action: 'refresh'}, signal()))
  const review = async () => {
    const candidate = (await scan()).candidates.find(item => item.title === 'OpenCode')!
    assert.ok(candidate)
    return readHarnessReview(await owner.discovery.send({action: 'review', candidate: candidate.id}, signal()))
  }
  return {root, command, home, get owner() {return owner}, scan, review,
    add: (review: HarnessReview) => owner.discovery.send({action: 'add', candidate: review.candidate, review: review.review}, signal()),
    reopen: async () => {await close(); store = new MemoryStore(await Array.fromAsync(store.read())); owner = await open()},
    trace: async () => {
      const text = await readFile(join(home, 'native.log'), 'utf8').catch(() => '')
      // The peer may still be appending its final record. Only a newline commits
      // a complete trace row; malformed completed rows must still fail the test.
      return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
    },
  }
}

test('unobserved machines do not scan native executables or keep a discovery timer alive', linux, async t => {
  const f = await fixture(t)
  let scans = 0, now = 0
  const observedClock = {now: () => now, wait: async () => {assert.fail('An unobserved discovery must not schedule a timer')}}
  const discovery = new HarnessDiscovery(f.owner.machine, f.owner.manager, f.owner.authority, observedClock,
    join(f.root, 'workspace'), {}, async () => {scans++; return {sources: [], unavailable: []}})
  t.after(() => discovery.close())
  const channel: HostChannel = discovery
  await channel.open?.()
  now += 120000
  await Promise.resolve()
  assert.equal(scans, 0)
  await discovery.read(signal())
  while ((await discovery.snapshot(signal())).scanning) await Promise.resolve()
  assert.equal(scans, 1)
  now += 120000
  assert.equal(scans, 1, 'Elapsed time alone is not demand')
  await discovery.read(signal())
  while ((await discovery.snapshot(signal())).scanning) await Promise.resolve()
  assert.equal(scans, 2, 'A new observer may refresh stale observations')
})

test('independent discovery source retains its declared host instead of being classified by constructor', linux, async t => {
  const f = await fixture(t, new MemoryStore(), [], false, true)
  const review = await f.review()
  await f.add(review)
  const native = (await f.owner.manager.list()).find(item => item.selection?.package.id === 'harness')
  assert.ok(native?.selection)
  const configuration = native.selection.configuration as {location: unknown}
  assert.deepEqual(configuration.location, {kind: 'wsl', distribution: 'controlled-distribution', principal: 'controlled-user'})
  const computer = await f.owner.manager.read(native.selection.dependencies.computer!)
  assert.deepEqual((computer.selection?.configuration as {endpoint: unknown}).endpoint, configuration.location)
  assert.deepEqual(await f.trace(), [], 'Discovery and selection do not execute the observed native agent')
})

test('adding a discovered agent activates its new dependency closure without reopening the machine',linux,async t=>{
  const f=await fixture(t,new MemoryStore(),[],true), machine=f.owner.machine
  const before=machine.targets, generation=machine.generation
  const review=await f.review()
  assert.equal(review.application,'new-sessions')
  const receipt=await f.add(review) as {agent:string;application:string}
  assert.equal(receipt.application,'new-sessions')
  assert.equal(machine.generation,generation)
  for(const target of before)assert.ok(machine.hasTarget(target),'Existing accepted Targets stay available')
  const agents=new Agents(machine,{limits:f.owner.assembly.limits},clock)
  const agent=agents.list().find(item=>item.id===receipt.agent)
  assert.equal(agent?.available,true,JSON.stringify(agents.pending()))
  assert.deepEqual(await f.trace(),[],'Adding an agent cannot submit a native prompt')
  const id=await agents.open(receipt.agent)
  const running=machine.run(id), opening=signal()
  void running.catch(()=>{})
  try {
    while(!machine.inspect(id).waitingInput) {
      const execution=machine.inspect(id)
      assert.equal(execution.outcome,null,JSON.stringify(execution))
      await delay(10,undefined,{signal:opening})
    }
  } catch(error) {
    t.diagnostic(JSON.stringify({execution:machine.inspect(id),native:await f.trace()}))
    throw error
  }
  assert.equal(machine.inspect(id).waitingInput,true)
  assert.equal((await f.trace()).filter(event=>event.type==='prompt').length,0)
  await machine.cancel(id);await running
})

test('native agent access is explicitly reviewed within the saved machine ceiling and retained conversations keep their grants', linux, async t => {
  const f = await fixture(t, new MemoryStore(), [], true)
  const ceiling = await f.owner.authority.read()
  await f.owner.authority.select(ceiling.version, [...ceiling.permissions, "computer.read_text"])
  await f.reopen()
  const initial = await f.review()
  assert.deepEqual(initial.access, [])
  assert.ok(initial.tools?.some(tool => tool.id === "computer.read_text"))
  assert.ok(!initial.permissions.includes("computer.read_text"))
  await assert.rejects(f.owner.discovery.send({action: 'review', candidate: initial.candidate, access: ['not-granted']}, signal()), /currently available tools/)
  const review = readHarnessReview(await f.owner.discovery.send({action: 'review', candidate: initial.candidate, access: ["computer.read_text"]}, signal()))
  assert.ok(review.permissions.includes("computer.read_text"))
  await assert.rejects(f.owner.discovery.send({action: 'add', candidate: review.candidate, review: initial.review, access: ["computer.read_text"]}, signal()), /review/i)
  await f.owner.discovery.send({action: 'add', candidate: review.candidate, review: review.review, access: ["computer.read_text"]}, signal())
  const before = f.owner.machine.selections.find(item => item.id === review.installation)!.preparation!
  const original = f.owner.machine.installations.find(item => item.root === before)!
  assert.ok(original.installation.permissions.includes("computer.read_text"))
  const update = readHarnessReview(await f.owner.discovery.send({action: 'review-update', candidate: review.candidate, access: []}, signal()))
  assert.ok(!update.permissions.includes("computer.read_text"))
  await f.owner.discovery.send({action: 'update', candidate: review.candidate, review: update.review, access: []}, signal())
  await f.reopen()
  const selected = f.owner.machine.selections.find(item => item.id === review.installation)!
  assert.notEqual(selected.preparation, before)
  assert.ok(!f.owner.machine.installations.find(item => item.root === selected.preparation)!.installation.permissions.includes("computer.read_text"))
  assert.ok(f.owner.machine.installations.find(item => item.root === before)!.available, 'Review does not rewrite accepted work')
  assert.deepEqual(await f.trace(), [], 'Review, permission changes and reconstruction do not submit a prompt')
})

test('an external conversation reads fresh machine facts through its captured Tool without widening permissions', linux, async t => {
  const f = await fixture(t, new MemoryStore(), [], true), review = await f.review()
  assert.ok(review.permissions.includes("machine.catalog.read"))
  assert.ok(!(await f.owner.authority.read()).permissions.includes("machine.catalog.read"), 'Review itself grants nothing')
  const receipt = await f.add(review) as {agent: string}
  const machine = f.owner.machine, agents = new Agents(machine, {limits: f.owner.assembly.limits}, clock)
  const id = await agents.open(receipt.agent), permissions = await f.owner.authority.read()
  void machine.run(id).catch(() => {})
  const read = async (sequence: number) => {
    await machine.send(id, {id: 'machine-' + sequence, content: 'berry-machine'})
    for (let i = 0; i < 1000; i++) {
      const rows = (await f.trace()).filter(row => row.type === 'machine-read')
      if (rows.length === sequence && machine.inspect(id).waitingInput) {
        assert.equal(rows.at(-1).error, undefined)
        const value = JSON.parse(rows.at(-1).result.content[0].text)
        assert.equal(value.status, 'completed', JSON.stringify(value))
        return value.content.values['$.machine.software.components'].items as {id: string}[]
      }
      assert.equal(machine.inspect(id).outcome, null)
      await delay(10)
    }
    assert.fail('External machine read did not complete')
  }
  assert.ok(!(await read(1)).some(row => row.id === 'fresh-resource'))
  await f.owner.manager.select('fresh-resource', 0, {package: 'mcp', revision: '5', enabled: false, configuration: {}})
  assert.ok((await read(2)).some(row => row.id === 'fresh-resource'), 'Second question reads the selected configuration without reconnecting the agent')
  assert.deepEqual(await f.owner.authority.read(), permissions)
  assert.ok((await f.trace()).filter(row => row.type === 'mcp-tools').every(row => row.names.includes("machine.catalog.read")))
  assert.equal((await f.trace()).filter(row => row.type === 'prompt').length, 2)
  await machine.cancel(id)
})

test('discovery and review remain inert; Add atomically selects existing owners and reopen publishes an ordinary agent', linux, async t => {
  const f = await fixture(t), cached = await f.owner.discovery.snapshot(signal())
  assert.equal(cached.observedAt, null)
  assert.equal(cached.incomplete, true)
  assert.equal(cached.scanning, false, 'Prompt reads must not initiate discovery')
  const first = await f.owner.discovery.read(signal())
  assert.equal(first.scanning, true, 'The ordinary read initiates automatic discovery')
  const review = await f.review()
  const observed = await f.owner.discovery.snapshot(signal())
  assert.ok(observed.observedAt! > 0)
  assert.equal(observed.scanning, false)
  assert.deepEqual(await f.trace(), [])
  assert.equal(f.owner.machine.selections.length, 0)
  const receipt = await f.add(review) as {agent: string}
  const selected = f.owner.machine.selections.find(item => item.id === review.installation)!
  const component = (await f.owner.manager.list()).find(item => item.selection?.package.id === 'harness')!
  assert.ok(component)
  assert.equal(component.version, selected.version)
  assert.equal((await f.owner.authority.read()).version, selected.version, 'All three selections share one History acceptance')
  assert.deepEqual(selected.connections, {'acp.session': component.id + '.session'})
  assert.deepEqual(await f.trace(), [], 'Saving and listing never execute the discovered file')
  assert.equal((await f.scan()).candidates.find(item => item.id === review.candidate)!.installed, receipt.agent)
  await assert.rejects(f.add(review), /already been added/)
  await f.reopen()
  let agents = new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock)
  const agent = agents.list().find(item => item.id === receipt.agent)!
  assert.equal(agent?.available, true, JSON.stringify(agents.pending()))
  assert.equal(agent.title, 'OpenCode')
  assert.deepEqual(await f.trace(), [])
  const id = await agents.open(agent.id)
  const run = () => {const promise = f.owner.machine.run(id); void promise.catch(() => {}); return promise}
  let running = run()
  const wait = async (count: number) => {
    for (let i = 0; i < 1000; i++) {
      const records = (await f.owner.machine.read(id, 0, 100)).records
      if (records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed').length === count
        && f.owner.machine.inspect(id).waitingInput) return records
      assert.equal(f.owner.machine.inspect(id).outcome, null)
      await delay(10)
    }
    assert.fail('The normal agent did not complete its requested turn')
  }
  await f.owner.machine.send(id, {id: 'first-input', content: 'First'})
  assert.match(JSON.stringify(await wait(1)), /Reply 1: First/)
  await f.reopen(); await running.catch(() => {})
  agents = new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock)
  assert.equal(await agents.open(agent.id), id)
  running = run()
  await f.owner.machine.send(id, {id: 'second-input', content: 'Second'})
  assert.match(JSON.stringify(await wait(2)), /Reply 2: Second/)
  const prompts = (await f.trace()).filter(item => item.type === 'prompt')
  assert.deepEqual(prompts.map(item => item.text), ['First', 'Second'])
  assert.equal(new Set(prompts.map(item => item.native)).size, 1)
  assert.ok((await f.trace()).filter(item => item.type === 'process').every(item => item.providerKey === false),
    'Host provider credentials must not override the borrowed native account')
  await f.owner.machine.selectInstallation(selected.id, f.owner.machine.selections[0]!.version, null)
  await f.reopen(); await running.catch(() => {})
  assert.equal(new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock).list().some(item => item.id === agent.id), false)
  assert.ok((await f.scan()).candidates.some(item => !item.installed), 'Removal does not reinstall a found executable')
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 2)
})

test('a retained machine can review and add a harness without new UI operations in its initial catalog or grants', linux, async t => {
  const missing = ["machine.user.request", "machine.user.respond", "machine.user.terminal"]
  const f = await fixture(t, new MemoryStore(), missing)
  const source = await f.owner.machine.state!.get('machine.configuration', 'source')
  const authority = await f.owner.authority.read()
  const targets = f.owner.machine.targets.filter(target => !missing.includes(target.id))
  await f.reopen()
  const review = await f.review()
  assert.deepEqual(await f.owner.authority.read(), authority, 'Review must not grant the advertised operations')
  assert.deepEqual(await f.owner.machine.state!.get('machine.configuration', 'source'), source)
  for (const id of ["machine.user.request", "machine.user.terminal"]) {
    assert.ok(review.permissions.includes(id))
    assert.ok(f.owner.machine.targets.some(target => target.id === id))
  }
  assert.deepEqual(await f.trace(), [], 'Review never launches the detected agent')
  assert.equal(f.owner.machine.selections.length, 0)
  for (const target of targets) assert.ok(f.owner.machine.targets.some(current => JSON.stringify(current) === JSON.stringify(target)), target.id)
  const receipt = await f.add(review) as {agent: string}
  await f.reopen()
  const agent = new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock).list().find(agent => agent.id === receipt.agent)
  assert.equal(agent?.available, true, JSON.stringify(new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock).pending()))
  for (const id of ["machine.user.request", "machine.user.terminal"]) assert.ok((await f.owner.authority.read()).permissions.includes(id))
  assert.deepEqual(await f.owner.machine.state!.get('machine.configuration', 'source'), source)
})

test('a failed refresh preserves the age of retained harness observations', linux, async t => {
  const f = await fixture(t)
  let at = 100, fail = false
  const discovery = new HarnessDiscovery(f.owner.machine, f.owner.manager, f.owner.authority, {now: () => at, wait: clock.wait.bind(clock)},
    join(f.root, 'workspace'), {}, async () => {
      if (fail) throw new Error('Controlled discovery loss')
      return {sources: [new LocalExecutableSource(join(f.root, 'workspace'), {PATH: join(f.home, '.local', 'bin')}, f.home)], unavailable: []}
    })
  t.after(() => discovery.close())
  await discovery.send({action: 'refresh'}, signal())
  const first = await discovery.snapshot(signal())
  assert.equal(first.observedAt, 100)
  assert.ok(first.candidates.length > 0)
  at = 200; fail = true
  await assert.rejects(discovery.send({action: 'refresh'}, signal()), /Controlled discovery loss/)
  const stale = readHarnesses(await discovery.snapshot(signal()))
  assert.equal(stale.observedAt, 100)
  assert.equal(stale.attemptedAt, 200)
  assert.equal(stale.incomplete, true)
  assert.deepEqual(stale.candidates, first.candidates, 'Loss does not delete cached observations or make them newly observed')
})

test('changed native bytes and changed host authority invalidate an Add without partial selection', linux, async t => {
  const f = await fixture(t), review = await f.review()
  const grants = await f.owner.authority.read()
  await f.owner.authority.select(grants.version, ["machine.call.read"])
  await assert.rejects(f.add(review), /review|stale/)
  assert.equal((await f.owner.manager.list()).some(item => item.selection?.package.id === 'harness'), false)
  assert.deepEqual(f.owner.machine.selections, [])
  const current = await f.review()
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// replaced\n')
  await assert.rejects(f.add(current), /changed/)
  assert.deepEqual(f.owner.machine.selections, [])
  assert.deepEqual(await f.trace(), [])
})

test('failed atomic Add restores either every selection or none after an uncertain storage acknowledgement', linux, async t => {
  for (const after of [false, true]) {
    const store = new FaultStore(), f = await fixture(t, store), review = await f.review()
    // Bundle bytes were admitted by review. The next revision is the one batch.
    store.failAt = f.owner.machine.revision; store.after = after
    await assert.rejects(f.add(review), /Injected/)
    assert.deepEqual(await f.trace(), [])
    store.failAt = Infinity
    await f.reopen()
    const harnesses = (await f.owner.manager.list()).filter(item => item.selection?.package.id === 'harness')
    assert.equal(harnesses.length, after ? 1 : 0)
    assert.equal(f.owner.machine.selections.filter(item => item.root).length, after ? 1 : 0)
    assert.equal((await f.owner.authority.read()).permissions.some(item => item.includes('harness-')), after)
  }
})

// The fixture writes a new version of the approved executable at the same path,
// as a self-updating installer does; its first statement marks a new process.
const updatedPeer = async (command: string) => {
  const source = await readFile(new URL('./fixtures/acp-peer.mjs', import.meta.url), 'utf8')
  await writeFile(command, '#!' + process.execPath + '\n' + "import {appendFileSync as mark} from 'node:fs'\n"
    + "mark(process.env.HOME + '/native.log', JSON.stringify({type: 'runtime', version: 2}) + '\\n')\n" + source, {mode: 0o700})
}
async function chats(f: Awaited<ReturnType<typeof fixture>>) {
  const agents = () => new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock)
  const runs: Promise<unknown>[] = []
  const run = (id: string) => {const work = f.owner.machine.run(id); void work.catch(() => {}); runs.push(work)}
  const wait = async (id: string, done: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 1000; i++) {if (await done()) return; await delay(10)}
    assert.fail(what + ': ' + JSON.stringify({execution: f.owner.machine.inspect(f.owner.machine.queries.latest(id)), native: await f.trace()}))
  }
  const send = async (id: string, text: string, reply: string) => {
    await agents().send(id, {id: text, content: text}, {...f.owner.assembly.limits, deadline: clock.now() + 60000})
    await wait(id, async () => JSON.stringify((await agents().history(id)).records).includes(reply)
      && f.owner.machine.inspect(f.owner.machine.queries.latest(id)).waitingInput, 'The chat did not answer ' + text)
  }
  return {agents, run, send, wait, settle: () => Promise.allSettled(runs)}
}

test('the approved installation updated in place is used from the next session without review or reopening', linux, async t => {
  const f = await fixture(t), added = await f.review(), receipt = await f.add(added) as {agent: string}
  await f.reopen()
  const c = await chats(f)
  const component = (await f.owner.manager.list()).find(item => item.selection?.package.id === 'harness')!
  const selection = f.owner.machine.selections.find(item => item.id === added.installation)!, generation = f.owner.machine.generation
  const first = await c.agents().open(receipt.agent)
  c.run(first)
  await c.send(first, 'Before update', 'Reply 1: Before update')
  const before = await c.agents().history(first)
  await updatedPeer(f.command)
  const observed = (await f.scan()).candidates.find(item => item.id === added.candidate)!
  assert.equal(observed.changes?.length, 1)
  assert.deepEqual({...observed.changes![0], at: 0}, {kind: 'updated', review: false, at: 0})
  assert.ok(Math.abs((observed.changes![0] as {at: number}).at - Date.now()) < 60000, 'The update time is when its file changed')
  assert.deepEqual(await f.owner.manager.read(component.id), component, 'The reviewed configuration is not rewritten')
  assert.deepEqual(f.owner.machine.selections.find(item => item.id === added.installation), selection)
  assert.equal(f.owner.machine.generation, generation)
  // The existing chat keeps its native session; a new one starts the new executable.
  await c.send(first, 'After update', 'Reply 2: After update')
  const second = await c.agents().start(receipt.agent, undefined, 'second-chat')
  c.run(second)
  await c.send(second, 'New chat', 'Reply 1: New chat')
  const trace = await f.trace(), prompts = trace.filter(item => item.type === 'prompt')
  assert.deepEqual(prompts.map(item => item.text), ['Before update', 'After update', 'New chat'])
  assert.equal(prompts[0].native, prompts[1].native)
  assert.equal(trace.filter(item => item.type === 'runtime').length, 1, 'Exactly the next new process ran the updated executable')
  assert.ok(trace.findIndex(item => item.type === 'runtime') < trace.findIndex(item => item.text === 'New chat'))
  assert.deepEqual((await c.agents().history(first)).records.slice(0, before.records.length), before.records)
  const record = await f.owner.machine.state!.get(componentStateNamespace(component.id, 'runtime'), 'accepted')
  const accepted = record.value as {approved: string; integrity: string; candidate: {path: string}; at: number}
  assert.equal(accepted.approved, (component.selection!.configuration as {runtime: {integrity: string}}).runtime.integrity)
  assert.equal(accepted.integrity, 'sha256:' + createHash('sha256').update(await readFile(f.command)).digest('hex'))
  assert.equal(accepted.candidate.path, f.command)
  // After reopening, the same approval keeps using the accepted executable.
  await f.reopen()
  await c.settle()
  const after = await chats(f)
  after.run(f.owner.machine.queries.latest(first))
  await after.send(first, 'After reopen', 'Reply 3: After reopen')
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').at(-1).native, prompts[0].native)
  await f.owner.machine.cancel(f.owner.machine.queries.latest(first)); await after.settle()
})

test('a command that now starts another installation asks with its reason and starts nothing until confirmed', linux, async t => {
  const f = await fixture(t), added = await f.review(), receipt = await f.add(added) as {agent: string}
  await f.reopen()
  const other = join(f.root, 'other'), moved = join(other, 'opencode')
  await mkdir(other); await writeFile(moved, await readFile(f.command), {mode: 0o700})
  await rm(f.command); await symlink(moved, f.command)
  const observed = (await f.scan()).candidates.find(item => item.id === added.candidate)!
  assert.deepEqual(observed.changes, [{kind: 'moved', review: true, from: f.command, to: moved}])
  const c = await chats(f), id = await c.agents().open(receipt.agent)
  c.run(id)
  await c.agents().send(id, {id: 'refused', content: 'Not sent'}, {...f.owner.assembly.limits, deadline: clock.now() + 60000})
  const refusal = () => (f.owner.machine.inspect(f.owner.machine.queries.latest(id)).calls.find(call => call.target?.id.endsWith('.session')
    && call.outcome?.status === 'failed'))
  await c.wait(id, async () => !!refusal(), 'The moved installation was not refused')
  assert.deepEqual(((await f.owner.machine.outcome(refusal()!.outcome!)).content as {error: {phase: string}}).error.phase, 'verify runtime')
  assert.deepEqual((await f.trace()).filter(item => item.type === 'prompt'), [], 'Nothing reached the other installation')
  const review = readHarnessReview(await f.owner.discovery.send({action: 'review-update', candidate: added.candidate}, signal()))
  assert.deepEqual(review.changes, observed.changes)
  await f.owner.machine.cancel(f.owner.machine.queries.latest(id)); await c.settle()
  await f.owner.discovery.send({action: 'update', candidate: added.candidate, review: review.review}, signal())
  await f.reopen()
  const component = (await f.owner.manager.list()).find(item => item.selection?.package.id === 'harness')!
  assert.equal((component.selection!.configuration as {runtime: {candidate: {resolved: string}}}).runtime.candidate.resolved, moved)
  assert.deepEqual((await f.scan()).candidates.find(item => item.id === added.candidate)!.changes, [])
})

test('a confirmed update refuses bytes that changed again after its review', linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const other = join(f.root, 'other'), moved = join(other, 'opencode')
  await mkdir(other); await writeFile(moved, await readFile(f.command), {mode: 0o700})
  await rm(f.command); await symlink(moved, f.command)
  await f.scan()
  const review = readHarnessReview(await f.owner.discovery.send({action: 'review-update', candidate: added.candidate}, signal()))
  const before = f.owner.machine.selections, components = await f.owner.manager.list()
  await writeFile(moved, (await readFile(moved, 'utf8')) + '\n// update two\n')
  await assert.rejects(f.owner.discovery.send({action: 'update', candidate: added.candidate, review: review.review}, signal()), /changed|stale/)
  assert.deepEqual(f.owner.machine.selections, before)
  assert.deepEqual(await f.owner.manager.list(), components)
  assert.deepEqual(await f.trace(), [])
})

test("Berry's own connector change is in effect without review and reported quietly", linux, async t => {
  const f = await fixture(t), added = await f.review(), receipt = await f.add(added) as {agent: string}
  await f.reopen()
  // A configuration reviewed with a connector this Berry no longer ships.
  const component = (await f.owner.manager.list()).find(item => item.selection?.package.id === 'harness')!
  const selected = f.owner.machine.selections.find(item => item.id === added.installation)!
  const prepared = f.owner.machine.installations.find(item => item.root === selected.preparation)!.installation
  const write = await f.owner.manager.selectionWrite(component.id, component.version, {...component.selection!,
    package: component.selection!.package.id, revision: component.selection!.package.revision,
    configuration: {...component.selection!.configuration as object, bridge: 'urn:previous-connector'}})
  await f.owner.machine.selectInstallation(selected.id, selected.version, selected.root, prepared.permissions, prepared.connections, {conditions: [], related: [write]})
  await f.reopen()
  assert.deepEqual((await f.scan()).candidates.find(item => item.id === added.candidate)!.changes, [{kind: 'connection', review: false}])
  const c = await chats(f), id = await c.agents().open(receipt.agent)
  c.run(id)
  await c.send(id, 'With the shipped connector', 'Reply 1: With the shipped connector')
  await f.owner.machine.cancel(f.owner.machine.queries.latest(id)); await c.settle()
})

// An older Berry conversation setup: the same package name at a previous
// version, prepared with the given grants, then reopened. An extra grant is
// held without the composition using it.
async function olderSetup(f: Awaited<ReturnType<typeof fixture>>, version: string, keep: (id: string) => boolean, extra: readonly string[] = []) {
  const selected = f.owner.machine.selections[0]!, prepared = f.owner.machine.installations.find(item => item.root === selected.preparation)!
  const connection = prepared.installation.connections!['acp.session']!
  const permissions = prepared.installation.permissions.filter(keep)
  const source = await readFile(new URL('./fixtures/acp-delegated-conversation.md', import.meta.url), 'utf8')
  const original = await f.owner.machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:source}], 'conversation', [], ['acp.session', ...permissions]),
    {name:prepared.package!.name, version}, prepared.package!.agents), [...permissions, ...extra], {'acp.session': connection})
  await f.owner.machine.selectInstallation(selected.id, selected.version, original)
  await f.reopen()
  return {selected, connection, permissions, original}
}

test('a newer conversation setup within the agent access is selected without review; existing conversations keep theirs', linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const {selected, connection, permissions, original} = await olderSetup(f, '12', () => true)
  const agents = new Agents(f.owner.machine, {limits:f.owner.assembly.limits}, clock)
  const session = await agents.open(agents.list()[0]!.id), target = f.owner.machine.inspect(session).target
  const grants = await f.owner.authority.read(), generation = f.owner.machine.generation
  assert.deepEqual((await f.scan()).candidates.find(item => item.id === added.candidate)!.changes, [])
  const next = f.owner.machine.selections.find(item => item.id === selected.id)!
  assert.notEqual(next.preparation, original)
  const upgraded = f.owner.machine.installations.find(item => item.root === next.preparation)!
  assert.equal(upgraded.package?.version, '15')
  assert.equal(upgraded.available, true, upgraded.reason)
  assert.deepEqual([...upgraded.installation.permissions].sort(), [...permissions].sort())
  assert.deepEqual(upgraded.installation.connections, {'acp.session': connection})
  assert.equal(f.owner.machine.generation, generation, 'Selected without reopening')
  assert.deepEqual(await f.owner.authority.read(), grants)
  assert.deepEqual(f.owner.machine.inspect(session).target, target)
  assert.ok(agents.list().some(item => item.available && item.selection?.preparation === next.preparation))
  assert.deepEqual(await f.trace(), [])
})

for (const version of ['1','9']) test(`a version-${version} setup needing more access asks; the reviewed upgrade preserves the original preparation and its grants`, linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const presentation = ["machine.ui.publish", "machine.ui.send", "machine.session.read", "machine.session.state.read", "machine.session.state.write"]
  const missing = ["machine.catalog.read", "machine.session.read", ...version === '1' ? presentation : []]
  const {selected, connection, permissions, original} = await olderSetup(f, version, id => !missing.includes(id))
  const agents = new Agents(f.owner.machine, {limits:f.owner.assembly.limits}, clock)
  const session = await agents.open(agents.list()[0]!.id), target = f.owner.machine.inspect(session).target
  const candidate = (await f.scan()).candidates.find(item => item.id === added.candidate)!
  const change = candidate.changes?.find(item => item.kind === 'setup') as {review: boolean; access: readonly {id: string; title: string}[]}
  assert.equal(change?.review, true, 'A setup that adds access needs the person even when the native executable is unchanged')
  assert.deepEqual(change.access.map(item => item.id).sort(), [...new Set(missing)].sort())
  assert.ok(change.access.every(item => item.title.length > 0))
  assert.equal(f.owner.machine.selections.find(item => item.id === selected.id)!.preparation, original, 'Nothing is selected without the person')
  const before = await f.owner.authority.read()
  const review = readHarnessReview(await f.owner.discovery.send({action:'review-update', candidate:candidate.id}, signal()))
  assert.deepEqual(review.changes, candidate.changes)
  assert.deepEqual(await f.owner.authority.read(), before, 'Review itself grants nothing')
  for(const id of [...presentation, "machine.catalog.read"])assert.ok(review.permissions.includes(id))
  assert.ok(review.permissions.includes(connection), 'File delivery is an explicit reviewed grant')
  await f.owner.discovery.send({action:'update', candidate:candidate.id, review:review.review}, signal())
  await f.reopen()
  const next = f.owner.machine.selections.find(item => item.id === selected.id)!
  assert.notEqual(next.preparation, original)
  assert.equal(f.owner.machine.installations.find(item => item.root === next.preparation)?.package?.version, '15')
  assert.deepEqual(f.owner.machine.installations.find(item => item.root === next.preparation)?.installation.connections,
    {'acp.session': connection}, 'The new selection must use the file-capable binding')
  assert.deepEqual(f.owner.machine.inspect(session).target, target)
  assert.deepEqual(f.owner.machine.installations.find(item => item.root === original)?.installation.permissions, permissions)
  assert.deepEqual((await f.scan()).candidates.find(item => item.id === candidate.id)!.changes, [])
  assert.deepEqual(await f.trace(), [], 'A package update never starts inference or replays a conversation')
})

// Incident 2026-10-17: Claude Code and Codex prepared by an earlier setup held
// grants of machine Tools the app had since renamed, so their reviewed update
// refused itself as needing access that is no longer granted.
test('an earlier setup\'s grant of a machine Tool the app no longer supplies is dropped by its reviewed upgrade', linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const ceiling = await f.owner.authority.read()
  await f.owner.authority.select(ceiling.version, [...ceiling.permissions, 'machine.retired.read'])
  const {selected, original} = await olderSetup(f, '13', id => id !== 'machine.session.read', ['machine.retired.read'])
  const candidate = (await f.scan()).candidates.find(item => item.id === added.candidate)!
  const change = candidate.changes?.find(item => item.kind === 'setup') as {review: boolean; access: readonly {id: string}[]}
  assert.deepEqual([change.review, change.access.map(item => item.id)], [true, ['machine.session.read']], 'Only the capability the setup now needs is asked for')
  const review = readHarnessReview(await f.owner.discovery.send({action:'review-update', candidate:candidate.id}, signal()))
  assert.equal(review.permissions.includes('machine.retired.read'), false)
  await f.owner.discovery.send({action:'update', candidate:candidate.id, review:review.review}, signal())
  await f.reopen()
  const next = f.owner.machine.selections.find(item => item.id === selected.id)!
  const upgraded = f.owner.machine.installations.find(item => item.root === next.preparation)!
  assert.notEqual(next.preparation, original)
  assert.equal(upgraded.available, true, upgraded.reason)
  assert.equal(upgraded.installation.permissions.includes('machine.retired.read'), false)
})

test('several changes are reported together; only those needing the person ask', linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  await olderSetup(f, '1', id => id !== 'machine.catalog.read')
  await updatedPeer(f.command)
  const updated = (await f.scan()).candidates.find(item => item.id === added.candidate)!.changes!
  assert.deepEqual(updated.map(change => [change.kind, change.review]), [['updated', false], ['setup', true]])
  const other = join(f.root, 'other'), moved = join(other, 'opencode')
  await mkdir(other); await writeFile(moved, await readFile(f.command), {mode: 0o700})
  await rm(f.command); await symlink(moved, f.command)
  const both = (await f.scan()).candidates.find(item => item.id === added.candidate)!.changes!
  assert.deepEqual(both.map(change => [change.kind, change.review]), [['moved', true], ['setup', true]])
})

for(const format of ['json-render','a2ui']) test(`discovered native agent publishes ${format} and receives an exact session action after restart`, linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const agents = new Agents(f.owner.machine, {limits:f.owner.assembly.limits}, clock)
  const id = await agents.open(agents.list()[0]!.id)
  let running = f.owner.machine.run(id); void running.catch(() => {})
  const wait = async (predicate: () => Promise<boolean>) => {
    for(let i=0;i<1000;i++){
      if(await predicate())return
      const ended=f.owner.machine.inspect(id).outcome
      assert.equal(ended,null,ended ? JSON.stringify(await f.owner.machine.outcome(ended)) : '')
      await delay(10)
    }
    assert.fail('The native UI journey did not complete: '+JSON.stringify(f.owner.machine.inspect(id)))
  }
  const prompt=format==='a2ui' ? 'berry-a2ui' : 'berry-ui'
  await f.owner.machine.send(id,{id:'ui-request',content:prompt})
  await wait(async()=> (await f.trace()).some(item=>item.type==='catalog-ui') && f.owner.machine.inspect(id).waitingInput)
  const observed = (await f.trace()).find(item=>item.type==='catalog-ui')
  const records = await f.owner.machine.read(id,0,128)
  assert.ok(records.records.some(record=>JSON.stringify(record.content).includes(observed.source.surface)))
  const publications = f.owner.machine.inspect(id).calls.filter(call=>call.target?.id==="machine.ui.publish")
  assert.equal(publications.length,1);assert.equal(publications[0]!.outcome?.status,'completed')
  assert.ok(f.owner.machine.inspect(id).calls.some(call=>call.target?.definition.name==='load'))
  await f.reopen();await running.catch(()=>{})
  const ui = f.owner.host.channels(f.owner.machine).find(item=>item.name==='ui')!
  const request = {operation:'act',machineId:f.owner.machine.id,generation:f.owner.machine.generation,
    source:observed.source as SurfaceReference,action:'reply',input:format==='a2ui'
      ? {message:{version:'v0.9.1',action:{name:'reply',surfaceId:'note',sourceComponentId:'send',timestamp:new Date().toISOString(),context:{content:'Original form submission'}}},metadata:{}}
      : {content:'Original form submission'},requestId:'native-form-action'}
  const accepted = await ui.send!(request,signal()) as {executionId:string}
  assert.equal((await f.owner.machine.run(accepted.executionId)).status,'completed')
  running=f.owner.machine.run(id);void running.catch(()=>{})
  await wait(async()=> (await f.trace()).filter(item=>item.type==='prompt').length===2 && f.owner.machine.inspect(id).waitingInput)
  assert.deepEqual((await f.trace()).filter(item=>item.type==='prompt').map(item=>item.text),[prompt,'Original form submission'])
  assert.equal((await f.trace()).filter(item=>item.type==='catalog-ui').length,1)
  assert.deepEqual(await ui.send!(request,signal()),accepted,'The same UI request retains the original receipt')
  const refused=await ui.send!({...request,requestId:'second-native-form-action'},signal()) as {refused:string}
  assert.match(refused.refused,/allowance|exhaust|uses/i)
  await f.owner.machine.send(id,{id:'large-permission',content:'permission-large'})
  await wait(async()=>f.owner.machine.inspect(id).calls.some(call=>call.target?.id==="machine.user.request" && call.outcome?.status==='completed'))
  const approval=(await f.owner.machine.details(id)).calls.find(call=>call.target?.id==="machine.user.request")!
  // However large its original request, a permission is the component's plain question.
  const question=await f.owner.machine.value(approval.args!) as {question:string;details:string;options:{id:string;label:string}[]}
  assert.match(question.question,/^Allow .+ to do this\?$/)
  assert.equal(question.details,'Write a controlled fixture file')
  assert.deepEqual(question.options,[{id:'choice_0',label:'Write file'},{id:'choice_1',label:'Do not write'}])
  assert.equal((await f.trace()).filter(item=>item.type==='permission').length,0,'Displaying the question cannot approve the request')
  const activity=async()=>{
    const records=[]
    for(let after=0;;){const page=await f.owner.machine.read(id,after,128);records.push(...page.records);if(!page.more)break;after=page.cursor}
    return (records.map(record=>record.content as {type?:string;state?:string}).filter(content=>content.type==='conversation.activity').at(-1))?.state
  }
  assert.equal(await activity(),'waiting','An open question waits for the person; the agent is not working')
  const permissionAction=await ui.send!({operation:'act',machineId:f.owner.machine.id,generation:f.owner.machine.generation,
    source:approval.outcome!.content as SurfaceReference,action:'answer',input:{status:'answered',selected:['choice_1'],text:''},requestId:'decline-large-operation'},signal()) as {executionId:string}
  assert.equal((await f.owner.machine.run(permissionAction.executionId)).status,'completed')
  // An open question also waits for input; the agent's received answer is the witness.
  await wait(async()=>(await f.trace()).some(item=>item.type==='permission'))
  assert.deepEqual((await f.trace()).filter(item=>item.type==='permission').map(item=>item.outcome),[{outcome:'selected',optionId:'no'}])
  await f.owner.machine.cancel(id);await running
})
