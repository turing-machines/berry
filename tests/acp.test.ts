import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {discoverRuntimes, inspectRuntime} from '../adapters/discovery/executables.ts'
import {readACPConfiguration} from '../components/acp/configuration.ts'
import {ACPResource} from '../components/acp/resource.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import type {ComponentState} from '../components/contracts.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Json} from '../machine/memory/value.ts'
import type {Message, Port, Update} from '../machine/ports/port.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {Communication} from '../composition/communication.ts'
import {UIHost} from '../composition/ui-host.ts'
import {instanceTools} from '../composition/instance.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import {errorDiagnostic} from '../utils/error.ts'
import {readActivityReport} from '../machine/ports/report.ts'

const clock = new SystemClock(), linux = {skip: process.platform !== 'linux'}
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-acp-')), home = join(root, 'home'), directory = join(root, 'workspace'), bin = join(root, 'bin')
  await Promise.all([mkdir(home), mkdir(directory), mkdir(bin)])
  const command = join(bin, 'controlled-acp')
  await writeFile(command, '#!' + process.execPath + '\n' + await readFile(new URL('./fixtures/acp-peer.mjs', import.meta.url), 'utf8'), {mode: 0o700})
  const scope = {platform: process.platform, paths: [bin], workspace: directory}, signal = new AbortController().signal
  const profiles = [{id: 'controlled', title: 'Independent ACP peer', commands: {[process.platform]: ['controlled-acp']}, args: []}]
  const discovered = await discoverRuntimes(profiles, scope, signal)
  const runtime = await inspectRuntime(discovered.candidates[0]!, scope, profiles, signal)
  const configuration = readACPConfiguration({runtime, cwd: directory, home, seconds: 15})
  const workspace = new Workspace(directory), store = new MemoryStore(), history = await History.open(store, () => 'acp-controlled'), state = new State(history)
  const computer = new LocalComputerResource('computer', {...environment, ACP_TEST_SECRET: 'never-inherit', NODE_OPTIONS: '--no-warnings'}, clock, undefined, undefined, join(root, 'owners'), workspace)
  const resources: ACPResource[] = []
  const open = (owner: ComponentState = state) => {const resource = new ACPResource('acp', computer, configuration, directory, owner); resources.push(resource); return resource}
  const resource = open()
  t.after(async () => {for (const item of resources) await item.close(); await computer.close(); await workspace.close(); await history.close(); await rm(root, {recursive: true, force: true})})
  const trace = async () => (await readFile(join(home, 'native.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const tool = (resource: ACPResource) => {const binding = resource.binding; assert.ok('tool' in binding); return binding.tool}
  return {root, home, configuration, computer, resource, history, state, store, open, tool, trace, directory, command}
}

function port(signal: AbortSignal, onEmit?: (value: Json) => void) {
  const events: (Message & Update)[] = [], input: Message[] = []
  let waiting: {resolve(message: Message): void; reject(error: Error): void} | undefined
  signal.addEventListener('abort', () => {waiting?.reject(new Error('Input closed')); waiting = undefined}, {once: true})
  const send = (content: Json) => {const message = {id: 'input-' + events.length, content}; if (waiting) {waiting.resolve(message); waiting = undefined} else input.push(message)}
  const io: Port = {
    emit: async value => {events.push(value); onEmit?.(value.content); return events.length},
    emitBatch: async values => Promise.all(values.map(value => io.emit(value))),
    receive: async () => {signal.throwIfAborted(); assert.equal(waiting, undefined); return input.shift() ?? new Promise<Message>((resolve, reject) => {waiting = {resolve, reject}})},
  }
  return {events, send, io}
}

test('ACP text uses exact native continuity, inert loaded history and selective environment across process reopen', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, one = port(signal)
  const first = await f.tool(f.resource).execute({text: 'First'}, {id: 'first', signal, port: one.io})
  assert.deepEqual(first.content, {session: 'first', text: 'Reply 1: First', result: {stopReason: 'end_turn'}})
  await f.resource.close()
  // Reconstruction from the same accepted History, not a second session store.
  const restored = new State(f.history), resource = f.open(restored), two = port(signal)
  const second = await f.tool(resource).execute({text: 'Second', session: 'first'}, {id: 'second', signal, port: two.io})
  assert.deepEqual(second.content, {session: 'first', text: 'Reply 2: Second', result: {stopReason: 'end_turn'}})
  assert.ok(two.events.some(event => (event.content as {phase?: string}).phase === 'history'))
  const trace = await f.trace(), prompts = trace.filter(event => event.type === 'prompt')
  assert.equal(prompts.length, 2); assert.equal(prompts[0].native, prompts[1].native)
  assert.ok(trace.filter(event => event.type === 'process').every(event => !event.sentinel && !event.injected))
  assert.equal((await f.state.get('sessions', 'first')).value && ((await f.state.get('sessions', 'first')).value as {pending: Json}).pending, null)
  await assert.rejects(f.tool(resource).execute({text: 'Foreign', session: 'native-other'}, {id: 'foreign', signal, port: two.io}), /continuity/)
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 2)
})

test('native permission accepts only a current once option; stale and permanent replies cannot authorize it', linux, async t => {
  const f = await fixture(t), controller = new AbortController()
  const channel = port(controller.signal, value => {
    const event = value as {type: string; request: string; options: {optionId: string}[]}
    if (event.type === 'acp.permission') {
      assert.deepEqual(event.options.map(option => option.optionId), ['yes', 'no'])
      channel.send({type: event.type, request: 'older', option: 'yes'})
      channel.send({type: event.type, request: event.request, option: 'forever'})
      channel.send({type: event.type, request: event.request, option: 'no'})
    }
  })
  const result = await f.tool(f.resource).execute({text: 'permission'}, {id: 'permission', signal: controller.signal, port: channel.io})
  assert.equal((result.content as {text: string}).text, 'Permission: no')
  assert.equal(channel.events.filter(event => (event.content as {type: string}).type === 'acp.input_refused').length, 2)
  assert.deepEqual((await f.trace()).filter(event => event.type === 'permission').map(event => event.outcome), [{outcome: 'selected', optionId: 'no'}])
})

test('lost prompt, wrong-session update and oversized protocol frame keep continuity blocked without replay', linux, async t => {
  for (const text of ['loss', 'foreign', 'overflow']) {
    const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
    await assert.rejects(f.tool(f.resource).execute({text}, {id: 'original', signal, port: channel.io}), /continuity/)
    if (text === 'loss') assert.match(JSON.stringify(channel.events), /Partial before loss/)
    const resource = f.open(new State(f.history))
    await assert.rejects(f.tool(resource).execute({text: 'Never dispatch', session: 'original'}, {id: 'later', signal, port: channel.io}), /continuity/)
    assert.equal(await f.tool(resource).recover!({text}, {id: 'original', signal, port: channel.io}), undefined)
    assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 1)
    assert.equal(((await f.state.get('sessions', 'original')).value as {pending: string}).pending, 'original')
  }
})

test('unsupported native continuation retains the handshake and refuses before opening or prompting', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
  await writeFile(join(f.home, 'no-resume'), '')
  await assert.rejects(f.tool(f.resource).execute({text: 'Never send'}, {id: 'unsupported', signal, port: channel.io}), /continuity/)
  assert.equal(channel.events.length, 1)
  assert.equal((channel.events[0]!.content as {type: string}).type, 'acp.initialized')
  assert.deepEqual((await f.trace()).map(event => event.type), ['process'])
})

test('State refusal before native ID retention never sends the prompt; candidate replacement never launches', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
  let writes = 0
  const resource = f.open({get: (...args) => f.state.get(...args), keys: (...args) => f.state.keys(...args), set: async (...args) => {
    if (++writes === 2) throw new Error('Controlled State admission failure')
    return f.state.set(...args)
  }})
  await assert.rejects(f.tool(resource).execute({text: 'Never dispatch'}, {id: 'refused', signal, port: channel.io}), /continuity/)
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 0)
  assert.equal((await f.trace()).filter(event => event.type === 'new').length, 1)
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// changed\n')
  await assert.rejects(f.tool(f.resource).execute({text: 'Changed'}, {id: 'changed', signal, port: channel.io}), /continuity/)
  assert.equal((await f.trace()).filter(event => event.type === 'process').length, 1)
})

test('native authentication refusal retains its boundary and protocol code without external messages or credentials', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
  await assert.rejects(f.tool(f.resource).execute({text: 'auth-required'}, {id: 'native-auth', signal, port: channel.io}), error => {
    const diagnostic = errorDiagnostic(error)
    assert.equal(diagnostic.cause?.code, -32000)
    assert.match(diagnostic.cause!.message, /native prompt: native sign-in required/)
    assert.doesNotMatch(JSON.stringify(diagnostic), /fixture-private|Native secret/)
    return true
  })
  await assert.rejects(f.tool(f.resource).execute({text: 'Never repeat', session: 'native-auth'}, {id: 'blocked', signal, port: port(signal).io}), /continuity/)
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 1)
})

test('competing continuation cannot overlap the original native claim; cancellation does not replay', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, first = port(signal)
  await f.tool(f.resource).execute({text: 'First'}, {id: 'first', signal, port: first.io})
  const controller = new AbortController(), channel = port(controller.signal)
  const running = f.tool(f.resource).execute({text: 'hanging', session: 'first'}, {id: 'active', signal: controller.signal, port: channel.io})
  void running.catch(() => {})
  for (let i = 0; i < 500 && !(await f.trace()).some(event => event.text === 'hanging'); i++) await delay(10)
  assert.ok((await f.trace()).some(event => event.text === 'hanging'))
  await assert.rejects(f.tool(f.open()).execute({text: 'Racing', session: 'first'}, {id: 'racer', signal, port: first.io}), /continuity/)
  controller.abort()
  const result = await running
  assert.equal((result.content as {result: {stopReason: string}}).result.stopReason, 'cancelled')
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 2)
  assert.equal((await f.trace()).filter(event => event.type === 'cancel').length, 1)
})

test('the shipped ACP conversation uses actual Control, UI permission actions and retained Agents across restart', linux, async t => {
  const f = await fixture(t), code = new JavaScript(), runs: Promise<unknown>[] = []
  const permissions = ['acp.prompt', 'read_call', 'send_call', 'cancel_call', 'request_user_input']
  let store = new MemoryStore(), ui!: UIHost, resource!: ACPResource
  const open = () => compose(store, machine => {
    resource = f.open({get: (collection, key) => machine.state!.get('acp-' + collection, key),
      set: (collection, key, version, value, signal) => machine.state!.set('acp-' + collection, key, version, value, signal),
      keys: (collection, ...args) => machine.state!.keys('acp-' + collection, ...args)})
    ui = new UIHost(machine, clock)
    return [resource.binding, ...new Communication(machine, clock, permissions).bindings, ...ui.bindings, ...instanceTools(machine, ui.instanceScope)]
  }, 4, {clock, load: compositionLoader(new ModelCatalog([]), permissions, code)})
  let machine = await open()
  t.after(async () => {await resource.close(); await machine.close(); await Promise.allSettled(runs); await ui.close(); await code.close()})
  const source = await readFile(new URL('../bundles/acp/conversation.md', import.meta.url), 'utf8')
  const bundle = packageBundle(buildComposition([{path: 'conversation.md', content: source}], 'conversation', [], permissions),
    {name: 'test/acp-conversation', version: '1'}, {conversation: {title: 'Harness', description: 'Controlled ACP conversation', entry: 'conversation'}})
  const root = await machine.prepare(bundle, permissions)
  await machine.selectInstallation('acp-conversation', 0, root)
  const limits = {calls: 256, steps: 2048, concurrency: 4, timeout: 60000}
  let agents = new Agents(machine, {limits}, clock)
  const agent = agents.list()[0]!, id = await agents.open(agent.id)
  const start = () => runs.push(machine.run(id).catch(error => {if (machine.available) throw error}))
  const waitFor = async (predicate: () => Promise<boolean>) => {
    for (let i = 0; i < 1000; i++) {
      if (await predicate()) return
      assert.equal(machine.inspect(id).outcome, null, JSON.stringify(machine.inspect(id).outcome))
      await delay(10)
    }
    assert.fail('ACP conversation did not reach the expected observation: ' + JSON.stringify(machine.inspect(id)))
  }
  const replies = async () => (await machine.read(id, 0, 100)).records.filter(record => record.direction === 'output'
    && (record.content as {type?: string}).type === 'response.completed')
  start()
  await machine.send(id, {id: 'one', content: 'First'})
  await waitFor(async () => (await replies()).length === 1 && machine.inspect(id).waitingInput)
  assert.match(JSON.stringify(await replies()), /Reply 1: First/)
  await machine.send(id, {id: 'approval', content: 'permission'})
  let publication: SurfaceReference | undefined
  await waitFor(async () => {
    const call = machine.inspect(id).calls.find(call => call.target?.id === 'request_user_input' && call.outcome?.status === 'completed')
    publication = call?.outcome?.content as SurfaceReference | undefined
    return !!publication
  })
  const action = await ui.resource.send!({operation: 'act', machineId: machine.id, generation: machine.generation, source: publication!, action: 'answer',
    input: {status: 'answered', selected: ['choice_1'], text: ''}, requestId: 'decline-native-write'}, new AbortController().signal) as {executionId: string}
  assert.equal((await machine.run(action.executionId)).status, 'completed')
  await waitFor(async () => (await replies()).length === 2 && machine.inspect(id).waitingInput)
  assert.match(JSON.stringify(await replies()), /Permission: no/)
  await resource.close(); await machine.close(); await Promise.allSettled(runs); await ui.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open(); agents = new Agents(machine, {limits}, clock)
  assert.equal(await agents.open(agent.id), id)
  start()
  await machine.send(id, {id: 'three', content: 'Third'})
  await waitFor(async () => (await replies()).length === 3 && machine.inspect(id).waitingInput)
  assert.match(JSON.stringify(await replies()), /Reply 3: Third/)
  const prompts = (await f.trace()).filter(event => event.type === 'prompt')
  assert.deepEqual(prompts.map(event => event.text), ['First', 'permission', 'Third'])
  assert.equal(new Set(prompts.map(event => event.native)).size, 1)
  assert.equal((await agents.instances()).items.length, 1)
  await machine.send(id, {id: 'rich', content: 'rich'})
  await waitFor(async () => (await machine.read(id, 0, 100)).records.some(record => record.content === 'Live final'))
  assert.ok(!(await replies()).some(record => (record.content as {response: {content: string}}).response.content === 'Live final answer.'), 'Partial text is observable before native completion')
  await waitFor(async () => machine.inspect(id).waitingInput && (await replies()).length === 5)
  const outputs = (await machine.read(id, 0, 100)).records.filter(record => record.direction === 'output')
  const reports = outputs.flatMap(record => {const report = readActivityReport(record.content); return report ? [report] : []})
  assert.equal(reports.length, 4)
  assert.equal(reports[2]!.title, 'Update example', 'Null native updates preserve preceding fields')
  assert.equal(reports[2]!.status, 'completed')
  assert.deepEqual(reports[2]!.changes, [{path: '/example.txt', before: 'before', after: 'after'}])
  assert.deepEqual(reports[3]!.steps, [{text: 'Review example', status: 'completed'}])
  assert.ok(!(await replies()).some(record => JSON.stringify(record.content).includes('Historical:')))
  assert.deepEqual((await replies()).slice(-2).map(record => (record.content as {response: {content: string}}).response.content), ['Before work.', 'Live final answer.'])
  await machine.send(id, {id: 'loss', content: 'loss'})
  await waitFor(async () => (await replies()).length === 7 && machine.inspect(id).waitingInput)
  assert.deepEqual((await replies()).slice(-2).map(record => (record.content as {response: {content: string}}).response.content),
    ['Partial before loss', 'The native turn could not be completed with confirmed continuity. See Activity for the original events. No prompt was retried.'])
  await machine.send(id, {id: 'never', content: 'Never replay'})
  await waitFor(async () => (await replies()).length === 8 && machine.inspect(id).waitingInput)
  assert.equal((await f.trace()).filter(event => event.type === 'prompt' && event.text === 'Never replay').length, 0)
  const inputs = new Set((await machine.read(id, 0, 100)).records.filter(record => record.direction === 'input').map(record => record.id))
  assert.ok((await replies()).every(record => !inputs.has((record.content as {response: {id: string}}).response.id)), 'Answers and user inputs must not share timeline keys')
})
