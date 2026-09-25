import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Api } from '../clients/app/src/api.ts'
import { Conversation, type Storage } from '../clients/app/src/conversation.ts'
import { Server } from '../server/http.ts'
import { Machine } from '../machine/machine.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type { Binding } from '../machine/control/step.ts'

const token = 'client-test-token-at-least-32-characters'
const chat: Binding = {
  id: 'chat', version: '1', definition: { name: 'chat', description: 'Controlled conversation transport' },
  resume: () => null,
  port: { input: true, output: true, limits: { messages: 64, bytes: 100_000, pending: 8 } },
  step: ({ messages }) => ({ state: null, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id),
    updates: messages.flatMap(message => [
      { kind: 'message' as const, content: 'Provisional text' },
      { kind: 'message' as const, content: { type: 'response.completed', response: { id: 'response:' + message.id, content: 'Complete answer' } } },
    ]),
  }),
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await delay(10) }
  assert.fail('Client did not reach the expected state')
}

async function fixture(t: TestContext, request: typeof fetch = fetch) {
  const clock = new SystemClock()
  const history = new History(new MemoryStore(), () => 'client-machine')
  const machine = new Machine(new Control(history, [chat], clock, 2))
  const id = machine.start('chat', undefined, [], { calls: 4, steps: 32, concurrency: 2, deadline: clock.now() + 60_000 })
  const server = new Server(machine, { token, executionId: id, entry: { target: 'chat', permissions: [] },
    limits: { calls: 4, steps: 32, concurrency: 2, timeout: 60_000 } }, clock)
  const url = await server.listen()
  const values = new Map<string, string>()
  const storage: Storage = { read: async key => values.get(key) ?? null, write: async (key, value) => { values.set(key, value) } }
  let identity = 0
  const create = () => {
    const conversation = new Conversation(new Api({ url, token }, request), storage, () => `message-${++identity}`)
    t.after(() => conversation.close())
    return conversation
  }
  t.after(() => server.close())
  return { machine, id, values, create, url }
}

test('client replays media and complete answers after reconnect without duplicating streamed text or losing a draft', async t => {
  const f = await fixture(t)
  const client = f.create()
  await client.connect()
  await client.edit({ text: 'Inspect this', attachments: [{ mediaType: 'image/png', raw: 'YWJj', filename: 'sample.png' }] })
  await client.send()
  await until(() => client.snapshot().messages.length === 2)
  assert.equal(client.snapshot().preview, '')
  assert.equal(client.snapshot().messages[1]!.content, 'Complete answer')
  const messages = client.snapshot().messages
  await client.edit({ text: 'Keep this draft', attachments: [] })
  client.close()
  const reopened = f.create()
  await reopened.connect()
  await until(() => reopened.snapshot().messages.length === 2)
  assert.deepEqual(reopened.snapshot().messages, messages)
  assert.equal(reopened.snapshot().draft.text, 'Keep this draft')
  assert.equal(f.machine.executions.length, 1)
  await reopened.cancel()
  await until(() => reopened.snapshot().execution?.outcome?.status === 'cancelled')
  await reopened.send()
  assert.notEqual(reopened.snapshot().executionId, f.id)
  await until(() => reopened.snapshot().messages.length === 4)
  assert.deepEqual(reopened.snapshot().messages.slice(0, 2), messages)
  const resumed = reopened.snapshot().executionId!
  assert.equal(f.machine.inspect(resumed).previousExecutionId, f.id)
  reopened.close()
  const again = f.create()
  await again.connect()
  await until(() => again.snapshot().messages.length === 4)
  assert.equal(again.snapshot().executionId, resumed)
  assert.equal(f.machine.executions.length, 2)
})

test('lost input acknowledgement keeps one identity across retry and authoritative replay clears pending delivery', async t => {
  let streams = false, lose = true
  const sent: string[] = []
  const request: typeof fetch = async (url, init) => {
    if (String(url).includes('/events') && !streams) return new Response(new ReadableStream({
      start(controller) { init!.signal!.addEventListener('abort', () => controller.close(), { once: true }) },
    }), { headers: { 'content-type': 'text/event-stream' } })
    const response = await fetch(url, init)
    if (String(url).endsWith('/messages')) {
      sent.push(JSON.parse(init!.body as string).messages[0].id)
      if (lose) { lose = false; await response.text(); throw new Error('Lost input acknowledgement') }
    }
    return response
  }
  const f = await fixture(t, request), client = f.create()
  await client.connect()
  await client.edit({ text: 'Send once', attachments: [] })
  await client.send()
  assert.ok(client.snapshot().pending)
  await client.send()
  assert.deepEqual(sent, ['message-1', 'message-1'])
  streams = true
  await client.connect()
  await until(() => client.snapshot().messages.length === 2)
  assert.equal(client.snapshot().pending, undefined)
  assert.equal(f.machine.read(f.id).records.filter(record => record.direction === 'input').length, 1)
})

test('terminal replay returns an unaccepted message to the draft and next send continues the same history', async t => {
  const f = await fixture(t)
  f.machine.cancel(f.id)
  f.values.set(`${f.url}/${f.machine.id}`, JSON.stringify({ executionId: f.id, draft: { text: 'New draft', attachments: [] },
    pending: { id: 'never-accepted', content: 'Unsent message' } }))
  const client = f.create()
  await client.connect()
  await until(() => client.snapshot().pending === undefined)
  assert.equal(client.snapshot().draft.text, 'Unsent message\nNew draft')
  await client.send()
  assert.notEqual(client.snapshot().executionId, f.id)
  await until(() => client.snapshot().messages.length === 2)
  assert.equal(client.snapshot().messages[0]!.content, 'Unsent message\nNew draft')
})

test('closing a client during storage prevents the delayed send from reaching the machine', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  await client.edit({ text: 'Do not dispatch after close', attachments: [] })
  const sent = client.send()
  client.close()
  await sent
  assert.equal(f.machine.read(f.id).records.filter(record => record.direction === 'input').length, 0)
})

test('stream parser rejects a skipped cursor rather than silently dropping conversation history', async () => {
  const api = new Api({ url: 'http://127.0.0.1:8080', token }, async () => new Response(
    'id: 2\ndata: {"records":[],"cursor":2,"more":false,"outcome":null}\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  await assert.rejects(async () => { for await (const _page of api.subscribe('execution', 0, AbortSignal.timeout(2000))) {} }, /skipped/)
})
