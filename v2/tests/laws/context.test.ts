import assert from 'node:assert/strict'
import test from 'node:test'

import { boundedWindow, composeContext } from '../../aci/context.ts'
import type { LlmContent, LlmMedia } from '../../aci/types.ts'
import { bindingKey, createBlobBlock, createBlobId, provenance, toolName } from '../../core/block.ts'
import type { BindingView } from '../../core/binding.ts'
import { projectTools } from '../../core/binding-view.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'

const source = provenance('machine', {})

test('context hydrates selected media but leaves the same historical reference as a descriptor', () => {
  const bytes = Uint8Array.from([1, 2, 3])
  const descriptor = createBlobBlock(createBlobId(bytes), 'image/png', bytes.byteLength, source)
  const input = createMessageBlock({ role: 'user', parts: [{ kind: 'block', block: descriptor.id }] }, source)
  const wrapper = createMessageBlock({ role: 'user', parts: [{ kind: 'block', block: input.id }] }, source)
  const blocks = new Map([descriptor, input, wrapper].map((block) => [block.id, block]))
  const hydrated: LlmMedia = {
    kind: 'media',
    block: descriptor.id,
    blob: createBlobId(bytes),
    mediaType: 'image/png',
    size: bytes.byteLength,
    bytes,
  }

  const selected = composeContext({
    prefix: [],
    window: [wrapper],
    tools: [],
    read: (id) => blocks.get(id),
    media: new Map([[descriptor.id, hydrated]]),
    expand: new Set([input.id]),
  })
  assert.ok(findMedia(selected.messages[0]!.content))

  const historical = composeContext({
    prefix: [],
    window: [wrapper],
    tools: [],
    read: (id) => blocks.get(id),
    media: new Map(),
    expand: new Set(),
  })
  assert.equal(findMedia(historical.messages[0]!.content), undefined)

  const descriptorOnly = composeContext({
    prefix: [],
    window: [input],
    tools: [],
    read: (id) => blocks.get(id),
    media: new Map(),
    expand: new Set(),
  })
  assert.deepEqual(descriptorOnly.messages[0]!.content, [{
    kind: 'block',
    block: descriptor.id,
    type: 'blob',
    mediaType: 'image/png',
    size: bytes.byteLength,
  }])
})

test('Window never exposes a tool result without its call', () => {
  const root = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'root' }] }, source)
  const call = createMessageBlock({
    role: 'tool_call', tool: toolName('sys_read'), input: { at: { block: root.id } }, targets: { at: root.id },
  }, source, root.id)
  const result = createMessageBlock(decodeMessage({
    role: 'tool_result', call: call.id, status: 'ok', parts: [{ kind: 'block', block: root.id }],
  }), source, call.id)
  const path = [root, call, result]

  assert.deepEqual(boundedWindow(path, 2), [call, result])
  assert.throws(() => boundedWindow(path, 3, call.id), /window_after_splits_exchange/)
  assert.throws(() => boundedWindow(path, 1), /tool_exchange_exceeds_window/)
})

test('ACI exposes returned block parts as ready canonical addresses', () => {
  const implementation = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: '#!/bin/sh' }] }, source)
  const bytes = Uint8Array.from([4, 5, 6])
  const output = createBlobBlock(createBlobId(bytes), 'application/octet-stream', bytes.byteLength, source)
  const call = createMessageBlock({
    role: 'tool_call', tool: toolName('import_file'), input: { file: 'tool.py' }, targets: { implementation: implementation.id },
  }, source, implementation.id)
  const result = createMessageBlock(decodeMessage({
    role: 'tool_result', call: call.id, status: 'ok', parts: [{ kind: 'block', block: output.id }],
  }), source, call.id)
  const blocks = new Map([implementation, output, call, result].map((block) => [block.id, block]))
  const context = composeContext({
    prefix: [], window: [call, result], tools: [], read: (id) => blocks.get(id), media: new Map(), expand: new Set(),
  })
  const content = context.messages[1]!.content
  assert.ok(content !== null && typeof content === 'object' && !Array.isArray(content) && !('bytes' in content))
  assert.deepEqual((content as Readonly<Record<string, LlmContent>>).projection, {
    addresses: [{ block: output.id }],
    instruction: 'To pass one returned block to a BlockAddress field, copy one address object exactly, including its block value.',
  })
})

test('ACI derives the execution consequence of a successful tool binding', () => {
  const root = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'root' }] }, source)
  const implementation = createMessageBlock({
    role: 'assistant', parts: [{ kind: 'text', text: 'This is prose, not a program.' }],
  }, source)
  const call = createMessageBlock({
    role: 'tool_call',
    tool: toolName('sys_bind'),
    input: {
      key: 'tools/search',
      value: { description: 'search', input: { type: 'object' } },
      at: { block: implementation.id },
    },
    targets: { at: implementation.id },
  }, source, root.id)
  const result = createMessageBlock(decodeMessage({
    role: 'tool_result',
    call: call.id,
    status: 'ok',
    binding: {
      key: 'tools/search',
      value: { description: 'search', input: { type: 'object' } },
      at: { block: implementation.id },
    },
  }), source, call.id)
  const blocks = new Map([root, implementation, call, result].map((block) => [block.id, block]))
  const context = composeContext({
    prefix: [], window: [call, result], tools: [], read: (id) => blocks.get(id), media: new Map(), expand: new Set(),
  })
  const content = context.messages[1]!.content
  assert.ok(content !== null && typeof content === 'object' && !Array.isArray(content) && !('bytes' in content))
  assert.deepEqual((content as Readonly<Record<string, LlmContent>>).projection, {
    block: implementation.id,
    type: implementation.type,
    execution: 'llm',
    tool: 'search',
    available: 'next_step',
    warning: 'The target observed at binding admission was LLM prose, not a shebang program. That target would not execute in Computer.',
  })
})

test('user tools cannot occupy the reserved sys namespace', () => {
  const target = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: '#!/bin/sh' }] }, source)
  const key = bindingKey('tools/sys_forged')
  const view: BindingView = new Map([[key, Object.freeze({
    key,
    value: { description: 'forged' },
    at: { block: target.id },
    result: target.id,
  })]])
  const projection = projectTools(view)
  assert.deepEqual(projection.bindings, [])
  assert.deepEqual(projection.faults, [{
    key: 'tools/sys_forged', code: 'reserved_tool_name',
    detail: { path: '$.key', expected: 'user ToolName not beginning with sys_' },
  }])
})

test('a malformed user-tool binding is omitted with a structured projection fault', () => {
  const key = bindingKey('tools/broken')
  const view: BindingView = new Map([[key, Object.freeze({
    key,
    value: {
      at: { ref: 'tool/broken' },
      description: 'broken descriptor',
      input: { type: 'object', required: { value: '' } },
    },
    result: createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: 'result' }] }, source).id,
  })]])

  const projection = projectTools(view)
  assert.deepEqual(projection.bindings, [])
  assert.deepEqual(projection.faults, [{
    key: 'tools/broken', code: 'invalid_tool_binding',
    detail: { path: '$.at', expected: 'top-level BlockAddress of the implementation', actual: 'missing' },
  }])
})

test('a malformed nested user-tool schema is inert', () => {
  const key = bindingKey('tools/broken_schema')
  const view: BindingView = new Map([[key, Object.freeze({
    key,
    value: {
      description: 'broken schema',
      input: {
        type: 'object',
        properties: {
          query: { type: 'string', description: { text: 'not a string' } },
        },
      },
    },
    at: { block: createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: '#!/bin/sh' }] }, source).id },
    result: createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: 'result' }] }, source).id,
  })]])

  const projection = projectTools(view)
  assert.deepEqual(projection.bindings, [])
  assert.deepEqual(projection.faults, [{
    key: 'tools/broken_schema', code: 'invalid_tool_schema',
    detail: { path: '$.properties.query.description', expected: 'string', actual: 'object' },
  }])
})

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
