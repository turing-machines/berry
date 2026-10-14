import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse} from 'yaml'
import {LocalExecutableSource} from '../adapters/discovery/locations.ts'
import {HarnessDiscovery} from '../composition/harnesses.ts'
import {HostComponents} from '../composition/components.ts'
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
  assert.equal(review.application,'new-instances')
  const receipt=await f.add(review) as {agent:string;application:string}
  assert.equal(receipt.application,'new-instances')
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

test('a reviewed runtime update continues both existing chats with their original native sessions and grants', linux, async t => {
  const f = await fixture(t), added = await f.review(), receipt = await f.add(added) as {agent: string}
  await f.reopen()
  const oldSelection = f.owner.machine.selections.find(item => item.id === added.installation)!
  const oldPreparation = f.owner.machine.installations.find(item => item.root === oldSelection.preparation)!
  const permissions = await f.owner.authority.read()
  const agents = () => new Agents(f.owner.machine, {limits: f.owner.assembly.limits}, clock)
  const original = await agents().open(receipt.agent)
  const second = await agents().start(receipt.agent, undefined, 'second-chat')
  const runs: Promise<unknown>[] = []
  const run = (id: string) => {const work = f.owner.machine.run(id); void work.catch(() => {}); runs.push(work)}
  const wait = async (id: string, expected: string) => {
    for (let i = 0; i < 1000; i++) {
      const records = (await agents().history(id)).records
      if (JSON.stringify(records).includes(expected) && f.owner.machine.inspect(f.owner.machine.queries.latest(id)).waitingInput) return records
      await delay(10)
    }
    assert.fail('The original chat did not finish: ' + expected)
  }
  for (const [index, id] of [original, second].entries()) {
    run(id)
    await agents().sendInput(id, {id: 'before-' + index, content: 'Before update ' + index}, {...f.owner.assembly.limits, deadline: clock.now() + 60000})
    await wait(id, 'Reply 1: Before update ' + index)
  }
  const retained = await Promise.all([original, second].map(id => agents().history(id)))
  const beforeUpdateTrace = await f.trace()
  const targets = [original, second].map(id => f.owner.machine.inspect(id).target)
  await f.owner.machine.state!.set('user-notes', 'note', 0, 'Keep independent user data')
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// native runtime update\n')
  const changed = (await f.scan()).candidates.find(item => item.id === added.candidate)!
  assert.equal(changed.installed, receipt.agent)
  assert.equal(changed.changed, true)
  const review = readHarnessReview(await f.owner.discovery.send({action: 'review-update', candidate: changed.id}, signal()))
  assert.equal(review.operation, 'update')
  assert.deepEqual(await f.trace(), beforeUpdateTrace, 'Observation and review cannot run either native version')
  await f.owner.discovery.send({action: 'update', candidate: changed.id, review: review.review}, signal())
  assert.deepEqual(await f.owner.authority.read(), permissions)
  assert.equal(f.owner.machine.selections.find(item => item.id === added.installation)!.preparation, undefined)
  assert.deepEqual(await Promise.all([original, second].map(id => agents().history(id))), retained)
  await f.reopen()
  await Promise.allSettled(runs)
  const agent = agents().list().find(item => item.id === receipt.agent)!
  assert.equal(agent.available, true, agent.reason)
  assert.notEqual(agent.selection?.preparation, oldSelection.preparation)
  assert.equal(agent.selection?.id, oldSelection.id)
  assert.equal(agent.selection?.root, oldSelection.root, 'Connection updates keep the exact behavioral package')
  for (const [index, id] of [original, second].entries()) {
    assert.deepEqual(f.owner.machine.inspect(id).target, targets[index])
    assert.deepEqual((await agents().history(id)).records, retained[index]!.records)
  }
  assert.deepEqual(f.owner.machine.installations.find(item => item.root === oldSelection.preparation)?.installation, oldPreparation.installation)
  assert.equal((await f.owner.machine.state!.get('user-notes', 'note')).value, 'Keep independent user data')
  assert.deepEqual(await f.owner.authority.read(), permissions)
  assert.equal((await f.scan()).candidates.find(item => item.id === changed.id)!.changed, false)
  await agents().applySelectedSettings()
  for (const [index, id] of [original, second].entries()) {
    assert.equal(agents().instance(id).available, true)
    const next = f.owner.machine.queries.latest(id)
    assert.notEqual(next, id)
    assert.equal(f.owner.machine.queries.first(next), id)
    run(next)
    await agents().sendInput(id, {id: 'after-' + index, content: 'After update ' + index}, {...f.owner.assembly.limits, deadline: clock.now() + 60000})
    const records = await wait(id, 'Reply 2: After update ' + index)
    assert.deepEqual(records.slice(0, retained[index]!.records.length), retained[index]!.records)
    await f.owner.machine.cancel(next)
  }
  await Promise.allSettled(runs)
  const prompts = (await f.trace()).filter(item => item.type === 'prompt')
  assert.deepEqual(prompts.map(item => item.text), ['Before update 0', 'Before update 1', 'After update 0', 'After update 1'])
  assert.equal(prompts[0].native, prompts[2].native)
  assert.equal(prompts[1].native, prompts[3].native)
  assert.notEqual(prompts[0].native, prompts[1].native)
})

test('runtime update review refuses changed bytes or revoked access without replacing the selected agent', linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// update one\n')
  await f.scan()
  const review = readHarnessReview(await f.owner.discovery.send({action: 'review-update', candidate: added.candidate}, signal()))
  const before = f.owner.machine.selections, components = await f.owner.manager.list()
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// update two\n')
  await assert.rejects(f.owner.discovery.send({action: 'update', candidate: added.candidate, review: review.review}, signal()), /changed|stale/)
  assert.deepEqual(f.owner.machine.selections, before)
  assert.deepEqual(await f.owner.manager.list(), components)
  await f.scan()
  const current = readHarnessReview(await f.owner.discovery.send({action: 'review-update', candidate: added.candidate}, signal()))
  const authority = await f.owner.authority.read()
  await f.owner.authority.select(authority.version, authority.permissions.filter(item => item !== "machine.call.send"))
  await assert.rejects(f.owner.discovery.send({action: 'update', candidate: added.candidate, review: current.review}, signal()), /no longer granted/)
  assert.deepEqual(f.owner.machine.selections, before)
  assert.deepEqual(await f.owner.manager.list(), components)
  assert.deepEqual(await f.trace(), [])
})

for (const version of ['1','2','3','4','5','6','7','8','9']) test(`reviewed version-${version} presentation upgrade preserves the original preparation and never silently restores revoked access`, linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const selected = f.owner.machine.selections[0]!, prepared = f.owner.machine.installations.find(item => item.root === selected.preparation)!
  const presentation = ["machine.ui.publish", "machine.instance.send", "machine.instance.read", "machine.instance.state.read", "machine.instance.state.write"]
  const prior = (id: string) => id!=="machine.catalog.read" && id!=="machine.instance.read" && (version!=='1' || !presentation.includes(id))
  const connection = prepared.installation.connections!['acp.session']!
  const permissions = prepared.installation.permissions.filter(prior)
  const source = await readFile(new URL('./fixtures/acp-delegated-conversation.md', import.meta.url), 'utf8')
  const ceiling = await f.owner.authority.read()
  await f.owner.authority.select(ceiling.version, ceiling.permissions.filter(prior))
  await f.reopen()
  const original = await f.owner.machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:source}], 'conversation', [], ['acp.session', ...permissions]),
    {name:prepared.package!.name, version}, prepared.package!.agents), permissions, {'acp.session': connection})
  await f.owner.machine.selectInstallation(selected.id, selected.version, original)
  await f.reopen()
  const agents = new Agents(f.owner.machine, {limits:f.owner.assembly.limits}, clock)
  const instance = await agents.open(agents.list()[0]!.id), target = f.owner.machine.inspect(instance).target
  const candidate = (await f.scan()).candidates.find(item => item.id === added.candidate)!
  assert.equal(candidate.changed, true, 'A package update is visible even when the native executable is unchanged')
  const before = await f.owner.authority.read()
  const review = readHarnessReview(await f.owner.discovery.send({action:'review-update', candidate:candidate.id}, signal()))
  assert.deepEqual(await f.owner.authority.read(), before, 'Review itself grants nothing')
  for(const id of [...presentation, "machine.catalog.read"])assert.ok(review.permissions.includes(id))
  assert.ok(review.permissions.includes(connection), 'File delivery is an explicit reviewed grant')
  await f.owner.discovery.send({action:'update', candidate:candidate.id, review:review.review}, signal())
  await f.reopen()
  const next = f.owner.machine.selections.find(item => item.id === selected.id)!
  assert.notEqual(next.preparation, original)
  assert.equal(f.owner.machine.installations.find(item => item.root === next.preparation)?.package?.version, '10')
  assert.deepEqual(f.owner.machine.installations.find(item => item.root === next.preparation)?.installation.connections,
    {'acp.session': connection}, 'The new selection must use the file-capable binding')
  assert.deepEqual(f.owner.machine.inspect(instance).target, target)
  assert.deepEqual(f.owner.machine.installations.find(item => item.root === original)?.installation.permissions, permissions)
  assert.equal((await f.scan()).candidates.find(item => item.id === candidate.id)!.changed, false)
  assert.deepEqual(await f.trace(), [], 'A package update never starts inference or replays a conversation')
})

for(const format of ['json-render','a2ui']) test(`discovered native agent publishes ${format} and receives an exact instance action after restart`, linux, async t => {
  const f = await fixture(t), added = await f.review()
  await f.add(added); await f.reopen()
  const agents = new Agents(f.owner.machine, {limits:f.owner.assembly.limits}, clock)
  const id = await agents.open(agents.list()[0]!.id)
  let running = f.owner.machine.run(id); void running.catch(() => {})
  const wait = async (predicate: () => Promise<boolean>) => {
    for(let i=0;i<1000;i++){
      if(await predicate())return
      assert.equal(f.owner.machine.inspect(id).outcome,null)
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
  const question=await f.owner.machine.value(approval.args!) as {details:string;fields:{choices:{value:string;label:string}[]}[]}
  assert.ok(question.details.length>2000)
  assert.equal(JSON.parse(question.details).rawInput.content,'Exact proposed content: '+'🍓'.repeat(1500)+' end-of-operation')
  assert.deepEqual(question.fields[0]!.choices.map(choice=>choice.value),['choice_0','choice_1'])
  assert.equal((await f.trace()).filter(item=>item.type==='permission').length,0,'Displaying details cannot approve the request')
  const permissionAction=await ui.send!({operation:'act',machineId:f.owner.machine.id,generation:f.owner.machine.generation,
    source:approval.outcome!.content as SurfaceReference,action:'answer',input:{action:'accept',values:{permission:'choice_1'}},requestId:'decline-large-operation'},signal()) as {executionId:string}
  assert.equal((await f.owner.machine.run(permissionAction.executionId)).status,'completed')
  await wait(async()=>f.owner.machine.inspect(id).waitingInput)
  assert.deepEqual((await f.trace()).filter(item=>item.type==='permission').map(item=>item.outcome),[{outcome:'selected',optionId:'no'}])
  await f.owner.machine.cancel(id);await running
})
