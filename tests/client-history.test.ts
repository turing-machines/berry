import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setup, TestClock} from './helpers.ts'
import {hostAgentMachine, hostAgentId} from './fixtures/host-agent.ts'
import {Agents} from '../machine/agents.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Binding} from '../machine/control/step.ts'
import {TranscriptWriter} from '../components/acp/transcript.ts'

const token = 'history-window-controlled-token-12345'
const chat: Binding = {id: 'chat', version: '1', definition: {name: 'chat', description: 'Retained history witness'},
  port: {input: true, output: true, limits: {messages: 20010, bytes: 10_000_000, pending: 20010}},
  resume: () => null, step: ({messages}) => ({state: null, consume: [], calls: [],
    consumeMessages: messages.map(message => message.id), wait: true})}
const limits = {calls: 2, steps: 8, concurrency: 1, timeout: 60000}

test('100 and 10000 retained messages open through a bounded tail and restore a reading anchor', async t => {
  for (const count of [100, 10000]) {
    const clock = new TestClock(), f = await setup([chat], new MemoryStore(), clock)
    const entry = {target: 'chat', permissions: [], conversation: true as const}
    const machine = await hostAgentMachine(f, entry), agents = new Agents(machine, {entry, limits}, clock)
    const id = await agents.start(hostAgentId('chat'), undefined, 'history-start')
    for (let first = 0; first < count; first += 128) await machine.sendBatch(id,
      Array.from({length: Math.min(128, count - first)}, (_, i) => ({id: `input-${first + i}`, content: `Retained message ${first + i}`})))
    await machine.cancel(id)
    const revision = machine.revision, started = performance.now()
    const page = await agents.history(id)
    const elapsed = performance.now() - started, bytes = Buffer.byteLength(JSON.stringify(page))
    assert.equal(page.total, count); assert.equal(page.end, count); assert.equal(page.start, count - 24)
    assert.equal(page.records.length, 24); assert.equal(page.more, false)
    assert.ok(bytes < 16000); assert.ok(page.records.every(item => item.at === clock.time))
    const server = new Host(machine, {token, entry, executionId: id, limits}, clock)
    const url = await server.listen(), transferred: number[] = []
    const api = new Api({url, token}, async (url, options) => {
      const response = await fetch(url, options)
      if (String(url).includes('/history')) transferred.push((await response.clone().text()).length)
      assert.ok(!/\/executions\/[^/]+$/.test(String(url)), 'Client opening cannot fetch the full execution port')
      return response
    })
    const values = new Map<string, string>(), storage = {read: async (key: string) => values.get(key) ?? null, write: async (key: string, value: string) => {values.set(key, value)}}
    const client = new Client(api, storage, () => 'new-message')
    try {
      await client.connect()
      assert.equal(client.conversation!.snapshot().messages.length, 24)
      const at = client.conversation!.snapshot().messages[3]!
      const offset = count === 100 ? -12 : 19
      client.conversation!.remember({id: at.id, position: at.position, offset})
      await client.connect()
      assert.deepEqual(client.conversation!.snapshot().anchor, {id: at.id, position: at.position, offset})
      await client.conversation!.history('older')
      assert.ok(client.conversation!.snapshot().history!.end < count)
      assert.ok(client.conversation!.snapshot().messages.length < 30)
      await client.conversation!.history('latest')
      assert.equal(client.conversation!.snapshot().history!.end, count)
      assert.ok(transferred.every(size => size < 16000))
      assert.equal(machine.revision, revision, 'Reading, paging and bookmarks cannot mutate History')
      t.diagnostic(JSON.stringify({messages: count, tailRecords: page.records.length, bytes, readMs: elapsed}))
    } finally {client.close(); await server.close()}
  }
})

test('imported history shares the bounded conversation window, preserves every ordinal and restores an imported bookmark', async () => {
  let reference = ''
  const importing: Binding = {...chat, step: ({state, messages}) => ({state: true, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id),
    ...(state === null ? {updates: [{kind: 'message', content: {type: 'conversation.history', transcript: {$ref: reference}}}]} : {})})}
  const clock = new TestClock(), f = await setup([importing], new MemoryStore(), clock)
  const writer = new TranscriptWriter(f.history.retain.bind(f.history), {source: 'independent-ACP-peer'}, 'original-import', '/workspace')
  for (let index = 0; index < 1200; index++) await writer.append({role: index % 2 ? 'assistant' : 'user', text: 'Repeated exact message', nativeId: String(index)})
  reference = (await writer.finish('complete')).$ref
  const entry = {target: 'chat', permissions: [], conversation: true as const}, machine = await hostAgentMachine(f, entry)
  const agents = new Agents(machine, {entry, limits}, clock), id = await agents.start(hostAgentId('chat'), undefined, 'imported-history')
  await f.control.pump()
  await machine.send(id, {id: 'current-input', content: 'Current Berry input'})
  await f.control.pump()
  const server = new Host(machine, {token, entry, executionId: id, limits}, clock)
  const values = new Map<string, string>(), storage = {read: async (key: string) => values.get(key) ?? null,
    write: async (key: string, value: string) => {values.set(key, value)}}
  const api = new Api({url: await server.listen(), token}, fetch), client = new Client(api, storage, () => 'identity')
  const revision = machine.revision
  try {
    await client.connect()
    const conversation = client.conversation!, seen = new Set<number>()
    const inspect = () => {
      const messages = conversation.snapshot().messages
      assert.ok(messages.length <= 61)
      for (const message of messages.filter(message => message.inert)) {
        assert.equal(message.content, 'Repeated exact message')
        seen.add(message.transcript!.ordinal)
      }
    }
    inspect()
    assert.equal(conversation.snapshot().messages.at(-1)!.id, 'current-input')
    for (let pages = 0; conversation.hasOlder; pages++) {
      assert.ok(pages < 40)
      const first = conversation.snapshot().messages[0]!
      conversation.remember({id: first.id, position: first.position, offset: 7, transcript: first.transcript!})
      await conversation.history('older'); inspect()
      assert.equal(conversation.snapshot().messages.some(message => message.id === 'current-input'), false, 'No gap to later turns')
    }
    assert.equal(seen.size, 1200, 'Equal text never merges distinct native messages')
    for (let pages = 0; conversation.hasNewer; pages++) {
      assert.ok(pages < 40)
      await conversation.history('newer'); inspect()
    }
    assert.equal(conversation.snapshot().messages.at(-1)!.id, 'current-input')
    await conversation.history('older')
    const saved = conversation.snapshot().messages[10]!, anchor = {id: saved.id, position: saved.position, offset: 9, transcript: saved.transcript!}
    conversation.remember(anchor); await conversation.flush()
    client.close()
    const reopened = new Client(api, storage, () => 'identity')
    try {
      await reopened.connect()
      assert.deepEqual(reopened.conversation!.snapshot().anchor, anchor)
      assert.ok(reopened.conversation!.snapshot().messages.some(message => message.id === saved.id))
      assert.equal(machine.revision, revision, 'Import projection, scrolling and restoration cannot mutate accepted work')
    } finally {reopened.close()}
  } finally {client.close(); await server.close()}
})

test('native message identity joins exact text and media chunks while missing identities preserve repeated messages', async t => {
  let reference = ''
  const importing: Binding = {...chat, step: () => ({state: true, consume: [], calls: [], wait: true,
    updates: [{kind: 'message', content: {type: 'conversation.history', transcript: {$ref: reference}}}]})}
  const clock = new TestClock(), f = await setup([importing], new MemoryStore(), clock)
  const writer = new TranscriptWriter(f.history.retain.bind(f.history), {source: 'any-peer'}, 'chunked-message', '/workspace')
  await writer.append({role: 'assistant', nativeId: 'original', text: 'first '})
  await writer.append({role: 'assistant', nativeId: 'original', text: 'second'})
  const image = await writer.media('image', 'image/png', Buffer.from('exact native media').toString('base64'))
  await writer.append({role: 'assistant', nativeId: 'original', text: '', content: {parts: [image]}})
  await writer.append({role: 'assistant', text: 'Repeated without an ID'})
  await writer.append({role: 'assistant', text: 'Repeated without an ID'})
  await writer.append({role: 'activity', nativeId: 'console', text: 'mcp__playwright__browser_console_messages — pending'})
  await writer.append({role: 'assistant', text: 'Checking console.'})
  await writer.append({role: 'activity', nativeId: 'console', text: 'completed'})
  reference = (await writer.finish('complete')).$ref
  const entry = {target: 'chat', permissions: [], conversation: true as const}, machine = await hostAgentMachine(f, entry)
  const id = await new Agents(machine, {entry, limits}, clock).start(hostAgentId('chat'), undefined, 'native-chunks')
  await f.control.pump()
  const server = new Host(machine, {token, entry, executionId: id, limits}, clock)
  const storage = {read: async () => null, write: async () => {}}
  const client = new Client(new Api({url: await server.listen(), token}, fetch), storage, () => 'identity')
  t.after(async () => {client.close(); await server.close()})
  await client.connect()
  const messages = client.conversation!.snapshot().messages
  assert.equal(messages.length, 5)
  assert.deepEqual(messages[0]!.content, {parts: [{text: 'first second'}, image]})
  assert.equal(messages[0]!.transcript!.ordinal, 0)
  assert.equal(messages[1]!.content, 'Repeated without an ID'); assert.equal(messages[2]!.content, 'Repeated without an ID')
  assert.notEqual(messages[1]!.id, messages[2]!.id)
  assert.equal(messages[3]!.role, 'activity')
  assert.deepEqual(messages[3]!.content, [{id: reference + '/transcript-entry:5', report: {type: 'activity.report', id: 'transcript-entry:5',
    title: 'mcp__playwright__browser_console_messages', status: 'completed'}}])
  assert.equal(messages[4]!.content, 'Checking console.', 'A later status updates the original row without moving it past narration')
})

test('history positions cross continuations and input receipt reconciliation ignores the visible window', async () => {
  const clock = new TestClock(), f = await setup([chat], new MemoryStore(), clock)
  const entry = {target: 'chat', permissions: [], conversation: true as const}
  const machine = await hostAgentMachine(f, entry), agents = new Agents(machine, {entry, limits}, clock)
  try {
    const id = await agents.start(hostAgentId('chat'), undefined, 'history-start')
    await machine.sendBatch(id, Array.from({length: 40}, (_, i) => ({id: `old-${i}`, content: i})))
    await machine.cancel(id)
    clock.time += 1000
    const next = await machine.resume(id, {...limits, deadline: clock.time + 60000})
    await machine.sendBatch(next, Array.from({length: 40}, (_, i) => ({id: `new-${i}`, content: i + 40})))
    const tail = await agents.history(id, {}, 'old-1')
    assert.equal(tail.total, 80); assert.equal(tail.execution.id, next)
    assert.equal(tail.receipt?.executionId, id); assert.equal(tail.receipt?.sequence, 2)
    assert.ok(tail.records.every(item => item.executionId === next && item.at === 2000))
    const around = await agents.history(id, {around: 40})
    assert.ok(around.records.some(item => item.executionId === id && item.at === 1000))
    assert.ok(around.records.some(item => item.executionId === next && item.at === 2000))
    assert.deepEqual(around.records.map(item => item.position), Array.from({length: around.records.length}, (_, i) => i + around.start))
    for (const options of [{after: -1}, {before: 81}, {around: 1.5}, {limit: 129}, {after: 2, before: 1}])
      await assert.rejects(agents.history(id, options), /Invalid/)
    const exported = await machine.export()
    const original = await machine.queries.messages(id)
    const store = new MemoryStore(await Array.fromAsync(f.store.read()))
    await machine.close()
    const reopened = await setup([chat], store, clock), restored = await hostAgentMachine(reopened, entry)
    try {
      assert.deepEqual(await restored.export(), exported)
      assert.deepEqual(await restored.queries.messages(id), original)
    } finally {await restored.close()}
  } finally {await machine.close()}
})

test('one unusually long streamed turn cannot make the visible window unbounded', async () => {
  const streaming: Binding = {...chat, step: () => ({state: null, consume: [], calls: [],
    updates: Array.from({length: 900}, (_, i) => ({kind: 'message' as const, content: 'fragment ' + i})), result: {status: 'completed', content: null}})}
  const f = await setup([streaming])
  try {
    const id = await f.control.start('chat', undefined, [], {calls: 2, steps: 2, concurrency: 1, deadline: 10000})
    await f.control.run(id)
    const tail = await f.control.queries.messages(id)
    assert.equal(tail.total, 900); assert.equal(tail.end - tail.start, 512); assert.equal(tail.partial, true)
    assert.equal(tail.records.length, 128); assert.equal(tail.more, true)
    const older = await f.control.queries.messages(id, {around: tail.start})
    assert.ok(older.start < tail.start); assert.ok(older.end - older.start <= 512)
  } finally {await f.control.close()}
})

test('local sends clear restored reading positions before dispatch, including retries and older windows', async () => {
  const clock = new TestClock(), f = await setup([chat], new MemoryStore(), clock)
  const entry = {target: 'chat', permissions: [], conversation: true as const}
  const machine = await hostAgentMachine(f, entry), agents = new Agents(machine, {entry, limits}, clock)
  const id = await agents.start(hostAgentId('chat'), undefined, 'scroll-start')
  await machine.sendBatch(id, Array.from({length: 80}, (_, i) => ({id: `saved-${i}`, content: `Saved ${i}`})))
  const server = new Host(machine, {token, entry, executionId: id, limits}, clock)
  const values = new Map<string, string>(), storage = {read: async (key: string) => values.get(key) ?? null,
    write: async (key: string, value: string) => {values.set(key, value)}}
  let fail = true, serial = 0, attempts = 0
  const api = new Api({url: await server.listen(), token}, async (url, options) => {
    if (options?.method === 'POST' && String(url).endsWith('/messages')) {
      attempts++
      assert.equal(client.conversation!.snapshot().anchor, null)
      assert.ok([...values.values()].some(value => value.includes('"anchor":null') && value.includes('"pending"')))
      if (fail) {fail = false; throw new TypeError('Controlled lost connection')}
    }
    return fetch(url, options)
  })
  const client = new Client(api, storage, () => `sent-${++serial}`)
  try {
    await client.connect()
    const bookmark = () => {const message = client.conversation!.snapshot().messages[2]!; client.conversation!.remember({id: message.id, position: message.position, offset: 10})}
    bookmark(); await client.connect()
    assert.ok(client.conversation!.snapshot().anchor)
    await client.conversation!.edit({text: 'From a restored tail', attachments: []})
    await client.conversation!.send()
    assert.equal(client.conversation!.snapshot().anchor, null)
    assert.equal(client.conversation!.snapshot().followRequest, 1)
    const pending = client.conversation!.snapshot().pending?.id
    assert.ok(pending)
    bookmark()
    await client.conversation!.send()
    assert.equal(client.conversation!.snapshot().followRequest, 2)
    assert.equal(client.conversation!.snapshot().anchor, null)
    assert.equal(client.conversation!.snapshot().pending, undefined)
    assert.equal(serial, 1, 'Retry retains the original message identity')
    await client.conversation!.history('older')
    assert.equal(client.conversation!.hasNewer, true)
    bookmark()
    await client.conversation!.edit({text: 'From an earlier page', attachments: []})
    await client.conversation!.send()
    assert.equal(client.conversation!.snapshot().followRequest, 3)
    assert.equal(client.conversation!.snapshot().error, undefined)
    assert.equal(client.conversation!.snapshot().pending, undefined)
    assert.equal(client.conversation!.snapshot().anchor, null)
    assert.equal(client.conversation!.hasNewer, false)
    await client.connect()
    assert.equal(client.conversation!.snapshot().anchor, null)
    assert.equal((await agents.history(id)).total, 82)
    // Input admission and its SSE projection can complete on different turns.
    const until = Date.now() + 2000
    while (client.conversation!.snapshot().history?.total !== 82 && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.equal(client.conversation!.snapshot().history!.total, 82)
    assert.equal(attempts, 3)
  } finally {client.close(); await server.close()}
})

test('a same-instance continuation preserves mounted messages, draft and reading position at every observation', async () => {
  const clock = new TestClock(), f = await setup([chat], new MemoryStore(), clock)
  const entry = {target: 'chat', permissions: [], conversation: true as const}
  const machine = await hostAgentMachine(f, entry), agents = new Agents(machine, {entry, limits}, clock)
  const id = await agents.start(hostAgentId('chat'), undefined, 'continuity')
  await machine.send(id, {id: 'original', content: 'Keep this message mounted'})
  const server = new Host(machine, {token, entry, executionId: id, limits}, clock)
  const values = new Map<string, string>(), storage = {read: async (key: string) => values.get(key) ?? null,
    write: async (key: string, value: string) => {values.set(key, value)}}
  const client = new Client(new Api({url: await server.listen(), token}, fetch), storage, () => 'identity')
  try {
    await client.connect()
    const conversation = client.conversation!, original = conversation.snapshot().messages[0]!
    await conversation.edit({text: 'Unsent draft', attachments: []})
    const anchor = {id: original.id, position: original.position, offset: 7}
    conversation.remember(anchor)
    const seen: ReturnType<typeof conversation.snapshot>[] = []
    const unsubscribe = conversation.subscribe(() => seen.push(conversation.snapshot()))
    await machine.cancel(id)
    const next = await machine.resume(id, {...limits, deadline: clock.now() + limits.timeout})
    await client.refreshAgents()
    unsubscribe()
    assert.equal(conversation.snapshot().executionId, next, JSON.stringify({clientError: client.snapshot().error, conversation: conversation.snapshot()}))
    assert.equal(client.conversation, conversation)
    assert.ok(seen.length > 0)
    for (const state of seen) {
      assert.equal(state.messages[0], original, 'An admission change cannot replace an existing message')
      assert.equal(state.status, 'connected')
      assert.deepEqual(state.anchor, anchor)
      assert.equal(state.draft.text, 'Unsent draft')
    }
  } finally {client.close(); await server.close()}
})
