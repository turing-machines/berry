import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { Machine } from '../../machine/machine.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

test('compaction is only Ref plus Prefix and Window bindings, with the summary projected once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-compaction-'))
  try {
    const llm = new CompactionLlm()
    const machine = new Machine({
      records: new FileRecords(join(dir, 'records.jsonl')),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'compact' } } })
    await machine.run(root)

    const context = llm.contexts[1]!
    const occurrences = JSON.stringify(context).match(/COMPACT_SUMMARY/g) ?? []
    assert.equal(occurrences.length, 1)
    assert.equal(context.messages.find((message) => JSON.stringify(message).includes('COMPACT_SUMMARY'))!.role, 'system')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class CompactionLlm implements Llm {
  readonly contexts: LlmContext[] = []

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    if (this.contexts.length === 1) {
      yield { kind: 'text', text: 'COMPACT_SUMMARY' }
      yield* call('ref', 'sys_ref', { name: 'memory/current' })
      yield* call('prefix', 'sys_bind', { key: 'prefix/memory', at: { ref: 'memory/current' } })
      yield* call('floor', 'sys_bind', { key: 'window/after', at: { ref: 'memory/current' } })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

function* call(id: string, name: string, input: unknown): Iterable<LlmEvent> {
  yield { kind: 'tool_start', id, name }
  yield { kind: 'tool_input', id, fragment: JSON.stringify(input) }
  yield { kind: 'tool_end', id }
}
