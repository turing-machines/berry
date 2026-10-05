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

const token = 'agent-ui-owner-token-at-least-32-characters'
const limits = { calls: 16, steps: 64, concurrency: 2, timeout: 60000 }
async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await delay(10) }
  assert.fail('Conversation did not reach its expected state')
}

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
  // Host drives newly opened conversations asynchronously. Let that accepted
  // work settle before attributing a revision change to read-only selection.
  await until(() => fixture.machine.queries.list({active: true, roots: true, limit: 100}).items
    .every(item => fixture.machine.inspect(item.id).status === 'idle'))
  const before = fixture.machine.revision
  await client.selectInstance(coachInstance)
  assert.equal(client.snapshot().agentId, coach.id)
  assert.equal(client.snapshot().draft.text, 'Coach draft')
  assert.equal(selectedAgent(client.snapshot())!.title, 'Writing Coach')
  assert.equal(fixture.machine.revision, before, 'Saved work selection only reads retained identities')
  assert.equal(fixture.requests.length, 0)
})
