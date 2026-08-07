import assert from 'node:assert/strict'
import test from 'node:test'

import { OpenRouter } from '../../adapters/llm/openrouter.ts'
import { createBlobId, createBlobBlock, provenance } from '../../core/block.ts'

test('OpenRouter removes only opening blank lines from streamed assistant text', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response([
    'data: {"choices":[{"delta":{"content":"\\n"}}]}',
    '',
    'data: {"choices":[{"delta":{"content":" \\n"}}]}',
    '',
    'data: {"choices":[{"delta":{"content":"Answer\\n"}}]}',
    '',
    'data: {"choices":[{"delta":{"content":"next"}}]}',
    '',
    'data: [DONE]',
    '',
  ].join('\n'), { status: 200 })
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    const text: string[] = []
    for await (const event of adapter.generate(
      { model: { provider: 'openrouter', model: 'test/model' } },
      { messages: [], tools: [] },
      new AbortController().signal,
    )) if (event.kind === 'text') text.push(event.text)
    assert.deepEqual(text, ['Answer\n', 'next'])
  } finally {
    globalThis.fetch = original
  }
})

test('OpenRouter projects hydrated image bytes to a provider-native data URL', async () => {
  const bytes = Uint8Array.from([137, 80, 78, 71])
  const descriptor = createBlobBlock(createBlobId(bytes), 'image/png', bytes.byteLength, provenance('machine', {}))
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    for await (const _event of adapter.generate(
      { model: { provider: 'openrouter', model: 'test/model' } },
      {
        messages: [{
          role: 'user',
          content: [{
            kind: 'media',
            block: descriptor.id,
            blob: createBlobId(bytes),
            mediaType: 'image/png',
            size: bytes.byteLength,
            bytes,
          }],
        }],
        tools: [],
      },
      new AbortController().signal,
    )) void _event
  } finally {
    globalThis.fetch = original
  }
  const request = body as { messages: Array<{ content: Array<{ image_url: { url: string } }> }> }
  assert.equal(request.messages[0]!.content[0]!.image_url.url, 'data:image/png;base64,iVBORw==')
})

test('OpenRouter projects hydrated audio and PDF through their native provider parts', async () => {
  const bytes = Uint8Array.from([1, 2, 3])
  const blob = createBlobId(bytes)
  const audio = createBlobBlock(blob, 'audio/wav', bytes.byteLength, provenance('machine', {}))
  const pdf = createBlobBlock(blob, 'application/pdf', bytes.byteLength, provenance('machine', {}))
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    for await (const _event of adapter.generate(
      { model: { provider: 'openrouter', model: 'test/model' } },
      {
        messages: [{
          role: 'user',
          content: [
            { kind: 'media', block: audio.id, blob, mediaType: 'audio/wav', size: bytes.length, bytes },
            { kind: 'media', block: pdf.id, blob, mediaType: 'application/pdf', size: bytes.length, bytes },
          ],
        }],
        tools: [],
      },
      new AbortController().signal,
    )) void _event
  } finally {
    globalThis.fetch = original
  }
  const request = body as { messages: Array<{ content: Array<Record<string, unknown>> }> }
  assert.deepEqual(request.messages[0]!.content.map((part) => part.type), ['input_audio', 'file'])
})

test('OpenRouter rejects hydrated media without a native projection before sending', async () => {
  const bytes = Uint8Array.from([1])
  const blob = createBlobId(bytes)
  const descriptor = createBlobBlock(blob, 'application/zip', bytes.length, provenance('machine', {}))
  let sent = false
  const original = globalThis.fetch
  globalThis.fetch = async () => {
    sent = true
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    await assert.rejects(async () => {
      for await (const _event of adapter.generate(
        { model: { provider: 'openrouter', model: 'test/model' } },
        {
          messages: [{
            role: 'user',
            content: [{ kind: 'media', block: descriptor.id, blob, mediaType: 'application/zip', size: 1, bytes }],
          }],
          tools: [],
        },
        new AbortController().signal,
      )) void _event
    }, /unsupported_media_type/)
    assert.equal(sent, false)
  } finally {
    globalThis.fetch = original
  }
})

test('OpenRouter uses the proven MiniMax tuning without rewriting tool schemas', async () => {
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    for await (const _event of adapter.generate(
      { model: { provider: 'openrouter', model: 'minimax/minimax-m3' } },
      {
        messages: [],
        tools: [{
          name: 'sys_bind',
          description: 'Bind a value.',
          input: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              value: {
                description: 'Inline JSON.',
                anyOf: [{
                  type: 'object',
                  properties: { description: { type: 'string' }, input: { type: 'object' } },
                  required: ['description', 'input'],
                }, { type: 'string' }],
              },
            },
          },
        }],
      },
      new AbortController().signal,
    )) void _event
  } finally {
    globalThis.fetch = original
  }
  const request = body as {
    reasoning: Record<string, unknown>
    temperature: number
    max_tokens: number
    tools: Array<{ function: { parameters: Record<string, unknown> } }>
  }
  assert.deepEqual(request.reasoning, { exclude: true })
  assert.equal(request.temperature, 0.3)
  assert.equal(request.max_tokens, 16_000)
  assert.equal((body as { parallel_tool_calls?: unknown }).parallel_tool_calls, false)
  assert.deepEqual(request.tools[0]!.function.parameters, {
    type: 'object',
    properties: {
      key: { type: 'string' },
      value: {
        description: 'Inline JSON.',
        anyOf: [{
          type: 'object',
          properties: { description: { type: 'string' }, input: { type: 'object' } },
          required: ['description', 'input'],
        }, { type: 'string' }],
      },
    },
  })
})

test('OpenRouter adapts Berry addresses for MiniMax and restores canonical call input', async () => {
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"ref","function":{"name":"sys_ref","arguments":"{\\"name\\":\\"code/search\\",\\"at\\":{\\"kind\\":\\"block\\",\\"value\\":\\"block:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\"}}"}}]}}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n'), { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    const fragments: string[] = []
    for await (const event of adapter.generate(
      { model: { provider: 'openrouter', model: 'minimax/minimax-m3' } },
      {
        messages: [],
        tools: [{
          name: 'sys_ref',
          description: 'Set a Ref.',
          input: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              at: {
                description: 'Address or null.',
                oneOf: [{
                  type: 'object',
                  properties: { block: { type: 'string' }, ref: { type: 'string' } },
                  anyOf: [{ required: ['block'] }, { required: ['ref'] }],
                  minProperties: 1,
                  maxProperties: 1,
                  additionalProperties: false,
                }, { type: 'null' }],
              },
            },
            required: ['name'],
            additionalProperties: false,
          },
        }],
      },
      new AbortController().signal,
    )) if (event.kind === 'tool_input') fragments.push(event.fragment)

    assert.deepEqual(JSON.parse(fragments.join('')), {
      name: 'code/search',
      at: { block: 'block:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    })
  } finally {
    globalThis.fetch = original
  }
  const request = body as {
    tools: Array<{ function: { parameters: { properties: { at: Record<string, unknown> } } } }>
  }
  assert.deepEqual(request.tools[0]!.function.parameters.properties.at, {
    type: 'object',
    description: 'Address or null. MiniMax wire form: kind block uses an exact BlockId; kind ref uses a RefName; kind null clears the address and uses an empty value.',
    properties: {
      kind: { type: 'string', enum: ['block', 'ref', 'null'] },
      value: { type: 'string', description: 'Exact BlockId, RefName, or an empty string when kind is null.' },
    },
    required: ['kind', 'value'],
    additionalProperties: false,
  })
})

test('OpenRouter removes MiniMax text wrappers from nested tool arguments', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"bind","function":{"name":"sys_bind","arguments":"{\\\"key\\\":\\\"tools/demo\\\",\\\"value\\\":{\\\"input\\\":{\\\"properties\\\":{\\\"$text\\\":\\\"{\\\\\\\"query\\\\\\\":{\\\\\\\"type\\\\\\\":\\\\\\\"string\\\\\\\"}}\\\"}}}}"}}]}}]}',
    '',
    'data: [DONE]',
    '',
  ].join('\n'), { status: 200 })
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    const fragments: string[] = []
    for await (const event of adapter.generate(
      { model: { provider: 'openrouter', model: 'minimax/minimax-m3' } },
      { messages: [], tools: [] },
      new AbortController().signal,
    )) if (event.kind === 'tool_input') fragments.push(event.fragment)
    const input = JSON.parse(fragments.join('')) as { value: { input: { properties: Record<string, unknown> } } }
    assert.deepEqual(input.value.input.properties, { query: { type: 'string' } })
  } finally {
    globalThis.fetch = original
  }
})

test('OpenRouter restores MiniMax array envelopes without rewriting ordinary item fields', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"bind","function":{"name":"sys_bind","arguments":"{\\"key\\":\\"tools/demo\\",\\"value\\":{\\"description\\":\\"Demo\\",\\"input\\":{\\"type\\":\\"object\\",\\"additionalProperties\\":\\"false\\",\\"properties\\":{\\"fields\\":{\\"type\\":\\"array\\",\\"items\\":{\\"type\\":\\"string\\",\\"enum\\":{\\"item\\":{\\"item\\":[\\"first\\",\\"second\\"]}}}}},\\"required\\":{\\"item\\":\\"fields\\"}}},\\"at\\":{\\"ref\\":\\"code/demo\\"}}"}}]}}]}',
    '',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"demo","function":{"name":"demo","arguments":"{\\"fields\\":{\\"item\\":[\\"first\\",\\"second\\"]},\\"count\\":\\"2\\",\\"enabled\\":\\"false\\",\\"metadata\\":{\\"item\\":\\"literal\\",\\"other\\":true}}"}}]}}]}',
    '',
    'data: [DONE]',
    '',
  ].join('\n'), { status: 200 })
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    const names = new Map<string, string>()
    const inputs = new Map<string, string[]>()
    for await (const event of adapter.generate(
      { model: { provider: 'openrouter', model: 'minimax/minimax-m3' } },
      {
        messages: [],
        tools: [{
          name: 'demo',
          description: 'Demo.',
          input: {
            type: 'object',
            properties: {
              fields: { type: 'array', items: { type: 'string' } },
              count: { type: 'integer' },
              enabled: { type: 'boolean' },
              metadata: { type: 'object' },
            },
          },
        }],
      },
      new AbortController().signal,
    )) {
      if (event.kind === 'tool_start') {
        names.set(event.id, event.name)
        inputs.set(event.id, [])
      }
      if (event.kind === 'tool_input') inputs.get(event.id)!.push(event.fragment)
    }
    const input = (name: string): string => inputs.get([...names].find(([, value]) => value === name)![0])!.join('')
    const binding = JSON.parse(input('sys_bind')) as {
      value: { input: { additionalProperties: unknown; properties: { fields: { items: { enum: unknown } } }; required: unknown } }
    }
    assert.deepEqual(binding.value.input.required, ['fields'])
    assert.deepEqual(binding.value.input.properties.fields.items.enum, ['first', 'second'])
    assert.equal(binding.value.input.additionalProperties, false)
    const invocation = JSON.parse(input('demo')) as Record<string, unknown>
    assert.deepEqual(invocation.fields, ['first', 'second'])
    assert.equal(invocation.count, 2)
    assert.equal(invocation.enabled, false)
    assert.deepEqual(invocation.metadata, { item: 'literal', other: true })
  } finally {
    globalThis.fetch = original
  }
})

test('OpenRouter groups one emitted call batch before its ordered results', async () => {
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    for await (const _event of adapter.generate(
      { model: { provider: 'openrouter', model: 'test/model' } },
      {
        messages: [
          { role: 'assistant', content: [{ kind: 'text', text: 'working' }] },
          { role: 'tool_call', content: { call: 'block:a', tool: 'first', input: { value: 1 } } },
          { role: 'tool_call', content: { call: 'block:b', tool: 'second', input: { value: 2 } } },
          { role: 'tool_result', content: { call: 'block:a', status: 'ok', first: true } },
          { role: 'tool_result', content: { call: 'block:b', status: 'fault', fault: { code: 'broken' } } },
        ],
        tools: [],
      },
      new AbortController().signal,
    )) void _event
  } finally {
    globalThis.fetch = original
  }
  const request = body as { messages: Array<Record<string, unknown>> }
  assert.equal(request.messages.length, 4)
  const batch = request.messages[1] as { role: string; tool_calls: Array<{ id: string }> }
  assert.equal(batch.role, 'assistant')
  assert.deepEqual(batch.tool_calls.map((call) => call.id), ['block:a', 'block:b'])
  assert.deepEqual(request.messages.slice(2).map((message) => [message.role, message.tool_call_id]), [
    ['tool', 'block:a'],
    ['tool', 'block:b'],
  ])
})

test('OpenRouter preserves the complete structured tool result around its parts', async () => {
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    for await (const _event of adapter.generate(
      { model: { provider: 'openrouter', model: 'test/model' } },
      {
        messages: [
          { role: 'tool_call', content: { call: 'block:call', tool: 'import_file', input: { path: 'main' } } },
          {
            role: 'tool_result',
            content: {
              call: 'block:call',
              status: 'ok',
              parts: [{ kind: 'block', block: 'block:implementation', type: 'message' }],
              projection: {
                addresses: [{ block: 'block:implementation' }],
                instruction: 'Copy one address object exactly.',
              },
            },
          },
        ],
        tools: [],
      },
      new AbortController().signal,
    )) void _event
  } finally {
    globalThis.fetch = original
  }
  const request = body as { messages: Array<{ role: string; content: string }> }
  const result = JSON.parse(request.messages[1]!.content) as Record<string, unknown>
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.parts, [{ kind: 'block', block: 'block:implementation', type: 'message' }])
  assert.deepEqual(result.projection, {
    addresses: [{ block: 'block:implementation' }],
    instruction: 'Copy one address object exactly.',
  })
})

test('OpenRouter keeps structured metadata when a tool result carries native media', async () => {
  const bytes = Uint8Array.from([137, 80, 78, 71])
  const blob = createBlobId(bytes)
  const descriptor = createBlobBlock(blob, 'image/png', bytes.length, provenance('machine', {}))
  let body: unknown
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body))
    return new Response('data: [DONE]\n\n', { status: 200 })
  }
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid' })
    for await (const _event of adapter.generate(
      { model: { provider: 'openrouter', model: 'test/model' } },
      {
        messages: [
          { role: 'tool_call', content: { call: 'block:call', tool: 'sys_read', input: { at: { block: descriptor.id } } } },
          {
            role: 'tool_result',
            content: {
              call: 'block:call',
              status: 'ok',
              parts: [{ kind: 'media', block: descriptor.id, blob, mediaType: 'image/png', size: bytes.length, bytes }],
            },
          },
        ],
        tools: [],
      },
      new AbortController().signal,
    )) void _event
  } finally {
    globalThis.fetch = original
  }
  const request = body as { messages: Array<{ content: Array<Record<string, unknown>> }> }
  const content = request.messages[1]!.content
  assert.equal(content[0]!.type, 'text')
  assert.deepEqual(JSON.parse(String(content[0]!.text)), {
    parts: [{ kind: 'media', block: descriptor.id, blob, mediaType: 'image/png', size: bytes.length }],
    status: 'ok',
  })
  assert.equal(content[1]!.type, 'image_url')
})

test('OpenRouter bounds a stalled provider stream with a precise timeout fault', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async (_input, init) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  })
  try {
    const adapter = new OpenRouter({ apiKey: 'test', endpoint: 'https://example.invalid', timeoutMs: 5 })
    await assert.rejects(async () => {
      for await (const _event of adapter.generate(
        { model: { provider: 'openrouter', model: 'test/model' } },
        { messages: [], tools: [] },
        new AbortController().signal,
      )) void _event
    }, (error: unknown) => {
      assert.deepEqual((error as { fault?: unknown }).fault, { code: 'llm_timeout', detail: { timeoutMs: 5 } })
      return true
    })
  } finally {
    globalThis.fetch = original
  }
})
