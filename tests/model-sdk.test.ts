import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models } from '../composition/models.ts'
import type { GenerationInput, GenerationTurn } from '../machine/models/generation.ts'
import { Context } from '../machine/context/context.ts'
import type { Json } from '../machine/memory/value.ts'

const source = readFileSync(new URL('../assemblies/models.yaml', import.meta.url), 'utf8')
const input: GenerationInput = { instructions: 'Answer.', input: 'hello', tools: [], turns: [] }
const connections = [
  { provider: 'anthropic', id: 'claude-haiku-4-5-20251001' },
  { provider: 'openrouter', id: 'anthropic/claude-haiku-4.5' },
] as const

for (const selection of connections) {
  test(`${selection.provider} compiles selected context, preserves tool pairs, and checks changed-prefix reasoning`, async () => {
    const anthropic = selection.provider === 'anthropic'
    const continuation: Json = anthropic
      ? [{ type: 'tool_use', id: 'kept', name: 'lookup', input: {} }]
      : { role: 'assistant', content: null, tool_calls: [{ id: 'kept', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }
    const turn: GenerationTurn = { response: { status: 'tool_calls', text: '', calls: [{ id: 'kept', name: 'lookup' }],
      continuation, usage: null, metadata: null }, results: [{ id: 'kept', outcome: { status: 'completed', content: 'retained evidence' } }] }
    const context = (await (await new Context().append({ id: 'old', ...turn })).append({ id: 'recent', ...turn }))
      .select({ start: 1, summary: 'Earlier evidence was checked.' })
    let requests = 0
    const selected = models(source, { [selection.provider]: 'fixture-key' }, async (url, init) => {
      requests++
      const body = await new Request(url, init).json()
      const summaryIndex = anthropic ? 1 : 2
      assert.deepEqual(body.messages[summaryIndex], { role: 'user',
        content: 'Context summary (derived from earlier completed exchanges):\nEarlier evidence was checked.' })
      assert.equal(body.messages.length, summaryIndex + 3)
      assert.deepEqual(anthropic ? body.messages.at(-2).content : body.messages.at(-2), continuation)
      assert.deepEqual(body.messages.at(-1), anthropic
        ? { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'kept', is_error: false, content: 'retained evidence' }] }
        : { role: 'tool', tool_call_id: 'kept', content: 'retained evidence' })
      return Response.json(anthropic ? { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' }
        : { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] })
    }).resolve(selection, { operation: 'generation', tools: false, structured_output: false })
    const compiled = context.compile({ instructions: input.instructions, input: input.input!, tools: [] })
    const prepared = selected.generation.prepare(compiled, selected.settings, true)
    assert.equal((await selected.generation.execute(prepared, { id: 'context', signal: new AbortController().signal })).isError, false)
    assert.equal(requests, 1)
    const opaque: Json = anthropic
      ? [{ type: 'thinking', thinking: 'reasoning', signature: 'signed' }, ...continuation as readonly Json[]]
      : { ...continuation as Record<string, Json>, reasoning_details: [{ type: 'reasoning.encrypted', data: 'signed' }] }
    const withThinking: GenerationInput = { ...compiled, turns: [{ ...turn, response: { ...turn.response, continuation: opaque } }] }
    assert.throws(() => selected.generation.prepare(withThinking, selected.settings, true), /changed prefix/)
    // A later response generated under the already-selected prefix is valid.
    assert.doesNotThrow(() => selected.generation.prepare(withThinking, selected.settings, false))
  })

  test(`${selection.provider} SDK makes one attempt on HTTP failure and propagates cancellation`, { timeout: 5000 }, async () => {
    let attempts = 0
    const keys = { [selection.provider]: 'fixture-key' }
    const needs = { operation: 'generation' as const, tools: false, structured_output: false }
    for (const status of [429, 500]) {
      const selected = models(source, keys, async () => {
        attempts++
        return Response.json({ error: { message: 'fixture-key' } }, { status })
      }).resolve(selection, needs)
      const response = await selected.generation.execute(selected.generation.prepare(input, selected.settings),
        { id: 'http-failure', signal: new AbortController().signal })
      assert.deepEqual(response, { isError: true, content: `${selection.provider === 'anthropic' ? 'Anthropic' : 'OpenRouter'} request failed with HTTP ${status}` })
    }
    assert.equal(attempts, 2)

    const started = Promise.withResolvers<void>()
    const abort = new AbortController()
    let cancelled = false
    const selected = models(source, keys, async (url, init) => {
      attempts++
      const request = new Request(url, init)
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => { cancelled = true; reject(new Error('cancelled')) }, { once: true })
        started.resolve()
      })
    }).resolve(selection, needs)
    const rejected = assert.rejects(selected.generation.execute(selected.generation.prepare(input, selected.settings),
      { id: 'cancelled', signal: abort.signal }))
    await started.promise
    abort.abort()
    await rejected
    assert.equal(cancelled, true)
    assert.equal(attempts, 3)
  })
}

test('OpenAI SDK transport retains OpenRouter image parts and provider extensions', async () => {
  const content = [{ type: 'text', text: 'Describe this.' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture', detail: 'high' } }]
  const selected = models(source, { openrouter: 'fixture-key' }, async (url, init) => {
    const body = await new Request(url, init).json()
    assert.deepEqual(body.messages[1].content, content)
    assert.deepEqual(body.provider, { require_parameters: true, allow_fallbacks: false })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'received' } }] })
  }).resolve(connections[1]!, { operation: 'generation' as const, tools: false, structured_output: false })
  // This isolates wire transport; native media input construction remains a later slice.
  const prepared = selected.generation.prepare(input, selected.settings) as { body: { messages: unknown[] } }
  const request = { ...prepared, body: { ...prepared.body, messages: [
    { role: 'system', content: 'Answer.' }, { role: 'user', content },
  ] } }
  assert.equal((await selected.generation.execute(request, { id: 'image-wire', signal: new AbortController().signal })).isError, false)
})
