import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Reset } from '../composition/reset.ts'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { Machine } from '../machine/machine.ts'
import {Agents} from '../machine/agents.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Host } from '../composition/host.ts'
import { ask, configuration, token } from './fixtures/server-bindings.ts'
import { Api } from '../clients/shared/api.ts'
import { Conversation } from '../clients/app/src/conversation.ts'
import { address } from '../machine/memory/value.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'

test('reset validates its machine before cleanup and releases the discarded database pages', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-pages-')), path = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(path), () => 'page-owner')
  await history.commit(history.revision, [{type: 'fixture'}], ['retained-private-payload:'.repeat(65536)])
  const revision = history.revision
  await history.close()
  assert.ok(statSync(path).size > 1000000)
  let cleaned = false
  await assert.rejects(History.erase(new FileStore(path), {machineId: 'another-machine', generation: 0}, () => {cleaned = true}), /does not match/)
  assert.equal(cleaned, false)
  const reset = new Reset(directory)
  reset.request('page-owner', 0)
  await reset.complete()
  assert.ok(statSync(path).size < 65536, 'Reset must release discarded SQLite pages')
  const reopened = await History.open(new FileStore(path), () => {throw new Error('Identity must survive')})
  assert.equal(reopened.generation, revision)
  assert.equal(reopened.machineId, 'page-owner')
  await reopened.close()
})

test('reset preserves uncertain process journals and erases only confirmed completed owners', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-owners-')), state = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(state), () => 'owner-reset')
  await history.commit(history.revision, [{type: 'fixture'}], ['keep until ownership settles'])
  await history.close()
  const owners = state + '.processes', owner = join(owners, 'a'.repeat(64))
  mkdirSync(owner, {recursive: true})
  writeFileSync(join(owner, 'owner.json'), JSON.stringify({token: 'original'}))
  writeFileSync(join(owner, 'journal.json'), JSON.stringify({token: 'original', finished: false, observation: {state: 'running'}}))
  const reset = new Reset(directory)
  reset.request('owner-reset', 0)
  await assert.rejects(reset.complete(), /unconfirmed process owner/)
  assert.equal(reset.pending, true)
  assert.equal(readdirSync(owners).length, 1)
  writeFileSync(join(owner, 'journal.json'), JSON.stringify({token: 'original', finished: true, observation: {state: 'exited'}}))
  await reset.complete()
  assert.equal(readdirSync(directory).includes('machine.sqlite.processes'), false)
})

test('reset retains identity, deletes values and files, and never reuses execution or revision identities', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const state = join(directory, 'machine.sqlite'), workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'private.txt'), 'erase workspace')
  writeFileSync(join(directory, 'host.json'), 'keep configuration')
  const secret = 'unique-private-history-marker-4272'
  const clock = new SystemClock()
  const first = new Machine((await Control.open((await History.open(new FileStore(state), () => 'reset-test')), new Bindings([ask]), clock, 2)))
  const id = await first.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
  await first.send(id, { id: 'private', content: secret })
  const revision = first.revision
  const reset = new Reset(directory)
  reset.request(first.id, first.generation)
  await assert.rejects(() => reset.complete(), /locked/, 'A live writer prevents destructive workspace cleanup')
  assert.equal(readFileSync(join(workspace, 'private.txt'), 'utf8'), 'erase workspace')
  await first.close()
  // A new owner finishes the durable request before booting any work.
  await new Reset(directory).complete()
  assert.deepEqual(readdirSync(workspace), [])
  assert.equal(readFileSync(join(directory, 'host.json'), 'utf8'), 'keep configuration')
  assert.equal(reset.pending, false)
  const history = await History.open(new FileStore(state), () => { throw new Error('Identity must survive') })
  assert.equal(history.machineId, 'reset-test')
  assert.equal(history.generation, revision)
  await assert.rejects(async () => (await history.value(address(secret))), /Unknown value/)
  await assert.rejects(async () => await history.reset(0), /generation changed/)
  const second = new Machine((await Control.open(history, new Bindings([ask]), clock, 2)))
  const next = await second.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
  assert.notEqual(next, id)
  assert.throws(() => second.inspect(id))
  assert.equal((await second.inspect(next, second.revision)).id, next)
  await assert.rejects(async () => (await second.inspect(next, revision)), /Invalid history revision/)
  await second.close()
  const db = new DatabaseSync(state)
  try {
    assert.equal(db.prepare('SELECT MIN(sequence) AS value FROM commits').get()!['value'], revision)
    assert.equal(db.prepare('PRAGMA integrity_check').get()!['integrity_check'], 'ok')
  } finally { db.close() }
  assert.equal(readFileSync(state).includes(Buffer.from(secret)), false)
  // Crash after the reset commit but before removing its marker must not erase
  // anything from the already-published generation on the next boot.
  writeFileSync(join(workspace, 'new.txt'), 'new generation')
  reset.request('reset-test', 0)
  await reset.complete()
  assert.equal(readFileSync(join(workspace, 'new.txt'), 'utf8'), 'new generation')
})

test('reset refuses a replaced workspace root and keeps the pending intent', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-link-'))
  const outside = mkdtempSync(join(tmpdir(), 'berry-reset-outside-'))
  t.after(() => { rmSync(directory, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
  await (await History.open(new FileStore(join(directory, 'machine.sqlite')), () => 'link-test')).close()
  writeFileSync(join(outside, 'keep.txt'), 'outside')
  symlinkSync(outside, join(directory, 'workspace'), 'junction')
  const reset = new Reset(directory)
  reset.request('link-test', 0)
  await assert.rejects(() => reset.complete(), /owned directory/)
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'outside')
  assert.equal(reset.pending, true)
})

test('client reconciles a lost reset acknowledgement, clears its draft, and rejects a stale generation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-http-'))
  const state = join(directory, 'machine.sqlite'), reset = new Reset(directory), clock = new SystemClock()
  const values = new Map<string, string>()
  const chat = { ...ask, resume: () => null, step: () => ({ state: null, consume: [], calls: [], wait: true as const }) }
  let server: Host, url: string, generation = 0, posts = 0
  const start = async (port = 0) => {
    const history = await History.open(new FileStore(state), () => 'http-reset'), bindings = new Bindings([chat])
    const control = await Control.open(history, bindings, clock, 2)
    const entry = {...configuration.entry, conversation: true as const}
    const machine = await hostAgentMachine({history, control, bindings}, entry)
    generation = machine.generation
    const executionId = await new Agents(machine, {entry, limits: {...configuration.limits, timeout: 60000}}, clock).start(hostAgentId('ask'), {}, 'reset-startup')
    server = new Host(machine, {...configuration, entry, executionId}, clock, [], () => reset.request(machine.id, machine.generation))
    url = await server.listen(port)
  }
  await start()
  const oldServer = server!, address = url!
  let restarting = true
  const restarted = oldServer.closed.then(async () => { if (restarting) { await reset.complete(); await start(Number(new URL(address).port)) } })
  const request: typeof fetch = async (input, init) => {
    const response = await fetch(input, init)
    if (String(input).endsWith('/reset')) { posts++; await response.text(); throw new Error('Injected lost acknowledgement') }
    return response
  }
  const client = new Conversation(new Api({ url: address, token }, request),
    { read: async key => values.get(key) ?? null, write: async (key, value) => { values.set(key, value) } }, () => 'input')
  t.after(async () => { restarting = false; client.close(); await restarted; await server!.close(); rmSync(directory, { recursive: true, force: true }) })
  await client.connect()
  const previous = client.snapshot().executionId
  await client.edit({ text: 'private draft', attachments: [{ mediaType: 'image/png', raw: 'YWJj' }] })
  await client.reset()
  assert.equal(posts, 1)
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().machineId, 'http-reset')
  assert.notEqual(client.snapshot().executionId, previous)
  assert.ok(generation > 0)
  assert.deepEqual(client.snapshot().draft, { text: '', attachments: [] })
  assert.deepEqual(client.snapshot().messages, [])
  assert.equal([...values.values()].some(value => value.includes('private draft') || value.includes('YWJj')), false)
  const stale = await fetch(address + '/reset', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ generation: 0 }) })
  assert.equal(stale.status, 409)
  await stale.text()
  assert.equal(reset.pending, false)
  await client.edit({ text: 'new draft', attachments: [] })
  await client.connect()
  assert.equal(client.snapshot().draft.text, 'new draft')
})
