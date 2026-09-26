import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Reset } from '../composition/reset.ts'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { Machine } from '../machine/machine.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Server } from '../server/http.ts'
import { ask, configuration, token } from './fixtures/server-bindings.ts'
import { Api } from '../clients/app/src/api.ts'
import { Conversation } from '../clients/app/src/conversation.ts'
import { address } from '../machine/memory/value.ts'

test('reset retains identity, deletes values and files, and never reuses execution or revision identities', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const state = join(directory, 'machine.sqlite'), workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'private.txt'), 'erase workspace')
  writeFileSync(join(directory, 'host.json'), 'keep configuration')
  const secret = 'unique-private-history-marker-4272'
  const clock = new SystemClock()
  const first = new Machine(new Control(new History(new FileStore(state), () => 'reset-test'), new Bindings([ask]), clock, 2))
  const id = first.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
  first.send(id, { id: 'private', content: secret })
  const revision = first.revision
  const reset = new Reset(directory)
  reset.request(first.id, first.generation)
  assert.throws(() => reset.complete(), /locked/, 'A live writer prevents destructive workspace cleanup')
  assert.equal(readFileSync(join(workspace, 'private.txt'), 'utf8'), 'erase workspace')
  first.close()
  // A new owner finishes the durable request before booting any work.
  new Reset(directory).complete()
  assert.deepEqual(readdirSync(workspace), [])
  assert.equal(readFileSync(join(directory, 'host.json'), 'utf8'), 'keep configuration')
  assert.equal(reset.pending, false)
  const history = new History(new FileStore(state), () => { throw new Error('Identity must survive') })
  assert.equal(history.machineId, 'reset-test')
  assert.equal(history.generation, revision)
  assert.throws(() => history.value(address(secret)), /Unknown value/)
  assert.throws(() => history.reset(0), /generation changed/)
  const second = new Machine(new Control(history, new Bindings([ask]), clock, 2))
  const next = second.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
  assert.notEqual(next, id)
  assert.throws(() => second.inspect(id))
  assert.equal(second.inspect(next, second.revision).id, next)
  assert.throws(() => second.inspect(next, revision), /Invalid history revision/)
  second.close()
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
  reset.complete()
  assert.equal(readFileSync(join(workspace, 'new.txt'), 'utf8'), 'new generation')
})

test('reset refuses a replaced workspace root and keeps the pending intent', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-link-'))
  const outside = mkdtempSync(join(tmpdir(), 'berry-reset-outside-'))
  t.after(() => { rmSync(directory, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
  new History(new FileStore(join(directory, 'machine.sqlite')), () => 'link-test').close()
  writeFileSync(join(outside, 'keep.txt'), 'outside')
  symlinkSync(outside, join(directory, 'workspace'), 'junction')
  const reset = new Reset(directory)
  reset.request('link-test', 0)
  assert.throws(() => reset.complete(), /owned directory/)
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'outside')
  assert.equal(reset.pending, true)
})

test('client reconciles a lost reset acknowledgement, clears its draft, and rejects a stale generation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-http-'))
  const state = join(directory, 'machine.sqlite'), reset = new Reset(directory), clock = new SystemClock()
  const values = new Map<string, string>()
  let server: Server, url: string, generation = 0, posts = 0
  const start = async (port = 0) => {
    const machine = new Machine(new Control(new History(new FileStore(state), () => 'http-reset'), new Bindings([ask]), clock, 2))
    generation = machine.generation
    const executionId = machine.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
    server = new Server(machine, { ...configuration, executionId }, clock, [], () => reset.request(machine.id, machine.generation))
    url = await server.listen(port)
  }
  await start()
  const oldServer = server!, address = url!
  let restarting = true
  const restarted = oldServer.closed.then(async () => { if (restarting) { reset.complete(); await start(Number(new URL(address).port)) } })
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
