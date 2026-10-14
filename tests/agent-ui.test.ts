import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { agentFixture } from './fixtures/agent-ui.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Api } from '../clients/shared/api.ts'
import { Client, selectedAgent } from '../clients/app/src/client.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {reference} from '../machine/memory/memory.ts'
import {compose} from '../composition/compose.ts'
import {Agents, agentId} from '../machine/agents.ts'

const token = 'agent-ui-owner-token-at-least-32-characters'
const limits = { calls: 16, steps: 64, concurrency: 2, timeout: 60000 }
async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await delay(10) }
  assert.fail('Client did not reach its expected state')
}

test('Home first opens explicitly after setup and retains the original ended chain across removal and unavailable reopening', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-home-setup-')), path = join(directory, 'machine.sqlite')
  let fixture = await agentFixture(path)
  const publicId = fixture.assistant.id, selection = fixture.machine.selections.find(item => item.id === 'assistant')!
  const removed = await fixture.machine.selectInstallation(selection.id, selection.version, null)
  // The host started while its configured entry was pending, so neither the
  // prepared entry nor an execution pointer is captured in its configuration.
  const configuration = {entrySelection: {id: 'assistant', agent: 'assistant'}, startup: true as const, token, limits}
  let server = new Host(fixture.machine, configuration, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), saved = new Map<string, string>()
  const signal = AbortSignal.timeout(15000)
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  await client.connect()
  assert.equal(client.snapshot().home?.instanceId, undefined)
  await fixture.machine.selectInstallation(selection.id, removed.version, selection.preparation!)
  await client.refreshAgents()
  assert.equal(client.snapshot().agents!.find(agent => agent.id === publicId)!.available, true)
  assert.equal(fixture.machine.executions.length, 0, 'Setup and listing cannot start Home')
  // Selecting the now available Home is an explicit conversation opening.
  // A preparing Home can instead present its draft without starting code.
  await client.selectHome()
  assert.equal(fixture.machine.executions.length, 1, 'Explicit Home selection opens its original conversation once')
  await client.openHome()
  const home = client.snapshot().home!.instanceId!
  assert.ok(home)
  assert.equal(client.snapshot().instanceId, home)
  await until(() => fixture.machine.inspect(home).status === 'idle')
  assert.match(fixture.machine.inspect(home).requestId!, /^conversation:/)
  assert.deepEqual(await Promise.all([api.openAgent(publicId, signal), api.openAgent(publicId, signal)]), [home, home])
  assert.equal(fixture.machine.executions.length, 1, 'Repeated opening reuses the original History receipt')
  assert.equal(fixture.requests.length, 0)
  await client.conversation!.edit({text: 'Retain the first Home draft', attachments: []})
  await client.conversation!.cancel()
  assert.equal(fixture.machine.inspect(home).outcome?.status, 'cancelled')
  await client.openHome()
  assert.equal(await api.openAgent(publicId, signal), home, 'Opening ended Home does not renew work')
  const current = fixture.machine.selections.find(item => item.id === selection.id)!
  await fixture.machine.selectInstallation(current.id, current.version, null)
  await client.refreshAgents()
  assert.equal(client.snapshot().home!.instanceId, home)
  client.close(); await server.close()

  fixture = await agentFixture(path)
  server = new Host(fixture.machine, configuration, new SystemClock())
  await server.listen(Number(new URL(url).port))
  const revision = fixture.machine.revision
  client = create(); await client.connect()
  assert.equal(client.snapshot().home!.instanceId, home)
  assert.equal(client.snapshot().instanceId, home)
  assert.equal(client.conversation!.snapshot().draft.text, 'Retain the first Home draft')
  assert.equal(fixture.machine.executions.length, 1)
  assert.equal(fixture.machine.revision, revision)
  assert.equal(fixture.requests.length, 0)
  client.close(); await server.close()

  const unavailable = await compose(path, [], 2)
  server = new Host(unavailable, configuration, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create(); await client.connect()
  assert.equal(client.snapshot().home!.instanceId, home)
  assert.equal(client.snapshot().instanceId, home)
  assert.equal(client.snapshot().instances!.find(instance => instance.id === home)!.available, false)
  await client.openHome()
  assert.equal(unavailable.executions.length, 1, 'Unavailable Home is retained without a replacement')
})

test('Home reuses an earlier explicit default conversation without adopting another instance or rewriting its receipt', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-home-opening-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite')), clock = new SystemClock()
  t.after(async () => {await fixture.machine.close(); rmSync(directory, {recursive: true, force: true})})
  const queries = fixture.machine.queries
  let scans = 0
  Object.defineProperty(fixture.machine, 'queries', {get: () => ({...queries,
    list: (...args: Parameters<typeof queries.list>) => {scans++; return queries.list(...args)}})})
  const configuration = {entrySelection: {id: 'assistant'}, startup: true as const, limits}
  const waiting = new Agents(fixture.machine, configuration, clock)
  assert.equal(waiting.home!.instanceId, undefined)
  waiting.list(); waiting.list()
  assert.equal(scans, 1, 'An unchanged empty Home projection scans History once')
  const previous = new Agents(fixture.machine, {entry: fixture.entry, limits}, clock)
  const home = await previous.open(fixture.assistant.id)
  const original = fixture.machine.inspect(home)
  assert.match(original.requestId!, /^conversation:/)
  assert.equal(waiting.home!.instanceId, home)
  assert.equal(scans, 2, 'The accepted opening invalidates the empty projection')
  await previous.start(fixture.assistant.id, undefined, 'other-instance')
  assert.equal(waiting.home!.instanceId, home)
  waiting.list()
  assert.equal(scans, 2, 'Once accepted, Home follows its original chain without rescanning unrelated work')
  const agents = new Agents(fixture.machine, configuration, clock)
  const revision = fixture.machine.revision
  assert.equal(agents.home!.instanceId, home)
  assert.equal(await agents.open(fixture.assistant.id), home)
  assert.equal(fixture.machine.revision, revision)
  assert.deepEqual(fixture.machine.inspect(home), original)
})

test('concurrent first Home opens reuse one stable request while unrelated History admission advances revision', {timeout: 5000}, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-home-concurrent-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const advance = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  const advanced = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const agents = new Agents(fixture.machine, {entrySelection: {id: 'assistant'}, startup: true, limits}, new SystemClock())
  const held = fixture.history.transaction(async transaction => {
    entered.resolve(); await advance.promise
    await fixture.machine.state!.commit(transaction, 'home-race', 'checkpoint', 0, 'Unrelated retained content')
    advanced.resolve(); await release.promise
  })
  t.after(async () => {advance.resolve(); release.resolve(); await held; await fixture.machine.close(); rmSync(directory, {recursive: true, force: true})})
  await entered.promise
  const originalRevision = fixture.machine.revision, first = agents.open(fixture.assistant.id)
  advance.resolve(); await Promise.race([advanced.promise, held])
  assert.ok(fixture.machine.revision > originalRevision)
  assert.equal(fixture.machine.executions.length, 0)
  const second = agents.open(fixture.assistant.id)
  release.resolve(); await held
  const [one, two] = await Promise.all([first, second])
  assert.equal(one, two)
  assert.equal(agents.home!.instanceId, one)
  assert.equal(fixture.machine.executions.length, 1)
  assert.equal(fixture.requests.length, 0)
})

test('implicit Home requires a sole agent in the original accepted package, independently of later selections', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-home-ambiguous-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite')), clock = new SystemClock()
  t.after(async () => {await fixture.machine.close(); rmSync(directory, {recursive: true, force: true})})
  const selection = fixture.machine.selections.find(item => item.id === 'assistant')!
  const original = fixture.machine.installations.find(item => item.root === selection.preparation)!
  const content = await fixture.machine.export(original.installation.composition.$ref)
  const helper = {...original.agents.assistant!, title: 'Helper'}
  const multiple = await fixture.machine.prepare(packageBundle(content, {name: original.package!.name, version: '2'},
    {...original.agents, helper}), original.installation.permissions)
  const selected = await fixture.machine.selectInstallation(selection.id, selection.version, multiple)
  const configuration = {entrySelection: {id: selection.id}, startup: true as const, limits}
  const agents = new Agents(fixture.machine, configuration, clock)
  assert.equal(agents.entry, undefined)
  const other = await agents.open(agentId(selection.id, 'helper'))
  assert.equal(agents.home!.instanceId, undefined, 'Opening one of several agents cannot choose implicit Home')
  const single = await fixture.machine.prepare(packageBundle(content, {name: original.package!.name, version: '3'}, {helper}), original.installation.permissions)
  await fixture.machine.selectInstallation(selection.id, selected.version, single)
  assert.equal(new Agents(fixture.machine, configuration, clock).home!.instanceId, undefined,
    'A later sole-agent selection cannot rewrite the original ambiguous opening')
  const prepared = fixture.machine.installations.find(item => item.root === single)!
  const entry = prepared.installation.exports.find(item => item.name === helper.entry)!
  const reopened = {...configuration, entry: {...entry, origin: {preparation: reference(single), agent: 'helper', selection: selection.id}}}
  assert.equal(new Agents(fixture.machine, reopened, clock).home!.instanceId, undefined,
    'Resolving the later implicit entry at host startup cannot assert an earlier explicit choice')
  const explicit = new Agents(fixture.machine, {...configuration, entrySelection: {id: selection.id, agent: 'helper'}}, clock)
  assert.equal(explicit.home!.instanceId, other, 'An explicit configured agent resolves its exact original opening')
})

test('startup metadata updates launch new work while retaining original work and drafts across removal and reopening', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-startup-draft-')), path = join(directory, 'machine.sqlite')
  let fixture = await agentFixture(path)
  const selection = fixture.machine.selections.find(item => item.id === 'assistant')!
  const original = fixture.machine.installations.find(item => item.root === selection.preparation)!
  const publicId = fixture.assistant.id
  const origin = {preparation: reference(original.root), agent: 'assistant', selection: selection.id}
  const entry = {...fixture.entry, origin}
  const startup = await fixture.machine.start(entry.target, undefined, entry.permissions,
    {calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, deadline: Date.now() + limits.timeout},
    `startup:${fixture.machine.revision}`, origin)
  let server = new Host(fixture.machine, {entry, executionId: startup, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), saved = new Map<string, string>()
  const signal = AbortSignal.timeout(15000), scope = fixture.machine.id, key = `${scope}/instances/${startup}`
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  await client.connect()
  await until(() => fixture.machine.inspect(startup).status === 'idle')
  assert.equal(client.snapshot().entry, publicId)
  assert.equal(client.snapshot().instanceId, startup)
  assert.deepEqual(fixture.machine.inspect(startup).origin, origin)
  await client.conversation!.edit({text: 'Keep this startup draft', attachments: []})
  assert.equal(JSON.parse(saved.get(key)!).draft.text, 'Keep this startup draft')
  assert.equal(saved.has(scope), false, 'New startup drafts use the instance key from their first write')

  const updated = await fixture.machine.prepare(packageBundle(await fixture.machine.export(original.installation.composition.$ref),
    {name: original.package!.name, version: '2'}, {
      assistant: {...original.agents.assistant!, title: 'Renamed assistant', description: 'Updated product description.'},
    }), original.installation.permissions)
  assert.equal(fixture.machine.installations.find(item => item.root === updated)!.installation.exports[0]!.target, entry.target,
    'Only package metadata changes; the executable binding is identical')
  const selected = await fixture.machine.selectInstallation(selection.id, selection.version, updated)
  const info = await api.info(signal), published = info.agents.find(agent => agent.id === publicId)!
  assert.equal(info.entry, publicId, 'The logical startup agent survives its preparation metadata change')
  assert.equal(published.title, 'Renamed assistant')
  assert.equal(published.instanceId, startup)
  assert.equal(published.executionId, startup)
  await client.refreshAgents()
  await client.selectInstance(startup)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this startup draft')
  assert.equal(selectedAgent(client.snapshot())!.title, original.agents.assistant!.title,
    'Already opened work keeps its original product metadata')
  assert.deepEqual(fixture.machine.inspect(startup).origin, origin)

  const count = fixture.machine.executions.length
  await client.launch(publicId)
  const newInstance = client.snapshot().instanceId!
  assert.notEqual(newInstance, startup, 'Explicit new work starts a distinct instance of the startup agent')
  await until(() => fixture.machine.inspect(newInstance).status === 'idle')
  assert.equal(fixture.machine.executions.length, count + 1)
  assert.deepEqual(fixture.machine.inspect(newInstance).origin,
    {preparation: reference(updated), agent: 'assistant', selection: selection.id})
  assert.equal(fixture.machine.inspect(newInstance).target.id, entry.target)
  assert.equal(selectedAgent(client.snapshot())!.title, 'Renamed assistant')
  assert.equal(selectedAgent(client.snapshot())!.description, 'Updated product description.')
  assert.equal(client.conversation!.snapshot().draft.text, '')
  assert.equal(JSON.parse(saved.get(key)!).draft.text, 'Keep this startup draft')
  await client.conversation!.edit({text: 'New instance draft', attachments: []})
  client.close()
  client = create()
  await client.connect()
  assert.equal(client.snapshot().home?.instanceId, startup)
  assert.equal(client.snapshot().instanceId, startup, 'A fresh main client opens Home despite the last selected view')
  await client.selectInstance(newInstance)
  await client.selectHome()
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this startup draft')
  assert.equal(selectedAgent(client.snapshot())!.title, original.agents.assistant!.title)
  assert.equal(JSON.parse(saved.get(`${scope}/instances/${newInstance}`)!).draft.text, 'New instance draft')

  await api.selectInstallation(selection.id, selected.version, null, signal)
  await client.refreshAgents()
  assert.equal((await api.info(signal)).entry, undefined)
  assert.equal(client.snapshot().instanceId, startup)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this startup draft')
  const executions = fixture.machine.executions.map(item => item.id)
  assert.equal(fixture.requests.length, 0)
  client.close()
  await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, {entry, executionId: startup, token, limits}, new SystemClock())
  await server.listen(Number(new URL(url).port))
  await until(() => [startup, newInstance].every(id => fixture.machine.inspect(id).status === 'idle'))
  const before = fixture.machine.revision
  client = create()
  await client.connect()
  assert.equal(client.snapshot().entry, undefined)
  assert.equal(client.snapshot().instanceId, startup)
  assert.equal(client.snapshot().executionId, startup)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this startup draft')
  assert.equal(JSON.parse(saved.get(key)!).draft.text, 'Keep this startup draft')
  assert.equal(fixture.machine.revision, before, 'Reopening retained work only reads accepted state')
  assert.deepEqual(fixture.machine.executions.map(item => item.id), executions)
  assert.equal(fixture.requests.length, 0, 'Metadata changes, removal and reopening perform no inference')
})

test('an ordinary tutor serves as Home with full conversation history across stop, continuation and restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-home-tutor-')), path = join(directory, 'machine.sqlite')
  let fixture = await agentFixture(path)
  const selection = fixture.machine.selections.find(item => item.id === 'fixture')!
  const {id: publicId, ...callable} = fixture.tutor
  const entry = {...callable, origin: {preparation: reference(selection.preparation!), agent: 'tutor', selection: selection.id}}
  const home = await fixture.machine.start(entry.target, undefined, entry.permissions,
    {calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, deadline: Date.now() + limits.timeout},
    `startup:${fixture.machine.revision}`, entry.origin)
  const configuration = {entry, entrySelection: {id: 'fixture', agent: 'tutor'}, startup: true as const, executionId: home, token, limits}
  let server = new Host(fixture.machine, configuration, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), saved = new Map<string, string>()
  let sequence = 0
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => `home-input-${++sequence}`)
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  await client.connect()
  assert.equal(client.snapshot().home!.agentId, publicId)
  await client.conversation!.edit({text: 'First Home message', attachments: []})
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  await client.conversation!.cancel()
  const count = fixture.machine.executions.length
  await client.select(fixture.assistant.id)
  const countWithAssistant = fixture.machine.executions.length
  assert.equal(countWithAssistant, count + 1)
  await client.selectHome()
  assert.equal(client.snapshot().instanceId, home)
  assert.equal(fixture.machine.executions.length, countWithAssistant, 'Returning Home does not resume a stopped response')
  assert.equal(fixture.requests.length, 1)
  await client.conversation!.edit({text: 'Second Home message', attachments: []})
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 4)
  const latest = client.snapshot().executionId!
  assert.notEqual(latest, home)
  assert.equal(client.snapshot().instanceId, home)
  assert.equal(fixture.machine.inspect(latest).previousExecutionId, home)
  const messages = client.conversation!.snapshot().messages
  assert.deepEqual(messages.map(message => message.content), ['First Home message', 'tutor: First Home message', 'Second Home message', 'tutor: Second Home message'])
  await client.conversation!.edit({text: 'Unsent Home draft', attachments: []})
  await client.select(fixture.assistant.id)
  client.close(); await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, {...configuration, executionId: latest}, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create(); await client.connect()
  assert.equal(client.snapshot().home!.instanceId, home)
  assert.equal(client.snapshot().instanceId, home)
  assert.equal(client.snapshot().executionId, latest)
  assert.deepEqual(client.conversation!.snapshot().messages, messages)
  assert.equal(client.conversation!.snapshot().draft.text, 'Unsent Home draft')
  assert.equal(fixture.requests.length, 0, 'Reopening Home reads History without model work')
})

test('a legacy startup draft follows its exact continuation chain without leaking to another instance', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-legacy-draft-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const selection = fixture.machine.selections.find(item => item.id === 'assistant')!
  const origin = {preparation: reference(selection.preparation!), agent: 'assistant', selection: selection.id}
  const entry = {...fixture.entry, origin}
  const startup = await fixture.machine.start(entry.target, undefined, entry.permissions,
    {calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, deadline: Date.now() + limits.timeout},
    `startup:${fixture.machine.revision}`, origin)
  const server = new Host(fixture.machine, {entry, executionId: startup, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), signal = AbortSignal.timeout(15000)
  await until(() => fixture.machine.inspect(startup).status === 'idle')
  await api.cancel(startup, signal)
  const middle = await api.resume(startup, signal)
  await until(() => fixture.machine.inspect(middle).status === 'idle')
  await api.cancel(middle, signal)
  const latest = await api.resume(middle, signal)
  const other = await api.startAgent(fixture.assistant.id, 'independent-draft', signal)
  await until(() => [latest, other].every(id => fixture.machine.inspect(id).status === 'idle'))
  const scope = fixture.machine.id, canonical = `${scope}/instances/${startup}`
  const legacy = JSON.stringify({executionId: middle, draft: {text: 'Legacy continuation draft', attachments: []}})
  const saved = new Map([[scope, legacy], [`${scope}/selected-agent`, other]])
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  const before = fixture.machine.revision, executions = fixture.machine.executions.length
  await client.present({kind: 'instance', id: other, machineId: fixture.machine.id, generation: fixture.machine.generation})
  assert.equal(client.snapshot().instanceId, other)
  assert.equal(client.conversation!.snapshot().draft.text, '', 'A shared public agent or routine does not establish draft ownership')
  assert.equal(saved.get(scope), legacy, 'An unrelated opening leaves the legacy draft available to its owner')
  await client.conversation!.edit({text: 'Independent instance draft', attachments: []})
  await client.selectInstance(startup)
  assert.equal(client.snapshot().executionId, latest)
  assert.equal(client.snapshot().instanceId, startup)
  assert.equal(client.conversation!.snapshot().draft.text, 'Legacy continuation draft')
  assert.deepEqual(JSON.parse(saved.get(canonical)!), {generation: fixture.machine.generation, executionId: latest, draft: {text: 'Legacy continuation draft', attachments: []}})
  assert.deepEqual(JSON.parse(saved.get(scope)!), {generation: fixture.machine.generation, draft: {text: '', attachments: []}}, 'Migration clears the source key after saving its canonical owner')
  client.close()
  client = create()
  await client.connect()
  assert.equal(client.conversation!.snapshot().draft.text, 'Legacy continuation draft')
  await client.selectInstance(other)
  assert.equal(client.conversation!.snapshot().draft.text, 'Independent instance draft')
  await client.selectInstance(startup)
  assert.equal(client.conversation!.snapshot().draft.text, 'Legacy continuation draft')
  assert.equal(fixture.machine.revision, before)
  assert.equal(fixture.machine.executions.length, executions, 'Draft migration dispatches and resumes no work')
  assert.equal(fixture.requests.length, 0)
})

test('startup-agent instances own separate drafts and exact uncertain inputs from the first send onward', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-startup-drafts-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), scope = fixture.machine.id, saved = new Map<string, string>()
  let attempts = 0, blocked = true, sequence = 0
  const api = new Api({url, token}, async (input, init) => {
    if (String(input).endsWith('/messages')) {
      attempts++
      const stored = JSON.parse(saved.get(`${scope}/instances/${client.snapshot().instanceId}`)!)
      assert.deepEqual({id: stored.pending.id, content: stored.pending.content}, JSON.parse(init!.body as string).messages[0],
        'The exact pending input must be durable under its instance before dispatch; its local display timestamp is not wire input')
      assert.equal(JSON.parse(saved.get(`${scope}/agents/${fixture.assistant.id}`)!).draft.text, '')
      if (blocked) throw new Error('Controlled transport loss before admission')
    }
    return fetch(input, init)
  })
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => `startup-input-${++sequence}`)
  let client = create()
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect()
  assert.equal(client.snapshot().instanceId, undefined)
  await client.conversation!.send()
  assert.equal(fixture.machine.executions.length, 0, 'An empty composer cannot open work')
  const original = {text: 'Original input', attachments: [{mediaType: 'image/png', raw: 'YWJj'}]}
  await client.conversation!.edit(original)
  await client.conversation!.send()
  const first = client.snapshot().instanceId!, pending = client.conversation!.snapshot().pending!
  assert.ok(first)
  assert.equal(pending.id, 'startup-input-1')
  assert.deepEqual(pending.content, {parts: [{text: original.text}, ...original.attachments]})
  assert.equal(attempts, 1)
  const following = {text: 'Following draft', attachments: [{mediaType: 'image/png', raw: 'ZGVm'}]}
  await client.conversation!.edit(following)
  const second = await api.startAgent(fixture.assistant.id, 'second-startup-instance', AbortSignal.timeout(5000))
  await client.refreshAgents(); await client.selectInstance(second)
  assert.notEqual(first, second)
  assert.deepEqual(client.conversation!.snapshot().draft, {text: '', attachments: []})
  assert.equal(client.conversation!.snapshot().pending, undefined)
  await client.conversation!.edit({text: 'Second draft', attachments: []})
  await client.selectInstance(first)
  assert.deepEqual(client.conversation!.snapshot().draft, following)
  assert.deepEqual(client.conversation!.snapshot().pending, pending)
  client.close(); client = create(); await client.connect()
  assert.equal(client.snapshot().instanceId, first)
  assert.deepEqual(client.conversation!.snapshot().draft, following)
  assert.deepEqual(client.conversation!.snapshot().pending, pending)
  assert.equal(attempts, 1, 'Selection and reconnect observe without retrying an uncertain input')
  assert.equal(fixture.requests.length, 0)
  blocked = false
  await client.conversation!.send()
  assert.equal(client.conversation!.snapshot().error, undefined, 'The explicit retry must acknowledge the original input')
  await until(() => client.conversation!.snapshot().pending === undefined)
  assert.equal(attempts, 2)
  assert.deepEqual(client.conversation!.snapshot().draft, following)
  const inputs = (await fixture.machine.read(first)).records.filter(record => record.direction === 'input')
  assert.equal(inputs.length, 1)
  await client.selectInstance(second)
  assert.equal(client.conversation!.snapshot().draft.text, 'Second draft')
  assert.equal(client.conversation!.snapshot().pending, undefined)
  assert.equal(saved.has(scope), false, 'The machine root is never a new draft owner')
})

test('legacy startup drafts transfer only to their retained instance through continuation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-draft-lineage-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), signal = AbortSignal.timeout(5000)
  const first = await api.openAgent(fixture.assistant.id, signal)
  await api.cancel(first, signal)
  const continued = await api.resume(first, signal)
  const second = await api.startAgent(fixture.assistant.id, 'other-startup-instance', signal)
  const scope = fixture.machine.id, draft = {text: 'Original legacy draft', attachments: [{mediaType: 'image/png', raw: 'YWJj'}]},
    pending = {id: 'original-uncertain-input', content: {parts: [{text: 'Original pending input'}]}}
  const original = JSON.stringify({executionId: first, draft, pending})
  const saved = new Map([[scope, original], [`${scope}/selected-agent`, second]])
  const client = new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => 'must-not-create-input')
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect()
  assert.equal(client.snapshot().instanceId, second)
  assert.deepEqual(client.conversation!.snapshot().draft, {text: '', attachments: []})
  assert.equal(client.conversation!.snapshot().pending, undefined)
  assert.equal(saved.get(scope), original, 'Unrelated opening cannot clear a legacy source it did not adopt')
  await client.selectInstance(first)
  assert.equal(client.snapshot().executionId, continued)
  assert.deepEqual(client.conversation!.snapshot().draft, draft)
  assert.deepEqual(client.conversation!.snapshot().pending, pending)
  const transferred = JSON.parse(saved.get(`${scope}/instances/${first}`)!)
  assert.equal(transferred.executionId, continued)
  assert.deepEqual(transferred.draft, draft)
  assert.deepEqual(transferred.pending, pending)
  assert.deepEqual(JSON.parse(saved.get(scope)!).draft, {text: '', attachments: []})
  assert.equal(fixture.requests.length, 0, 'Migration never dispatches the original uncertain input')
})

test('a failed instance draft migration preserves its original source and pending identity across reload', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-draft-migration-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch)
  const instance = await api.openAgent(fixture.assistant.id, AbortSignal.timeout(5000))
  const scope = fixture.machine.id, key = `${scope}/instances/${instance}`
  const original = JSON.stringify({executionId: instance, draft: {text: 'Retained original draft', attachments: []},
    pending: {id: 'original-pending', content: 'Original pending input'}})
  const saved = new Map([[scope, original]])
  let fail = true
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (target, value) => {
      if (target === key && fail) { fail = false; throw new Error('Controlled draft storage failure') }
      saved.set(target, value)
    }}, () => 'must-not-create-input')
  let client = create()
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect()
  assert.equal(client.snapshot().status, 'offline')
  assert.match(client.snapshot().error!, /Controlled draft storage failure/)
  assert.equal(saved.get(scope), original)
  assert.equal(saved.has(key), false)
  client.close(); client = create(); await client.connect()
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().instanceId, instance)
  assert.deepEqual(client.conversation!.snapshot().draft, JSON.parse(original).draft)
  assert.deepEqual(client.conversation!.snapshot().pending, JSON.parse(original).pending)
  assert.equal(JSON.parse(saved.get(key)!).pending.id, 'original-pending')
  assert.deepEqual(JSON.parse(saved.get(scope)!).draft, {text: '', attachments: []})
  assert.equal(fixture.requests.length, 0)
})

test('reconnecting the same instance retains an in-memory draft after its storage write failed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-draft-reconnect-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), saved = new Map<string, string>()
  let fail = false
  const client = new Client(api, {read: async key => saved.get(key) ?? null, write: async (key, value) => {
    if (fail) { fail = false; throw new Error('Controlled draft storage failure') }
    saved.set(key, value)
  }}, () => 'unused')
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect(); await client.select(fixture.assistant.id)
  const key = `${fixture.machine.id}/instances/${client.snapshot().instanceId}`
  await client.conversation!.edit({text: 'Older durable draft', attachments: []})
  fail = true
  const newer = {text: 'Newer unsaved draft', attachments: [{mediaType: 'image/png', raw: 'YWJj'}]}
  await client.conversation!.edit(newer)
  assert.match(client.conversation!.snapshot().error!, /Draft not saved/)
  assert.equal(JSON.parse(saved.get(key)!).draft.text, 'Older durable draft')
  await client.connect()
  assert.equal(client.snapshot().status, 'connected')
  assert.deepEqual(client.conversation!.snapshot().draft, newer)
  assert.deepEqual(JSON.parse(saved.get(key)!).draft, newer)
  assert.equal(fixture.requests.length, 0)
})

test('switching work retains a draft owner when its storage write failed', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-draft-switch-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const api = new Api({url: await server.listen(), token}, fetch), saved = new Map<string, string>()
  let fail = false
  const client = new Client(api, {read: async key => saved.get(key) ?? null, write: async (key, value) => {
    if (fail) throw new Error('Controlled draft storage failure')
    saved.set(key, value)
  }}, () => 'unused')
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  await client.connect(); await client.select(fixture.assistant.id)
  const original = client.conversation!, instance = client.snapshot().instanceId
  fail = true
  await original.edit({text: 'Retain this unsaved draft', attachments: []})
  await client.select(fixture.tutor.id)
  assert.equal(client.snapshot().status, 'offline')
  assert.equal(client.snapshot().instanceId, instance)
  assert.equal(client.conversation, original)
  assert.equal(original.snapshot().draft.text, 'Retain this unsaved draft')
  fail = false
  await client.select(fixture.assistant.id)
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.conversation, original)
  assert.equal(JSON.parse(saved.get(`${fixture.machine.id}/instances/${instance}`)!).draft.text, 'Retain this unsaved draft')
  assert.equal(fixture.requests.length, 0)
})

test('an unopened legacy startup draft transfers to its launcher without starting an instance', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-unopened-legacy-draft-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), scope = fixture.machine.id
  const draft = {text: 'Unsent legacy input', attachments: [{mediaType: 'image/png', raw: 'YWJj'}]}
  const saved = new Map([[scope, JSON.stringify({draft})]])
  const client = new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  await client.connect()
  assert.deepEqual(client.conversation!.snapshot().draft, draft)
  assert.equal(client.snapshot().instanceId, undefined)
  assert.deepEqual(JSON.parse(saved.get(`${scope}/agents/${fixture.assistant.id}`)!), {draft, generation: fixture.machine.generation})
  assert.deepEqual(JSON.parse(saved.get(scope)!), {draft: {text: '', attachments: []}, generation: fixture.machine.generation})
  assert.equal(fixture.machine.executions.length, 0)
  assert.equal(fixture.requests.length, 0)
})

test('an unopened launcher draft survives reload within its reset generation only', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-unopened-draft-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), saved = new Map<string, string>()
  const info = await api.info(AbortSignal.timeout(5000))
  let generation = 20
  api.info = async () => ({...info, generation})
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => 'unused')
  let client = create()
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect()
  assert.equal(client.snapshot().instanceId, undefined)
  await client.conversation!.edit({text: 'Draft after reset before opening', attachments: []})
  client.close(); client = create(); await client.connect()
  assert.equal(client.conversation!.snapshot().draft.text, 'Draft after reset before opening')
  assert.equal(fixture.machine.executions.length, 0)
  generation++
  await client.connect()
  assert.equal(client.conversation!.snapshot().draft.text, '', 'A later reset cannot inherit an unopened draft from the erased generation')
})

test('unavailable installed agent remains discoverable without preventing healthy conversations', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-unavailable-ui-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'), true)
  const server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  const url = await server.listen(), api = new Api({ url, token }, fetch), signal = AbortSignal.timeout(5000)
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }) })
  const before = fixture.machine.revision
  const info = await api.info(signal), unavailable = info.agents.find(agent => agent.name === 'unavailable')!
  assert.equal(unavailable.available, false)
  assert.match(unavailable.reason!, /retired/)
  assert.equal(unavailable.conversation, true, 'interface support is independent of availability')
  await assert.rejects(api.openAgent(unavailable.id, signal), /retired/)
  assert.equal(fixture.machine.revision, before)
  assert.equal(fixture.requests.length, 0)
  const id = await api.openAgent(fixture.tutor.id, signal)
  assert.equal(fixture.machine.inspect(id).target.id, fixture.tutor.target)
  const scope = fixture.machine.id
  const saved = new Map([[`${scope}/selected-agent`, unavailable.id],
    [`${scope}/agents/${unavailable.id}`, JSON.stringify({ draft: { text: 'Preserve unavailable draft', attachments: [] } })]])
  const client = new Client(api, { read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, value) } }, () => 'unused')
  t.after(() => client.close())
  await client.connect()
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().agentId, unavailable.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Preserve unavailable draft')
  const unchanged = fixture.machine.revision
  await client.conversation!.send()
  assert.equal(fixture.machine.revision, unchanged)
  assert.equal(client.conversation!.snapshot().draft.text, 'Preserve unavailable draft')
  await client.select(fixture.assistant.id)
  await client.select(unavailable.id)
  assert.equal(client.snapshot().agentId, fixture.assistant.id)
})

test('native conversation metadata drives generic selection, isolated drafts, receipts, continuation and reopening', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-agent-ui-')), path = join(dir, 'machine.sqlite')
  let fixture = await agentFixture(path)
  let server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  const url = await server.listen(), storage = new Map<string, string>()
  const api = new Api({ url, token }, fetch), signal = AbortSignal.timeout(20000)
  let sequence = 0
  const create = () => new Client(api, { read: async key => storage.get(key) ?? null, write: async (key, value) => { storage.set(key, value) } }, () => `message-${++sequence}`)
  let client = create()
  t.after(async () => { await client.close(); await server.close(); rmSync(dir, { recursive: true, force: true }) })
  const before = fixture.machine.revision, info = await api.info(signal)
  assert.deepEqual(info.agents.map(agent => [agent.name, agent.conversation]), [['assistant', true], ['finite', false], ['tutor', true]])
  assert.equal(fixture.machine.revision, before, 'listing starts no work')
  assert.equal(fixture.requests.length, 0)
  const denied = await fetch(`${url}/agents/${encodeURIComponent(fixture.finite.id)}/open`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(denied.status, 403); await denied.text()
  assert.equal(fixture.machine.revision, before)
  await client.connect()
  await client.select(fixture.assistant.id)
  const assistant = client.snapshot().executionId!
  await client.conversation!.edit({ text: 'Assistant draft', attachments: [] })
  await client.select(fixture.tutor.id)
  const tutor = client.snapshot().executionId!
  assert.notEqual(assistant, tutor)
  assert.equal(client.conversation!.snapshot().draft.text, '')
  assert.equal(fixture.requests.length, 0, 'opening idle conversations performs no inference')
  assert.equal(await api.openAgent(fixture.tutor.id, signal), tutor, 'lost open acknowledgement cannot duplicate work')
  await client.conversation!.edit({ text: 'Teach me', attachments: [] })
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  assert.equal(client.conversation!.snapshot().messages[1]!.content, 'tutor: Teach me')
  await client.conversation!.edit({ text: 'Tutor draft', attachments: [] })
  await client.select(fixture.assistant.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Assistant draft')
  assert.deepEqual(client.conversation!.snapshot().messages, [])
  await client.select(fixture.tutor.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Tutor draft')
  assert.equal(client.conversation!.snapshot().messages.length, 2)
  await client.conversation!.cancel()
  const count = fixture.machine.executions.length
  assert.equal(await api.openAgent(fixture.tutor.id, signal), tutor)
  assert.equal(fixture.machine.executions.length, count, 'opening terminal conversation cannot renew work')
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 4)
  const successor = client.snapshot().executionId!
  assert.equal(fixture.machine.inspect(successor).previousExecutionId, tutor)
  assert.deepEqual(fixture.machine.inspect(successor).permissions, fixture.tutor.permissions)
  await client.conversation!.edit({ text: 'Survive restart', attachments: [] })
  const messages = client.conversation!.snapshot().messages
  await client.close()
  await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create()
  await client.connect()
  assert.equal(client.snapshot().agentId, fixture.tutor.id)
  assert.equal(client.snapshot().executionId, successor)
  assert.deepEqual(client.conversation!.snapshot().messages, messages)
  assert.equal(client.conversation!.snapshot().draft.text, 'Survive restart')
  assert.equal(fixture.requests.length, 0)
  await client.select(fixture.assistant.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Assistant draft')
  assert.deepEqual(client.conversation!.snapshot().messages, [])
})

test('a delayed selection write cannot replace a newer agent selection after reload', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-selection-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  const url = await server.listen(), api = new Api({ url, token }, fetch)
  const assistant = await api.openAgent(fixture.assistant.id, AbortSignal.timeout(5000))
  const tutor = await api.openAgent(fixture.tutor.id, AbortSignal.timeout(5000))
  const info = await api.info(AbortSignal.timeout(5000))
  api.info = async () => info
  const values = new Map<string, string>(), pending = Promise.withResolvers<void>()
  let blocked = false
  const client = new Client(api, { read: async key => values.get(key) ?? null, write: async (key, value) => {
    if (key.endsWith('/selected-agent') && value === tutor) { blocked = true; await pending.promise }
    values.set(key, value)
  } }, () => 'unused')
  t.after(async () => { pending.resolve(); await client.close(); await server.close(); rmSync(directory, { recursive: true, force: true }) })
  await client.connect()
  await client.conversation!.edit({text: 'Original draft', attachments: []})
  const earlier = client.select(fixture.tutor.id)
  await until(() => blocked)
  assert.equal(client.snapshot().selecting, true)
  await client.conversation!.edit({text: 'Late edit during selection', attachments: []})
  const later = client.select(fixture.assistant.id)
  // All operations before the selection write now resolve in microtasks. Let
  // them run before releasing the deliberately delayed earlier write.
  await delay(0)
  pending.resolve()
  await Promise.all([earlier, later])
  assert.equal(values.get(`${fixture.machine.id}/selected-agent`), assistant)
  assert.equal(client.snapshot().agentId, fixture.assistant.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Original draft')
  assert.equal(fixture.requests.length, 0)
})

test('two instances of the same installed agent isolate context, drafts and cancellation across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-instances-ui-')), path = join(dir, 'machine.sqlite')
  let fixture = await agentFixture(path)
  let server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  const url = await server.listen(), saved = new Map<string, string>()
  let sequence = 0, lose = true, loseInput = false
  const api = new Api({url, token}, async (url, init) => {
    const response = await fetch(url, init)
    if (String(url).endsWith('/start') && lose) { lose = false; await response.text(); throw new Error('Lost start acknowledgement') }
    if (String(url).endsWith('/messages') && loseInput) { loseInput = false; await response.text(); throw new Error('Lost instance input acknowledgement') }
    return response
  })
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => `instance-test-${++sequence}`)
  let client = create()
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect()
  await client.select(fixture.tutor.id)
  const first = client.snapshot().instanceId!, firstExecution = client.snapshot().executionId!
  await client.conversation!.edit({text: 'First context', attachments: []}); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  await client.conversation!.edit({text: 'First draft', attachments: []})
  await client.launch(fixture.tutor.id)
  assert.match(client.snapshot().error!, /Machine POST .*\/start transport failed/)
  const count = fixture.machine.executions.length
  client.close(); client = create(); await client.connect()
  await client.launch(fixture.tutor.id)
  assert.equal(fixture.machine.executions.length, count, 'retry after lost receipt must reuse accepted instance')
  const second = client.snapshot().instanceId!, secondExecution = client.snapshot().executionId!
  assert.notEqual(first, second)
  assert.equal(client.snapshot().instances!.filter(item => item.target === fixture.tutor.target).length, 2)
  assert.deepEqual(client.conversation!.snapshot().messages, [])
  assert.equal(client.conversation!.snapshot().draft.text, '')
  await client.conversation!.edit({text: 'Second context', attachments: []}); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  assert.equal(JSON.stringify(fixture.requests.at(-1)).includes('First context'), false)
  await client.conversation!.edit({text: 'Second draft', attachments: []})
  await client.conversation!.cancel()
  assert.equal(fixture.machine.inspect(firstExecution).outcome, null)
  assert.equal(fixture.machine.inspect(secondExecution).outcome?.status, 'cancelled')
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 4)
  assert.equal(client.snapshot().instanceId, second, 'continuation preserves instance identity')
  await client.conversation!.edit({text: 'Retained second draft', attachments: []})
  client.close(); await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create(); await client.connect()
  assert.equal(client.snapshot().instanceId, second)
  assert.equal(client.conversation!.snapshot().draft.text, 'Retained second draft')
  assert.equal(client.conversation!.snapshot().messages.length, 4)
  assert.equal(fixture.requests.length, 0)
  await client.selectInstance(first)
  assert.equal(client.conversation!.snapshot().draft.text, 'First draft')
  assert.equal(client.conversation!.snapshot().messages.length, 2)
  assert.equal(client.conversation!.snapshot().messages[0]!.content, 'First context')
  const retained = await api.instances(AbortSignal.timeout(5000))
  assert.equal(retained.find(item => item.id === first)!.preview, 'First context')
  assert.equal(retained.find(item => item.id === second)!.preview, 'Second context')
  const readAt = fixture.machine.revision
  await client.selectInstance(second); await client.selectInstance(first)
  assert.equal(fixture.machine.revision, readAt, 'Reopening saved work is read-only')
  await client.conversation!.cancel()
  loseInput = true
  await client.conversation!.send()
  assert.equal(loseInput, false, 'The lost-receipt fault must reach the current input admission route')
  assert.match(client.conversation!.snapshot().error!, /Machine POST .*\/messages transport failed/)
  const accepted = fixture.machine.executions.length
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 4)
  assert.equal(fixture.machine.executions.length, accepted, 'Retrying a lost receipt cannot create another continuation')
  assert.equal(fixture.machine.executions.filter(item => item.previousExecutionId === firstExecution).length, 1)
  assert.equal(client.conversation!.snapshot().messages.filter(item => item.content === 'First draft').length, 1)
  assert.equal(JSON.stringify(fixture.requests.at(-1)).includes('Second context'), false)
  await client.selectInstance(second); await client.conversation!.cancel(); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 6)
  assert.equal(JSON.stringify(fixture.requests.at(-1)).includes('First context'), false)
  const finite = await api.startAgent(fixture.finite.id, 'finite-instance', AbortSignal.timeout(5000))
  await client.refreshAgents()
  await client.selectInstance(finite)
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().instanceId, finite)
  assert.equal(client.conversation, undefined, 'Non-conversation inspection never constructs a conversation or reads a nonexistent conversation port')
})

test('a concurrent continuation cannot move the default instance to a different draft key', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-instance-selection-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const api = new Api({url: await server.listen(), token}, fetch), signal = AbortSignal.timeout(5000)
  const saved = new Map<string, string>()
  const client = new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => 'unused')
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect(); await client.select(fixture.tutor.id)
  const initial = client.snapshot().instanceId!
  await client.conversation!.edit({text: 'Keep this instance draft', attachments: []})
  const before = await api.info(signal)
  assert.equal(before.agents.find(item => item.id === fixture.tutor.id)!.instanceId, initial)
  await client.conversation!.cancel()
  const next = await api.resume(client.snapshot().executionId!, signal)
  api.info = async () => before // listing was read just before another client resumed
  await client.selectInstance(initial)
  assert.equal(client.snapshot().executionId, next)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this instance draft')
})

test('agents sharing one routine retain distinct names, drafts and selection across client and backend reopening', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-shared-agent-ui-')), path = join(directory, 'machine.sqlite')
  let fixture = await agentFixture(path)
  const bytes = packageBundle(buildComposition([{path: 'conversation.md', content: `---
name: shared_conversation
description: Process a conversation turn through the configured model.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}}
---
shared_conversation`}], null, ['shared_conversation']), {name: 'test/shared-agents', version: '1'}, {
    coach: {title: 'Writing Coach', description: 'Discuss the next draft.', entry: 'shared_conversation'},
    editor: {title: 'Copy Editor', description: 'Review a finished draft.', entry: 'shared_conversation'},
  })
  const prepared = await fixture.machine.prepare(bytes, ['openrouter-haiku'])
  await fixture.machine.selectInstallation('shared', 0, prepared)
  let server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const url = await server.listen(), api = new Api({url, token}, fetch), signal = AbortSignal.timeout(10000)
  const saved = new Map<string, string>()
  const create = () => new Client(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  const agents = (await api.info(signal)).agents.filter(agent => agent.selection?.id === 'shared')
  const coach = agents.find(agent => agent.name === 'coach')!, editor = agents.find(agent => agent.name === 'editor')!
  assert.equal(coach.target, editor.target, 'Public agents deliberately share the exact executable binding')
  assert.notEqual(coach.id, editor.id)
  await client.connect()
  await client.select(coach.id)
  const coachInstance = client.snapshot().instanceId!
  assert.equal(selectedAgent(client.snapshot())!.title, 'Writing Coach')
  await client.conversation!.edit({text: 'Coach draft', attachments: []})
  await client.select(editor.id)
  const editorInstance = client.snapshot().instanceId!
  assert.notEqual(coachInstance, editorInstance)
  assert.equal(client.conversation!.snapshot().draft.text, '')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Copy Editor')
  await client.conversation!.edit({text: 'Editor draft', attachments: []})
  await client.selectInstance(coachInstance)
  assert.equal(client.snapshot().agentId, coach.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Coach draft')
  await client.selectInstance(editorInstance)
  assert.equal(client.snapshot().agentId, editor.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Editor draft')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Copy Editor')
  assert.equal(fixture.requests.length, 0, 'Opening and identifying agents performs no inference')

  client.close()
  await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create()
  await client.connect()
  assert.equal(client.snapshot().instanceId, editorInstance)
  assert.equal(client.snapshot().agentId, editor.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Editor draft')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Copy Editor')
  // Host drives newly opened conversations asynchronously. Let that accepted
  // work settle before attributing a revision change to read-only selection.
  await until(() => fixture.machine.queries.list({active: true, roots: true, limit: 100}).items
    .every(item => fixture.machine.inspect(item.id).status === 'idle'))
  const before = fixture.machine.revision
  await client.selectInstance(coachInstance)
  assert.equal(client.snapshot().agentId, coach.id)
  assert.equal(client.conversation!.snapshot().draft.text, 'Coach draft')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Writing Coach')
  assert.equal(fixture.machine.revision, before, 'Saved work selection only reads retained identities')
  assert.equal(fixture.requests.length, 0)
})
