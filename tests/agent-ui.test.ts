import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { agentFixture } from './fixtures/agent-ui.ts'
import { Server } from '../server/http.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Api } from '../clients/app/src/api.ts'
import { Conversation } from '../clients/app/src/conversation.ts'

const token = 'agent-ui-owner-token-at-least-32-characters'
const limits = { calls: 16, steps: 64, concurrency: 2, timeout: 60000 }
async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await delay(10) }
  assert.fail('Conversation did not reach its expected state')
}

test('unavailable installed agent remains discoverable without preventing healthy conversations', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-unavailable-ui-'))
  const fixture = await agentFixture(join(dir, 'machine.sqlite'), true)
  const server = new Server(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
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
  const id = await api.openAgent(fixture.tutor.target, signal)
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
  await client.select(fixture.entry.target)
  await client.select(unavailable.id)
  assert.equal(client.snapshot().agentId, fixture.entry.target)
})

test('native conversation metadata drives generic selection, isolated drafts, receipts, continuation and reopening', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-agent-ui-')), path = join(dir, 'machine.sqlite')
  let fixture = await agentFixture(path)
  let server = new Server(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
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
  const denied = await fetch(`${url}/agents/${encodeURIComponent(fixture.finite.target)}/open`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(denied.status, 403); await denied.text()
  assert.equal(fixture.machine.revision, before)
  await client.connect()
  await client.select(fixture.entry.target)
  const assistant = client.snapshot().executionId!
  await client.edit({ text: 'Assistant draft', attachments: [] })
  await client.select(fixture.tutor.target)
  const tutor = client.snapshot().executionId!
  assert.notEqual(assistant, tutor)
  assert.equal(client.snapshot().draft.text, '')
  assert.equal(fixture.requests.length, 0, 'opening idle conversations performs no inference')
  assert.equal(await api.openAgent(fixture.tutor.target, signal), tutor, 'lost open acknowledgement cannot duplicate work')
  await client.edit({ text: 'Teach me', attachments: [] })
  await client.send()
  await until(() => client.snapshot().messages.length === 2)
  assert.equal(client.snapshot().messages[1]!.content, 'tutor: Teach me')
  await client.edit({ text: 'Tutor draft', attachments: [] })
  await client.select(fixture.entry.target)
  assert.equal(client.snapshot().draft.text, 'Assistant draft')
  assert.deepEqual(client.snapshot().messages, [])
  await client.select(fixture.tutor.target)
  assert.equal(client.snapshot().draft.text, 'Tutor draft')
  assert.equal(client.snapshot().messages.length, 2)
  await client.cancel()
  const count = fixture.machine.executions.length
  assert.equal(await api.openAgent(fixture.tutor.target, signal), tutor)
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
  server = new Server(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  await server.listen(Number(new URL(url).port))
  client = create()
  await client.connect()
  assert.equal(client.snapshot().agentId, fixture.tutor.target)
  assert.equal(client.snapshot().executionId, successor)
  assert.deepEqual(client.snapshot().messages, messages)
  assert.equal(client.snapshot().draft.text, 'Survive restart')
  assert.equal(fixture.requests.length, 0)
  await client.select(fixture.entry.target)
  assert.equal(client.snapshot().draft.text, 'Assistant draft')
  assert.deepEqual(client.snapshot().messages, [])
})

test('a delayed selection write cannot replace a newer agent selection after reload', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-selection-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const server = new Server(fixture.machine, { entry: fixture.entry, token, limits }, new SystemClock())
  const url = await server.listen(), api = new Api({ url, token }, fetch)
  await api.openAgent(fixture.entry.target, AbortSignal.timeout(5000))
  await api.openAgent(fixture.tutor.target, AbortSignal.timeout(5000))
  const info = await api.info(AbortSignal.timeout(5000))
  api.info = async () => info
  const values = new Map<string, string>(), pending = Promise.withResolvers<void>()
  let blocked = false
  const client = new Conversation(api, { read: async key => values.get(key) ?? null, write: async (key, value) => {
    if (key.endsWith('/selected-agent') && value === fixture.tutor.target) { blocked = true; await pending.promise }
    values.set(key, value)
  } }, () => 'unused')
  t.after(async () => { pending.resolve(); await client.close(); await server.close(); rmSync(directory, { recursive: true, force: true }) })
  await client.connect()
  const earlier = client.select(fixture.tutor.target)
  await until(() => blocked)
  const later = client.select(fixture.entry.target)
  // All operations before the selection write now resolve in microtasks. Let
  // them run before releasing the deliberately delayed earlier write.
  await delay(0)
  pending.resolve()
  await Promise.all([earlier, later])
  assert.equal(values.get(`${url}/${fixture.machine.id}/selected-agent`), fixture.entry.target)
  assert.equal(client.snapshot().agentId, fixture.entry.target)
  assert.equal(fixture.requests.length, 0)
})
