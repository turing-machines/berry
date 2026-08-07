import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { LlmContent, LlmMedia } from '../../aci/types.ts'
import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { createBlobBlock, createBlobId, provenance } from '../../core/block.ts'
import { decodeMessage } from '../../core/message.ts'
import { Machine } from '../../machine/machine.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

class MediaLlm implements Llm {
  context: LlmContext | undefined

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.context = context
    yield { kind: 'text', text: 'seen' }
  }
}

class ReadLlm implements Llm {
  readonly contexts: LlmContext[] = []
  private readonly block: string

  constructor(block: string) {
    this.block = block
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    if (this.contexts.length === 1) {
      yield { kind: 'tool_start', id: 'read', name: 'sys_read' }
      yield { kind: 'tool_input', id: 'read', fragment: JSON.stringify({ at: { block: this.block } }) }
      yield { kind: 'tool_end', id: 'read' }
      return
    }
    yield { kind: 'text', text: 'read' }
  }
}

test('Machine loads current FIFO blob bytes from BlobStore before the provider call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-media-'))
  try {
    const blobs = new FileBlobs(join(dir, 'blobs'))
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new MediaLlm()
    const machine = new Machine({ records, blobs, llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'media' } } })
    const bytes = Uint8Array.from([4, 5, 6, 7])
    const id = await blobs.put(bytes)
    const descriptor = createBlobBlock(id, 'image/png', bytes.byteLength, provenance('adapter', {}))
    await records.commit({ blocks: [descriptor], applyRefs: [], headChanges: [] })

    await machine.enqueue(root, descriptor.id)
    await machine.settled()

    const media = findMedia(llm.context!.messages.find((message) => message.role === 'user')!.content)
    assert.ok(media)
    assert.deepEqual(media.bytes, bytes)
    assert.equal(media.block, descriptor.id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the direct blob returned by current sys_read is hydrated for exactly its continuation pass', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-read-media-'))
  try {
    const blobs = new FileBlobs(join(dir, 'blobs'))
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const bytes = Uint8Array.from([8, 9, 10])
    const id = await blobs.put(bytes)
    const descriptor = createBlobBlock(id, 'image/png', bytes.byteLength, provenance('adapter', {}))
    await records.commit({ blocks: [descriptor], applyRefs: [], headChanges: [] })
    const llm = new ReadLlm(descriptor.id)
    const machine = new Machine({ records, blobs, llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'media' } } })

    await machine.run(root)

    const result = llm.contexts[1]!.messages.find((message) => message.role === 'tool_result' && findMedia(message.content) !== undefined)
    assert.ok(result)
    const media = findMedia(result.content)
    assert.ok(media, JSON.stringify(result.content))
    assert.deepEqual(media.bytes, bytes)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('generated media bytes become one durable descriptor referenced by the assistant', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-output-media-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const blobs = new FileBlobs(join(dir, 'blobs'))
    const bytes = Uint8Array.from([9, 8, 7])
    const machine = new Machine({ records, blobs, llm: new OutputMediaLlm(bytes) })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'media' } } })
    const settled = await machine.step(root)
    assert.ok(settled.assistant)

    const snapshot = await records.snapshot()
    const assistant = decodeMessage((await records.getBlock(snapshot, settled.assistant))!.payload)
    assert.ok(assistant.role === 'assistant' && assistant.parts[0]?.kind === 'block')
    const descriptor = (await records.getBlock(snapshot, assistant.parts[0].block))!
    assert.equal((descriptor.payload as { mediaType: string }).mediaType, 'image/png')
    const blob = (descriptor.payload as { blob: ReturnType<typeof createBlobId> }).blob
    assert.deepEqual(await blobs.get(blob), bytes)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class OutputMediaLlm implements Llm {
  private readonly bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }

  async *generate(): AsyncIterable<LlmEvent> {
    yield { kind: 'media', mediaType: 'image/png', bytes: this.bytes }
  }
}

function findMedia(content: LlmContent): LlmMedia | undefined {
  if (content !== null && typeof content === 'object' && !Array.isArray(content)) {
    if ('kind' in content && content.kind === 'media') return content as LlmMedia
    for (const value of Object.values(content)) {
      const found = findMedia(value)
      if (found !== undefined) return found
    }
  }
  if (Array.isArray(content)) {
    for (const value of content) {
      const found = findMedia(value)
      if (found !== undefined) return found
    }
  }
  return undefined
}
