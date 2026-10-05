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
import { Conversation, selectedAgent } from '../clients/app/src/conversation.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {reference} from '../machine/memory/memory.ts'

const token = 'agent-ui-owner-token-at-least-32-characters'
const limits = { calls: 16, steps: 64, concurrency: 2, timeout: 60000 }
async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await delay(10) }
  assert.fail('Conversation did not reach its expected state')
}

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
  const signal = AbortSignal.timeout(15000), scope = `${url}/${fixture.machine.id}`, key = `${scope}/instances/${startup}`
  const create = () => new Conversation(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  await client.connect()
  await until(() => fixture.machine.inspect(startup).status === 'idle')
  assert.equal(client.snapshot().entry, publicId)
  assert.equal(client.snapshot().instanceId, startup)
  assert.deepEqual(fixture.machine.inspect(startup).origin, origin)
  await client.edit({text: 'Keep this startup draft', attachments: []})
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
  assert.equal(client.snapshot().draft.text, 'Keep this startup draft')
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
  assert.equal(client.snapshot().draft.text, '')
  assert.equal(JSON.parse(saved.get(key)!).draft.text, 'Keep this startup draft')
  await client.edit({text: 'New instance draft', attachments: []})
  await client.selectInstance(startup)
  assert.equal(client.snapshot().draft.text, 'Keep this startup draft')
  assert.equal(selectedAgent(client.snapshot())!.title, original.agents.assistant!.title)
  assert.equal(JSON.parse(saved.get(`${scope}/instances/${newInstance}`)!).draft.text, 'New instance draft')

  await api.selectInstallation(selection.id, selected.version, null, signal)
  await client.refreshAgents()
  assert.equal((await api.info(signal)).entry, undefined)
  assert.equal(client.snapshot().instanceId, startup)
  assert.equal(client.snapshot().draft.text, 'Keep this startup draft')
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
  assert.equal(client.snapshot().draft.text, 'Keep this startup draft')
  assert.equal(JSON.parse(saved.get(key)!).draft.text, 'Keep this startup draft')
  assert.equal(fixture.machine.revision, before, 'Reopening retained work only reads accepted state')
  assert.deepEqual(fixture.machine.executions.map(item => item.id), executions)
  assert.equal(fixture.requests.length, 0, 'Metadata changes, removal and reopening perform no inference')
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
  const scope = `${url}/${fixture.machine.id}`, canonical = `${scope}/instances/${startup}`
  const legacy = JSON.stringify({executionId: middle, draft: {text: 'Legacy continuation draft', attachments: []}})
  const saved = new Map([[scope, legacy], [`${scope}/selected-agent`, other]])
  const create = () => new Conversation(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'unused')
  let client = create()
  t.after(async () => {client.close(); await server.close(); rmSync(directory, {recursive: true, force: true})})
  const before = fixture.machine.revision, executions = fixture.machine.executions.length
  await client.connect()
  assert.equal(client.snapshot().instanceId, other)
  assert.equal(client.snapshot().draft.text, '', 'A shared public agent or routine does not establish draft ownership')
  assert.equal(saved.get(scope), legacy, 'An unrelated opening leaves the legacy draft available to its owner')
  await client.edit({text: 'Independent instance draft', attachments: []})
  await client.selectInstance(startup)
  assert.equal(client.snapshot().executionId, latest)
  assert.equal(client.snapshot().instanceId, startup)
  assert.equal(client.snapshot().draft.text, 'Legacy continuation draft')
  assert.deepEqual(JSON.parse(saved.get(canonical)!), {executionId: latest, draft: {text: 'Legacy continuation draft', attachments: []}})
  assert.deepEqual(JSON.parse(saved.get(scope)!), {draft: {text: '', attachments: []}}, 'Migration clears the source key after saving its canonical owner')
  client.close()
  client = create()
  await client.connect()
  assert.equal(client.snapshot().draft.text, 'Legacy continuation draft')
  await client.selectInstance(other)
  assert.equal(client.snapshot().draft.text, 'Independent instance draft')
  await client.selectInstance(startup)
  assert.equal(client.snapshot().draft.text, 'Legacy continuation draft')
  assert.equal(fixture.machine.revision, before)
  assert.equal(fixture.machine.executions.length, executions, 'Draft migration dispatches and resumes no work')
  assert.equal(fixture.requests.length, 0)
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
  const scope = `${url}/${fixture.machine.id}`
  const saved = new Map([[`${scope}/selected-agent`, unavailable.id],
    [`${scope}/agents/${unavailable.id}`, JSON.stringify({ draft: { text: 'Preserve unavailable draft', attachments: [] } })]])
  const client = new Conversation(api, { read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, value) } }, () => 'unused')
  t.after(() => client.close())
  await client.connect()
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().agentId, unavailable.id)
  assert.equal(client.snapshot().draft.text, 'Preserve unavailable draft')
  const unchanged = fixture.machine.revision
  await client.send()
  assert.equal(fixture.machine.revision, unchanged)
  assert.equal(client.snapshot().draft.text, 'Preserve unavailable draft')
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
  const create = () => new Conversation(api, { read: async key => storage.get(key) ?? null, write: async (key, value) => { storage.set(key, value) } }, () => `message-${++sequence}`)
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
  await client.edit({ text: 'Assistant draft', attachments: [] })
  await client.select(fixture.tutor.id)
  const tutor = client.snapshot().executionId!
  assert.notEqual(assistant, tutor)
  assert.equal(client.snapshot().draft.text, '')
  assert.equal(fixture.requests.length, 0, 'opening idle conversations performs no inference')
  assert.equal(await api.openAgent(fixture.tutor.id, signal), tutor, 'lost open acknowledgement cannot duplicate work')
  await client.edit({ text: 'Teach me', attachments: [] })
  await client.send()
  await until(() => client.snapshot().messages.length === 2)
  assert.equal(client.snapshot().messages[1]!.content, 'tutor: Teach me')
  await client.edit({ text: 'Tutor draft', attachments: [] })
  await client.select(fixture.assistant.id)
  assert.equal(client.snapshot().draft.text, 'Assistant draft')
  assert.deepEqual(client.snapshot().messages, [])
  await client.select(fixture.tutor.id)
  assert.equal(client.snapshot().draft.text, 'Tutor draft')
  assert.equal(client.snapshot().messages.length, 2)
  await client.cancel()
  const count = fixture.machine.executions.length
  assert.equal(await api.openAgent(fixture.tutor.id, signal), tutor)
  assert.equal(fixture.machine.executions.length, count, 'opening terminal conversation cannot renew work')
  await client.send()
  await until(() => client.snapshot().messages.length === 4)
  const successor = client.snapshot().executionId!
  assert.equal(fixture.machine.inspect(successor).previousExecutionId, tutor)
  assert.deepEqual(fixture.machine.inspect(successor).permissions, fixture.tutor.permissions)
  await client.edit({ text: 'Survive restart', attachments: [] })
  const messages = client.snapshot().messages
  await client.close()
  await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create()
  await client.connect()
  assert.equal(client.snapshot().agentId, fixture.tutor.id)
  assert.equal(client.snapshot().executionId, successor)
  assert.deepEqual(client.snapshot().messages, messages)
  assert.equal(client.snapshot().draft.text, 'Survive restart')
  assert.equal(fixture.requests.length, 0)
  await client.select(fixture.assistant.id)
  assert.equal(client.snapshot().draft.text, 'Assistant draft')
  assert.deepEqual(client.snapshot().messages, [])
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
  const client = new Conversation(api, { read: async key => values.get(key) ?? null, write: async (key, value) => {
    if (key.endsWith('/selected-agent') && value === tutor) { blocked = true; await pending.promise }
    values.set(key, value)
  } }, () => 'unused')
  t.after(async () => { pending.resolve(); await client.close(); await server.close(); rmSync(directory, { recursive: true, force: true }) })
  await client.connect()
  await client.edit({text: 'Original draft', attachments: []})
  const earlier = client.select(fixture.tutor.id)
  await until(() => blocked)
  assert.equal(client.snapshot().selecting, true)
  await client.edit({text: 'Late edit during selection', attachments: []})
  const later = client.select(fixture.assistant.id)
  // All operations before the selection write now resolve in microtasks. Let
  // them run before releasing the deliberately delayed earlier write.
  await delay(0)
  pending.resolve()
  await Promise.all([earlier, later])
  assert.equal(values.get(`${url}/${fixture.machine.id}/selected-agent`), assistant)
  assert.equal(client.snapshot().agentId, fixture.assistant.id)
  assert.equal(client.snapshot().draft.text, 'Original draft')
  assert.equal(fixture.requests.length, 0)
})

test('two instances of the same installed agent isolate context, drafts and cancellation across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-instances-ui-')), path = join(dir, 'machine.sqlite')
  let fixture = await agentFixture(path)
  let server = new Host(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  const url = await server.listen(), saved = new Map<string, string>()
  let sequence = 0, lose = true, loseResume = false
  const api = new Api({url, token}, async (url, init) => {
    const response = await fetch(url, init)
    if (String(url).endsWith('/start') && lose) { lose = false; await response.text(); throw new Error('Lost start acknowledgement') }
    if (String(url).endsWith('/resume') && loseResume) { loseResume = false; await response.text(); throw new Error('Lost resume acknowledgement') }
    return response
  })
  const create = () => new Conversation(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => `instance-test-${++sequence}`)
  let client = create()
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect()
  await client.select(fixture.tutor.id)
  const first = client.snapshot().instanceId!, firstExecution = client.snapshot().executionId!
  await client.edit({text: 'First context', attachments: []}); await client.send()
  await until(() => client.snapshot().messages.length === 2)
  await client.edit({text: 'First draft', attachments: []})
  await client.launch(fixture.tutor.id)
  assert.match(client.snapshot().error!, /Machine POST .*\/start transport failed/)
  const count = fixture.machine.executions.length
  client.close(); client = create(); await client.connect()
  await client.launch(fixture.tutor.id)
  assert.equal(fixture.machine.executions.length, count, 'retry after lost receipt must reuse accepted instance')
  const second = client.snapshot().instanceId!, secondExecution = client.snapshot().executionId!
  assert.notEqual(first, second)
  assert.equal(client.snapshot().instances!.filter(item => item.target === fixture.tutor.target).length, 2)
  assert.deepEqual(client.snapshot().messages, [])
  assert.equal(client.snapshot().draft.text, '')
  await client.edit({text: 'Second context', attachments: []}); await client.send()
  await until(() => client.snapshot().messages.length === 2)
  assert.equal(JSON.stringify(fixture.requests.at(-1)).includes('First context'), false)
  await client.edit({text: 'Second draft', attachments: []})
  await client.cancel()
  assert.equal(fixture.machine.inspect(firstExecution).outcome, null)
  assert.equal(fixture.machine.inspect(secondExecution).outcome?.status, 'cancelled')
  await client.send()
  await until(() => client.snapshot().messages.length === 4)
  assert.equal(client.snapshot().instanceId, second, 'continuation preserves instance identity')
  await client.edit({text: 'Retained second draft', attachments: []})
  client.close(); await server.close()
  fixture = await agentFixture(path)
  server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create(); await client.connect()
  assert.equal(client.snapshot().instanceId, second)
  assert.equal(client.snapshot().draft.text, 'Retained second draft')
  assert.equal(client.snapshot().messages.length, 4)
  assert.equal(fixture.requests.length, 0)
  await client.selectInstance(first)
  assert.equal(client.snapshot().draft.text, 'First draft')
  assert.equal(client.snapshot().messages.length, 2)
  assert.equal(client.snapshot().messages[0]!.content, 'First context')
  const retained = await api.instances(AbortSignal.timeout(5000))
  assert.equal(retained.find(item => item.id === first)!.preview, 'First context')
  assert.equal(retained.find(item => item.id === second)!.preview, 'Second context')
  const readAt = fixture.machine.revision
  await client.selectInstance(second); await client.selectInstance(first)
  assert.equal(fixture.machine.revision, readAt, 'Reopening saved work is read-only')
  await client.cancel()
  loseResume = true
  await client.send()
  assert.match(client.snapshot().error!, /Machine POST .*\/resume transport failed/)
  const accepted = fixture.machine.executions.length
  await client.send()
  await until(() => client.snapshot().messages.length === 4)
  assert.equal(fixture.machine.executions.length, accepted, 'Retrying a lost receipt cannot create another continuation')
  assert.equal(fixture.machine.executions.filter(item => item.previousExecutionId === firstExecution).length, 1)
  assert.equal(client.snapshot().messages.filter(item => item.content === 'First draft').length, 1)
  assert.equal(JSON.stringify(fixture.requests.at(-1)).includes('Second context'), false)
  await client.selectInstance(second); await client.cancel(); await client.send()
  await until(() => client.snapshot().messages.length === 6)
  assert.equal(JSON.stringify(fixture.requests.at(-1)).includes('First context'), false)
  const finite = await api.startAgent(fixture.finite.id, 'finite-instance', AbortSignal.timeout(5000))
  await client.refreshAgents()
  await client.selectInstance(finite)
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().instanceId, finite)
  assert.deepEqual(client.snapshot().messages, [], 'non-conversation inspection never reads a nonexistent conversation port')
})

test('a concurrent continuation cannot move the default instance to a different draft key', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-instance-selection-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'))
  const server = new Host(fixture.machine, {entry: fixture.entry, token, limits}, new SystemClock())
  const api = new Api({url: await server.listen(), token}, fetch), signal = AbortSignal.timeout(5000)
  const saved = new Map<string, string>()
  const client = new Conversation(api, {read: async key => saved.get(key) ?? null,
    write: async (key, value) => { saved.set(key, value) }}, () => 'unused')
  t.after(async () => { client.close(); await server.close(); rmSync(dir, {recursive: true, force: true}) })
  await client.connect(); await client.select(fixture.tutor.id)
  const initial = client.snapshot().instanceId!
  await client.edit({text: 'Keep this instance draft', attachments: []})
  const before = await api.info(signal)
  assert.equal(before.agents.find(item => item.id === fixture.tutor.id)!.instanceId, initial)
  await client.cancel()
  const next = await api.resume(client.snapshot().executionId!, signal)
  api.info = async () => before // listing was read just before another client resumed
  await client.selectInstance(initial)
  assert.equal(client.snapshot().executionId, next)
  assert.equal(client.snapshot().draft.text, 'Keep this instance draft')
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
  const create = () => new Conversation(api, {read: async key => saved.get(key) ?? null,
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
  await client.edit({text: 'Coach draft', attachments: []})
  await client.select(editor.id)
  const editorInstance = client.snapshot().instanceId!
  assert.notEqual(coachInstance, editorInstance)
  assert.equal(client.snapshot().draft.text, '')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Copy Editor')
  await client.edit({text: 'Editor draft', attachments: []})
  await client.selectInstance(coachInstance)
  assert.equal(client.snapshot().agentId, coach.id)
  assert.equal(client.snapshot().draft.text, 'Coach draft')
  await client.selectInstance(editorInstance)
  assert.equal(client.snapshot().agentId, editor.id)
  assert.equal(client.snapshot().draft.text, 'Editor draft')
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
  assert.equal(client.snapshot().draft.text, 'Editor draft')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Copy Editor')
  // Reopening drives retained positions before they wait for input again.
  // Observe read-only selection only after that independent work has settled.
  await until(() => [coachInstance, editorInstance].every(id => fixture.machine.inspect(id).status === 'idle'))
  const before = fixture.machine.revision
  await client.selectInstance(coachInstance)
  assert.equal(client.snapshot().agentId, coach.id)
  assert.equal(client.snapshot().draft.text, 'Coach draft')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Writing Coach')
  assert.equal(fixture.machine.revision, before, 'Saved work selection only reads retained identities')
  assert.equal(fixture.requests.length, 0)
})
