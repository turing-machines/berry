import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {models} from '../composition/models.ts'
import {machineTool} from '../composition/machine-description.ts'
import {Host} from '../composition/host.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {authorized} from '../machine/permissions.ts'
import {address} from '../machine/memory/value.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import type {Machine} from '../machine/machine.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import {offeredTools} from './fixtures/model-calls.ts'

const limits = {calls: 32, steps: 64, concurrency: 2, timeout: 30000}
const pinned = ['openrouter-haiku', 'notes.read', 'machine.catalog.read']
const answer = (content: string) => Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content}}]})
const invoke = (body: any, name: string, args: unknown) => Response.json({choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: '',
  tool_calls: [{id: 'catalog-call', type: 'function', function: {name: offeredTools(body.tools.map((item: any) => item.function.name)).name(name), arguments: JSON.stringify(args)}}]}}]})
const offered = (body: any): string[] => (body.tools ?? []).map((item: any) => item.function.name)
const conversation = (extra: string, helper = '') => packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Make media with the tools this machine supplies.
model: {select: {operation: generation}}
conversation: true
permissions: [media.clip]
tools: [notes.read, machine.catalog.read${extra}]
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
---
Make what the person asks for.`}, ...helper ? [{path: 'helper.md', content: helper}] : []], 'main', [], ['notes.read', 'machine.catalog.read']),
{name: 'test/media-helper', version: '1'}, {helper: {entry: 'main', title: 'Helper', description: 'Makes media.'}})

// An installed machine with a controlled provider. Reopening keeps History and
// State and changes only what the machine supplies: Tools and model descriptions.
// retained is the host's saved ceiling, which holds Tools reviewed for it.
function fixture(t: TestContext, retained: readonly string[] = pinned) {
  const clock = new SystemClock(), code = new JavaScript(), requests: any[] = [], effects: string[] = []
  let respond = (_body: any): Response => answer('Done.')
  let store = new MemoryStore(), machine!: Machine, host: Host | undefined
  const base = new OpenRouterComponent()
  // The catalog may later describe the same connection differently.
  const provider = (context?: number): ModelProvider => ({id: base.id, connect: base.connect.bind(base), describe: () => {
    const inventory = base.describe()
    return context === undefined ? inventory : {...inventory, models: inventory.models.map(model =>
      model.connection === 'openrouter-haiku' ? {...model, context_length: context} : model)}
  }})
  const tool = (id: string): Binding => ({id, version: '1', tool: {definition: {name: id, description: `Controlled ${id}.`},
    execute: async () => {effects.push(id); return {isError: false, content: id}}}})
  const open = async (supplied: readonly string[], context?: number) => {
    await host?.close()
    if (host) store = new MemoryStore(await Array.fromAsync(store.read()))
    const catalog = models([provider(context)], {openrouter: 'controlled'}, async (_url, init) => {
      const body = JSON.parse(String(init!.body)); requests.push(body); return respond(body)
    }, ['openrouter-haiku'])
    let owner!: Machine
    machine = await compose(store, current => {owner = current; return [...catalog.bindings, ...supplied.map(tool),
      machineTool(current, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
        components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => Date.now()})]},
    // The host ceiling is the retained grants plus every Tool the machine supplies.
    2, {clock, load: compositionLoader(catalog, () => authorized(retained, owner.targets), code)})
    host = new Host(machine, {limits, token: 'computed-agent-offer-owner-token-0123456789'}, clock)
    await host.listen()
    return {machine, agents: new Agents(machine, {limits}, clock)}
  }
  t.after(async () => {await host?.close(); await code.close()})
  const send = async (agents: Agents, id: string, text: string) => {
    const count = requests.length
    await agents.sendInput(id, {id: text, content: text}, {...limits, deadline: clock.now() + limits.timeout})
    for (let i = 0; i < 600; i++) {
      if (requests.length > count && machine.inspect(machine.queries.latest(id)).status === 'idle') return requests.slice(count)
      await delay(5)
    }
    assert.fail('Conversation did not settle')
  }
  const stateVersions = () => ['installations', 'selected.installations', 'machine.permissions'].map(namespace => machine.state!.version(namespace))
  return {open, send, stateVersions, requests, effects, set respond(value: (body: any) => Response) {respond = value}}
}

test('an installed agent is offered a Tool its package lists once the machine supplies it, and loses it with the Tool, without re-preparation or State writes', async t => {
  const f = fixture(t)
  let {machine, agents} = await f.open(['notes.read'])
  const root = await machine.prepare(conversation(''), pinned)
  await machine.selectInstallation('helper', 0, root)
  const id = await agents.open(agents.list()[0]!.id)
  const [first] = await f.send(agents, id, 'first')
  assert.ok(offeredTools(offered(first)).has('notes.read'))
  assert.ok(!offeredTools(offered(first)).has('media.clip'), 'A listed Tool the machine does not supply is not offered')
  assert.ok(!machine.inspect(machine.queries.latest(id)).permissions.includes('media.clip'))
  const opened = machine.queries.latest(id), versions = f.stateVersions()

  // The component providing media.clip is installed after the agent was prepared.
  ;({machine, agents} = await f.open(['notes.read', 'media.clip']))
  assert.deepEqual(machine.installations.map(item => [item.root, item.available]), [[root, true]], 'The same preparation stays selected and available')
  assert.equal(agents.list()[0]!.selection?.preparation, root)
  const [second] = await f.send(agents, id, 'second')
  assert.ok(offeredTools(offered(second)).has('media.clip'), 'A Tool the machine gained reaches the existing installation and its conversation')
  const regranted = machine.inspect(machine.queries.latest(id))
  assert.ok(regranted.permissions.includes('media.clip'))
  assert.notEqual(regranted.id, opened)
  assert.ok(!machine.inspect(opened).permissions.includes('media.clip'), 'The accepted segment keeps the grant it was admitted with')
  assert.deepEqual(f.stateVersions(), versions, 'Nothing was prepared or selected and no grant was written')
  const started = await agents.start(agents.list()[0]!.id, undefined, 'new-work')
  assert.ok(machine.inspect(started).permissions.includes('media.clip'), 'A new opening is granted what the machine supplies now')

  // Removing the component removes the offer; the conversation still opens.
  ;({machine, agents} = await f.open(['notes.read']))
  const [third] = await f.send(agents, id, 'third')
  assert.ok(!offeredTools(offered(third)).has('media.clip'))
  assert.ok(!machine.inspect(machine.queries.latest(id)).permissions.includes('media.clip'), 'A removed Tool is no longer granted')
  assert.deepEqual(f.stateVersions(), versions)
  const inspection = await machine.inspectBundle(machine.installations[0]!.installation.package!.$ref)
  assert.deepEqual(inspection.permissions.filter(item => item.optional).map(item => [item.id, item.available]), [['media.clip', false]],
    'The package lists exactly its optional Tool and reports that this machine does not supply it')
})

// On 2026-10-17 three open conversations became unavailable after a restart:
// their recorded grants held a self-updated external agent's Tools, which the
// machine did not supply until that agent was reviewed again.
test('an open conversation stays available when a Tool its grant held is no longer supplied, and is granted it again when it returns', async t => {
  // The host's saved ceiling keeps other.tool, as it keeps a reviewed external agent's Tools.
  const f = fixture(t, [...pinned, 'other.tool'])
  let {machine, agents} = await f.open(['notes.read', 'other.tool'])
  // Code acts within any Tool its preparation was granted that the machine supplies.
  const helper = `---
name: worker
description: Work with whatever Tool the caller grants.
language: javascript
---
export default () => 'worked'`
  const root = await machine.prepare(conversation(', worker', helper), [...pinned, 'other.tool'])
  await machine.selectInstallation('helper', 0, root)
  const id = await agents.open(agents.list()[0]!.id)
  await f.send(agents, id, 'first')
  const held = machine.inspect(machine.queries.latest(id))
  assert.ok(held.permissions.includes('other.tool'))
  const versions = f.stateVersions()

  // The component supplying other.tool is not supplied at the next start.
  ;({machine, agents} = await f.open(['notes.read']))
  const waiting = agents.instance(id)
  assert.equal(waiting.available, true, waiting.reason)
  assert.equal(waiting.reason, undefined)
  assert.equal(agents.list()[0]!.available, true)
  await f.send(agents, id, 'second')
  const narrowed = machine.inspect(machine.queries.latest(id))
  assert.equal(address(narrowed.target), address(held.target), 'The conversation continues its recorded program')
  assert.ok(!narrowed.permissions.includes('other.tool'), 'A Tool the machine no longer supplies is not granted')
  assert.ok(machine.inspect(held.id).permissions.includes('other.tool'), 'The accepted segment keeps the grant it was admitted with')
  assert.equal(agents.instance(id).available, true)

  // The Tool returns at the next start and is granted again.
  ;({machine, agents} = await f.open(['notes.read', 'other.tool']))
  assert.equal(agents.instance(id).available, true)
  await f.send(agents, id, 'third')
  const restored = machine.inspect(machine.queries.latest(id))
  assert.equal(address(restored.target), address(held.target))
  assert.ok(restored.permissions.includes('other.tool'), 'A returned Tool is granted at the next admission')
  assert.deepEqual(f.stateVersions(), versions, 'Nothing was prepared or selected and no grant was written')
})

test('machine metadata shows a caller only the Tools it can call, though a delegate holds more', async t => {
  const f = fixture(t)
  const {machine, agents} = await f.open(['notes.read', 'media.clip', 'other.tool'])
  // Code acts within any Tool it is granted, so its caller holds every Tool.
  const helper = `---
name: worker
description: Work with whatever Tool the caller grants.
language: javascript
---
export default () => 'worked'`
  // Granting every Tool at preparation also covers machines that captured them.
  const root = await machine.prepare(conversation(', worker', helper), [...pinned, 'media.clip', 'other.tool'])
  await machine.selectInstallation('helper', 0, root)
  const id = await agents.open(agents.list()[0]!.id)
  f.respond = body => body.messages.at(-1).role === 'tool' ? answer('Read.') : invoke(body, 'machine.catalog.read', {query: {path: '$.machine.tools', limit: 100}})
  const [request] = await f.send(agents, id, 'what can you make?')
  assert.ok(!offeredTools(offered(request)).has('other.tool'), 'The model is offered what its routine declares and lists')
  const execution = machine.inspect(machine.queries.latest(id))
  assert.ok(execution.permissions.includes('other.tool'), 'The conversation holds other.tool for its delegate')
  const call = execution.calls.find(item => item.target?.id === 'machine.catalog.read')!
  const rows = ((await machine.outcome(call.outcome!)).content as any).values['$.machine.tools'].items as {id: string; permission: string}[]
  const permission = (tool: string) => rows.find(row => row.id === tool)?.permission
  assert.equal(permission('media.clip'), 'granted-name')
  assert.equal(permission('notes.read'), 'granted-name')
  assert.equal(permission('other.tool'), 'not-granted', 'A Tool the caller cannot call is never presented as callable')
})

test('an open conversation keeps its recorded program across a restart that adds an offered Tool and changes a model description, then calls the Tool', async t => {
  const f = fixture(t)
  let {machine, agents} = await f.open(['notes.read'])
  const root = await machine.prepare(conversation(''), pinned)
  await machine.selectInstallation('helper', 0, root)
  const id = await agents.open(agents.list()[0]!.id)
  await f.send(agents, id, 'before')
  const waiting = machine.inspect(machine.queries.latest(id)), model = machine.targets.find(target => target.id === 'openrouter-haiku')!
  assert.equal(waiting.status, 'idle', 'The conversation is open and waiting for input')
  // The machine gains media.clip and the catalog refreshes the connection's
  // numbers, which changes its binding version.
  ;({machine, agents} = await f.open(['notes.read', 'media.clip'], 262144))
  const current = machine.targets.find(target => target.id === 'openrouter-haiku')!
  assert.notEqual(current.version, model.version)
  const prepared = machine.installations.find(item => item.root === root)!
  assert.equal(prepared.available, true, prepared.reason)
  assert.equal(prepared.reason, undefined)
  assert.ok(machine.hasTarget(waiting.target), 'The recorded program Target is still bound')
  assert.equal(machine.inspect(waiting.id).outcome ?? null, null, 'Reopening does not fail the waiting conversation')
  f.respond = body => body.messages.at(-1).role === 'tool' ? answer('Made the clip.')
    : offeredTools(offered(body)).has('media.clip') ? invoke(body, 'media.clip', {}) : answer('No clip tool.')
  await f.send(agents, id, 'make a clip')
  assert.deepEqual(f.effects, ['media.clip'], 'The conversation calls the Tool the machine gained')
  const latest = machine.inspect(machine.queries.latest(id))
  assert.equal(machine.queries.first(latest.id), id)
  assert.equal(address(latest.target), address(waiting.target), 'The continuation runs the same recorded program')
  assert.equal(machine.inspect(waiting.id).outcome!.status, 'cancelled', 'The waiting segment closed at an idle boundary, not by failure')
  assert.equal(latest.calls.find(call => call.target?.id === 'media.clip')!.outcome!.status, 'completed')
  assert.equal(latest.calls.findLast(call => call.target?.id === 'openrouter-haiku')!.target!.version, current.version,
    'Requests use the connection as the machine describes it now')
})
