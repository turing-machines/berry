import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {agentFixture} from './fixtures/agent-ui.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'
import {openDestination} from '../clients/shared/opening.ts'

test('ten independent views share work, keep separate drafts and navigate during unconfirmed delivery', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-presentations-'))
  const fixture = await agentFixture(join(directory, 'machine.sqlite'))
  const token = 'presentation-test-token-at-least-32-characters'
  const host = new Host(fixture.machine, {entry: fixture.entry, token,
    limits: {calls: 64, steps: 128, concurrency: 4, timeout: 60000}}, new SystemClock())
  const url = await host.listen(), signal = AbortSignal.timeout(20000)
  const api = new Api({url, token}, fetch)
  const {sessionId, executionId: execution} = await api.openAgent(fixture.tutor.id, signal)
  const session = (await api.sessions(signal)).find(item => item.id === sessionId)!
  const info = await api.info(signal)
  const target = {kind: 'thread' as const, machineId: info.machineId, generation: info.generation, id: session.id}
  const values = new Map<string, string>()
  const storage = {read: async (key: string) => values.get(key) ?? null, write: async (key: string, value: string) => {values.set(key, value)}}
  let held = false
  let replaced = false
  const request: typeof fetch = async (input, init) => {
    assert.ok(!/\/(observations|events)\b/.test(new URL(String(input)).pathname), 'Held event streams never reserve a request connection')
    if (held && String(input).endsWith('/messages')) await delay(10000, undefined, {signal: init!.signal!})
    if (replaced && String(input) === url + '/machine') return Response.json({...info, machineId: 'replacement'})
    return fetch(input, init)
  }
  let streams = 0
  const stream: typeof fetch = (input, init) => {streams++; return fetch(input, init)}
  const clients = Array.from({length: 10}, (_, index) => new Client(new Api({url, token}, request, undefined, stream), storage, randomUUID, `view-${index}`, target))
  t.after(async () => {for (const client of clients) client.close(); await host.close(); rmSync(directory, {recursive: true, force: true})})
  await Promise.all(clients.map(client => client.connect()))
  assert.equal(fixture.requests.length, 0, 'Opening exact threads cannot infer or invoke')
  assert.ok(streams >= 10, 'Every view observes through the stream transport')
  await Promise.all(clients.map((client, index) => client.conversation!.edit({text: `Draft ${index}`, attachments: []})))
  await Promise.all(clients.map(client => client.conversation!.send()))
  // The machine's bounded input queue remains authoritative. Retry retained
  // unconfirmed messages after consumers drain it, with their original IDs.
  await delay(200)
  await Promise.all(clients.filter(client => client.conversation!.snapshot().pending).map(client => client.conversation!.send()))
  for (let attempt = 0; attempt < 100 && clients.some(client => client.conversation!.snapshot().messages.filter(item => item.role === 'user').length !== 10); attempt++) await delay(50)
  for (const client of clients) assert.equal(client.conversation!.snapshot().messages.filter(item => item.role === 'user').length, 10)
  held = true
  const first = clients[0]!
  await first.conversation!.edit({text: 'Pending at original target', attachments: []})
  const sending = first.conversation!.send()
  await delay(30)
  assert.ok(first.conversation!.snapshot().pending)
  await first.select(fixture.assistant.id)
  assert.equal(first.snapshot().agentId, fixture.assistant.id, 'Navigation never waits for old delivery')
  held = false
  await sending
  await first.selectSession(session.id)
  assert.equal(first.conversation!.snapshot().pending?.content, 'Pending at original target')
  await first.conversation!.send()
  assert.equal(first.conversation!.snapshot().pending, undefined)
  // Other views may still acknowledge inputs. Observe this opening's requests
  // directly; a global History revision can advance independently of it.
  for (let attempt = 0; attempt < 200 && !fixture.machine.inspect(execution).waitingInput; attempt++) await delay(50)
  assert.ok(fixture.machine.inspect(execution).waitingInput, 'The session answered and waits for input')
  const openingRequests: string[] = []
  const openingApi = new Api({url, token}, async (input, init) => {
    openingRequests.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
    return fetch(input, init)
  })
  await assert.rejects(openDestination(openingApi, {...target, machineId: 'different'}, AbortSignal.timeout(20000)), /another machine/)
  assert.deepEqual(openingRequests, ['GET /machine'], 'A different machine destination cannot submit work')
  replaced = true
  await first.connect()
  assert.equal(first.snapshot().status, 'offline')
  assert.match(first.snapshot().error!, /another machine/)
  assert.equal(first.snapshot().threadId, session.id, 'Reconnect cannot substitute another agent')
})
