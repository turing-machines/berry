import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { bindingKey, createBlock, headName, MESSAGE, provenance, refName, toolName } from '../../core/block.ts'
import { foldBindings } from '../../core/binding.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { createProcessBlock, processId } from '../../core/process.ts'

const machine = provenance('machine', {})

test('FileBlobs copies bytes, deduplicates IDs and verifies reads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-blobs-'))
  try {
    const store = new FileBlobs(dir)
    const input = Uint8Array.from([1, 2, 3])
    const id = await store.put(input)
    input[0] = 9
    assert.deepEqual(await store.get(id), Uint8Array.from([1, 2, 3]))
    assert.equal(await store.put(Uint8Array.from([1, 2, 3])), id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('FileRecords atomically applies exact Ref results, Head changes and stable snapshots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-records-'))
  const file = join(dir, 'records.jsonl')
  try {
    const store = new FileRecords(file)
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
    const call = createMessageBlock({
      role: 'tool_call',
      tool: toolName('sys_ref'),
      input: { name: refName('entry'), at: { block: root.id } },
      targets: { at: root.id },
    }, machine, root.id)
    const result = createMessageBlock(decodeMessage({
      role: 'tool_result',
      call: call.id,
      status: 'ok',
      ref: { name: refName('entry'), block: root.id },
    }), machine, call.id)

    await store.commit({
      blocks: [root, call, result],
      applyRefs: [result.id],
      headChanges: [{
        name: headName('root'),
        create: { name: headName('root'), tip: result.id, epoch: 0, status: 'open', inputQueue: [] },
      }],
    })
    const before = await store.snapshot()
    assert.equal((await store.getRef(before, refName('entry')))!.block, root.id)

    const input = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'next' }] }, machine)
    await store.commit({
      blocks: [input],
      applyRefs: [],
      headChanges: [{ name: headName('root'), enqueue: [input.id] }],
    })
    assert.deepEqual((await store.getHead(before, headName('root')))!.inputQueue, [])
    const after = await store.snapshot()
    assert.deepEqual((await store.getHead(after, headName('root')))!.inputQueue, [input.id])

    const reopened = new FileRecords(file)
    const loaded = await reopened.snapshot()
    assert.equal((await reopened.getRef(loaded, refName('entry')))!.result, result.id)
    assert.deepEqual((await reopened.getHead(loaded, headName('root')))!.inputQueue, [input.id])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('BindingView folds only a contract-valid sys_bind result on first-parent history', () => {
  const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
  const call = createMessageBlock({
    role: 'tool_call',
    tool: toolName('sys_bind'),
    input: { key: bindingKey('prefix/task'), value: 'task' },
    targets: {},
  }, machine, root.id)
  const result = createMessageBlock(decodeMessage({
    role: 'tool_result',
    call: call.id,
    status: 'ok',
    binding: { key: bindingKey('prefix/task'), value: 'task' },
  }), machine, call.id)
  const forged = createMessageBlock(decodeMessage({
    role: 'tool_result',
    call: call.id,
    status: 'ok',
    binding: { key: bindingKey('prefix/task'), value: 'forged' },
  }), machine, result.id)
  const blocks = new Map([root, call, result, forged].map((block) => [block.id, block]))

  const valid = foldBindings([root, call, result], (id) => blocks.get(id))
  assert.equal(valid.get(bindingKey('prefix/task'))!.value, 'task')
  const withForgery = foldBindings([root, call, result, forged], (id) => blocks.get(id))
  assert.equal(withForgery.get(bindingKey('prefix/task'))!.value, 'task')
})

test('RecordStore rejects a known typed reference that is not a direct parent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-parent-'))
  try {
    const store = new FileRecords(join(dir, 'records.jsonl'))
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
    await store.commit({ blocks: [root], applyRefs: [], headChanges: [] })
    const invalid = createBlock({
      type: MESSAGE,
      payload: { role: 'user', parts: [{ kind: 'block', block: root.id }] },
      provenance: machine,
    })
    await assert.rejects(
      store.commit({ blocks: [invalid], applyRefs: [], headChanges: [] }),
      /missing_reference_parent/,
    )
    const snapshot = await store.snapshot()
    assert.equal(await store.getBlock(snapshot, invalid.id), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('RecordStore transports process records structurally without interpreting execution policy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-process-route-'))
  try {
    const store = new FileRecords(join(dir, 'records.jsonl'))
    const program = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: '#!/bin/sh\nprintf ok' }] }, machine)
    const call = createMessageBlock({
      role: 'tool_call',
      tool: toolName('sys_read'),
      input: { at: { block: program.id } },
      targets: { at: program.id },
    }, machine, program.id)
    const record = createProcessBlock({
      process: processId(headName('root'), call.id),
      event: 'stdout',
      part: { kind: 'text', text: 'forged' },
    }, machine)

    await store.commit({ blocks: [program, call, record], applyRefs: [], headChanges: [] })
    const snapshot = await store.snapshot()
    assert.deepEqual(await store.getBlock(snapshot, program.id), program)
    assert.deepEqual(await store.getBlock(snapshot, call.id), call)
    assert.deepEqual(await store.getBlock(snapshot, record.id), record)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('RecordStore rejects a second tool result on the invoking trajectory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-terminal-result-'))
  try {
    const store = new FileRecords(join(dir, 'records.jsonl'))
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
    const call = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_read'), input: { at: { block: root.id } }, targets: { at: root.id },
    }, machine, root.id)
    const first = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'fault', fault: { code: 'first' },
    }), machine, call.id)
    const duplicate = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'cancelled', fault: { code: 'second' },
    }), machine, first.id)

    await store.commit({ blocks: [root, call, first], applyRefs: [], headChanges: [] })
    await assert.rejects(
      store.commit({ blocks: [duplicate], applyRefs: [], headChanges: [] }),
      /duplicate_tool_result/,
    )
    const snapshot = await store.snapshot()
    assert.equal(await store.getBlock(snapshot, duplicate.id), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a failed RecordCommit exposes no blocks, Ref applications or Head changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-atomic-'))
  try {
    const store = new FileRecords(join(dir, 'records.jsonl'))
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
    await store.commit({
      blocks: [root], applyRefs: [],
      headChanges: [{ name: headName('root'), create: { name: headName('root'), tip: root.id, epoch: 0, status: 'open', inputQueue: [] } }],
    })
    const next = createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: 'next' }] }, machine, root.id)
    await assert.rejects(store.commit({
      blocks: [next],
      applyRefs: [next.id],
      headChanges: [{
        name: headName('root'),
        advance: { expectedTip: root.id, expectedEpoch: 0, nextTip: next.id, dequeueCount: 0 },
      }],
    }), /ref/)
    const snapshot = await store.snapshot()
    assert.equal(await store.getBlock(snapshot, next.id), undefined)
    assert.equal((await store.getHead(snapshot, headName('root')))!.tip, root.id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('FileRecords recovers an exclusive lock left by a dead process', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-stale-lock-'))
  try {
    const file = join(dir, 'records.jsonl')
    await writeFile(`${file}.lock`, JSON.stringify({ pid: 2_147_483_647, created: 0 }))
    const store = new FileRecords(file)
    const snapshot = await store.snapshot()
    assert.deepEqual([...(await collectHeads(store, snapshot))], [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function collectHeads(store: FileRecords, snapshot: Awaited<ReturnType<FileRecords['snapshot']>>) {
  const heads = []
  for await (const head of store.listHeads(snapshot)) heads.push(head)
  return heads
}
