import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { isRecord } from '../../core/codec.ts'
import { headName } from '../../core/block.ts'
import { Machine } from '../../machine/machine.ts'
import type { Llm, LlmEvent } from '../../ports/llm.ts'
import { EventLog } from '../../server/events.ts'
import { BerryHttp } from '../../server/http.ts'

class EchoLlm implements Llm {
  async *generate(): AsyncIterable<LlmEvent> {
    yield { kind: 'text', text: 'echo' }
  }
}

test('transient wait releases immediately when its request is aborted', async () => {
  const events = new EventLog()
  const controller = new AbortController()
  const waiting = events.wait(headName('root'), 0, 30_000, controller.signal)
  controller.abort()
  assert.deepEqual(await waiting, [])
})

test('HTTP admission streams transient events and synchronizes committed Head blocks', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-server-'))
  const events = new EventLog()
  const machine = new Machine({
    records: new FileRecords(join(dir, 'records.jsonl')),
    blobs: new FileBlobs(join(dir, 'blobs')),
    llm: new EchoLlm(),
    observe: events.observe,
  })
  const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'echo' } } })
  const before = (await machine.readHead(root))!
  const http = new BerryHttp(machine, events, { token: 'secret', syncPollMs: 1 })
  const address = await listen(http, context)
  if (address === undefined) {
    await rm(dir, { recursive: true, force: true })
    return
  }
  const base = `http://${address.host}:${address.port}`
  try {
    const unauthorized = await fetch(`${base}/v1/heads`)
    assert.equal(unauthorized.status, 401)

    const admitted = await fetch(`${base}/v1/heads/root/messages`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret', 'content-type': 'application/json' },
      body: JSON.stringify({ parts: [{ kind: 'text', text: 'hello' }] }),
    })
    assert.equal(admitted.status, 202)
    assert.ok(isRecord(await admitted.json()))
    await machine.settled()

    const synced = await fetch(`${base}/v1/heads/root/sync?after=${encodeURIComponent(before.tip)}&wait=0`, {
      headers: { authorization: 'Bearer secret' },
    })
    assert.equal(synced.status, 200)
    const state = await synced.json()
    assert.ok(isRecord(state) && Array.isArray(state.blocks))
    assert.ok(isRecord(state.config) && isRecord(state.config.model) && state.config.model.model === 'echo')
    assert.ok(state.blocks.some((block) => isRecord(block) && isRecord(block.payload) && block.payload.role === 'assistant'))

    const transient = await fetch(`${base}/v1/heads/root/events?after=0&wait=0`, {
      headers: { authorization: 'Bearer secret' },
    })
    const stream = await transient.json()
    assert.ok(isRecord(stream) && Array.isArray(stream.events))
    const kinds = stream.events.flatMap((record) => isRecord(record) && isRecord(record.event) && typeof record.event.kind === 'string'
      ? [record.event.kind]
      : [])
    assert.ok(kinds.indexOf('text') >= 0)
    assert.ok(kinds.indexOf('settled') > kinds.indexOf('text'))
    assert.ok(kinds.includes('status'))
  } finally {
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('HTTP blob ingress preserves bytes behind the committed descriptor', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-server-blob-'))
  const events = new EventLog()
  const machine = new Machine({
    records: new FileRecords(join(dir, 'records.jsonl')),
    blobs: new FileBlobs(join(dir, 'blobs')),
    llm: new EchoLlm(),
    observe: events.observe,
  })
  await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'echo' } } })
  const http = new BerryHttp(machine, events)
  const address = await listen(http, context)
  if (address === undefined) {
    await rm(dir, { recursive: true, force: true })
    return
  }
  const base = `http://${address.host}:${address.port}`
  try {
    const bytes = Uint8Array.from([1, 2, 3, 4])
    const admitted = await fetch(`${base}/v1/heads/root/blobs?interrupt=false`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: bytes,
    })
    assert.equal(admitted.status, 202)
    const result = await admitted.json()
    assert.ok(isRecord(result) && typeof result.block === 'string')

    const descriptorResponse = await fetch(`${base}/v1/blocks/${encodeURIComponent(result.block)}`)
    const descriptor = await descriptorResponse.json()
    assert.ok(isRecord(descriptor) && isRecord(descriptor.block) && isRecord(descriptor.block.payload))
    const blob = descriptor.block.payload.blob
    assert.equal(typeof blob, 'string')
    const stored = await fetch(`${base}/v1/blobs/${encodeURIComponent(String(blob))}`)
    assert.deepEqual(new Uint8Array(await stored.arrayBuffer()), bytes)
    await machine.settled()
  } finally {
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
})

async function listen(http: BerryHttp, context: TestContext): Promise<Readonly<{ host: string; port: number }> | undefined> {
  try {
    return await http.listen()
  } catch (error) {
    if (isCode(error, 'EPERM')) {
      context.skip('sandbox forbids loopback listeners')
      return undefined
    }
    throw error
  }
}

function isCode(error: unknown, code: string): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === code
}
