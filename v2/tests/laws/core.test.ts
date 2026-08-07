import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BLOB,
  createBlobBlock,
  createBlobId,
  headName,
  provenance,
  toolName,
} from '../../core/block.ts'
import { canonicalJson } from '../../core/codec.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { createProcessBlock, parseProcessId, processId } from '../../core/process.ts'

const machine = provenance('machine', {})

test('canonical JSON ignores object insertion order and rejects mutable byte aliases', () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }))
  const bytes = Uint8Array.from([1, 2, 3])
  const id = createBlobId(bytes)
  bytes[0] = 9
  assert.notEqual(createBlobId(bytes), id)
})

test('known payload references become ordered direct parents with exact deduplication', () => {
  const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
  const other = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'other' }] }, machine, root.id)
  const block = createMessageBlock({
    role: 'assistant',
    parts: [
      { kind: 'block', block: other.id },
      { kind: 'block', block: root.id },
      { kind: 'block', block: other.id },
    ],
  }, machine, root.id)

  assert.deepEqual(block.parents, [root.id, other.id])
})

test('blob metadata is a block while BlobId identifies bytes only', () => {
  const bytes = Uint8Array.from([4, 5, 6])
  const id = createBlobId(bytes)
  const png = createBlobBlock(id, 'image/png', bytes.byteLength, machine)
  const opaque = createBlobBlock(id, 'application/octet-stream', bytes.byteLength, machine)

  assert.equal(png.type, BLOB)
  assert.equal((png.payload as { blob: string }).blob, id)
  assert.notEqual(png.id, opaque.id)
})

test('ProcessId canonically binds launch Head and call and process blocks point to the call', () => {
  const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, machine)
  const call = createMessageBlock({
    role: 'tool_call',
    tool: toolName('sys_exec'),
    input: { at: { block: root.id } },
    targets: { at: root.id },
  }, machine, root.id)
  const id = processId(headName('root'), call.id)
  assert.deepEqual(parseProcessId(id), { head: headName('root'), call: call.id })

  const output = createProcessBlock({ process: id, event: 'stdout', part: { kind: 'text', text: 'ok' } }, machine)
  assert.equal(output.parents[0], call.id)
})

test('failed admission is distinct from a target-free admitted call', () => {
  const failed = decodeMessage({
    role: 'tool_call', tool: 'sys_ref', input: {}, targets: null,
    fault: { code: 'invalid_ref_input', detail: { path: '$.name' } },
  })
  const admitted = decodeMessage({ role: 'tool_call', tool: 'sys_ref', input: { name: 'x', at: null }, targets: {} })
  assert.equal(failed.role, 'tool_call')
  assert.equal(admitted.role, 'tool_call')
  if (failed.role === 'tool_call' && admitted.role === 'tool_call') {
    assert.equal(failed.targets, null)
    if (failed.targets === null) assert.deepEqual(failed.fault, { code: 'invalid_ref_input', detail: { path: '$.name' } })
    assert.deepEqual(admitted.targets, {})
  }
})
