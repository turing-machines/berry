import {OpenRouterComponent} from '../openrouter/component.ts'
import {AnthropicComponent} from './component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../../composition/models.ts'
import type { GenerationInput } from '../../machine/models/generation.ts'
import { readGeneration } from '../../machine/models/generation.ts'
import type { Json } from '../../machine/memory/value.ts'

const declaration = [new OpenRouterComponent(), new AnthropicComponent()]
const input: GenerationInput = { instructions: 'Count words.', input: 'one two',
  tools: [{ name: 'count', description: 'Count words' }], turns: [] }
const call = { id: 'machine-call', signal: new AbortController().signal }

test('Anthropic adapter records credential-free requests and preserves opaque content and tool identities', async () => {
  let sent: Record<string, Json> | undefined
  const native = [{ type: 'thinking', thinking: 'provider content', signature: 'opaque-signature' },
    { type: 'tool_use', id: 'native-id', name: 'count', input: { input: JSON.stringify('one two') } }]
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    assert.equal(init?.signal?.aborted, false)
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'fixture-key')
    assert.equal(init?.redirect, 'error')
    sent = JSON.parse(String(init?.body)) as Record<string, Json>
    return Response.json({ content: native, stop_reason: 'tool_use', usage: { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 20 } })
  }
  const connection = models(declaration, { anthropic: 'fixture-key' }, send).resolve({ provider: 'anthropic', id: 'claude-haiku-4-5-20251001' }, { operation: 'generation' as const, tools: true, structured_output: false })
  const prepared = connection.generation.prepare(input, connection.settings)
  assert.equal(JSON.stringify(prepared).includes('fixture-key'), false)
  const result = readGeneration((await connection.generation.execute(prepared, call)).content)
  assert.deepEqual(result.calls, [{ id: 'native-id', name: 'count', args: 'one two' }])
  assert.deepEqual(result.continuation, native)
  assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 20, total_tokens: 35 })
  assert.deepEqual(sent?.messages, [{ role: 'user', content: 'one two' }])
  const next = connection.generation.prepare({ ...input, turns: [{ response: result, results: [{ id: 'native-id', outcome: { status: 'completed', content: '2' } }] }] }, connection.settings)
  const messages = (next as { body: { messages: Json[] } }).body.messages
  assert.deepEqual(messages[1], { role: 'assistant', content: native })
  assert.deepEqual(messages[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'native-id', is_error: false, content: '2' }] })
})

test('Anthropic adapter separates successful output, refusal, truncation, HTTP errors and transport uncertainty', async () => {
  const bodies = [
    { content: [{ type: 'text', text: 'finished' }], stop_reason: 'end_turn' },
    { content: [{ type: 'text', text: 'partial' }], stop_reason: 'max_tokens' },
    { content: [{ type: 'text', text: 'declined' }], stop_reason: 'refusal' },
  ]
  for (const [index, body] of bodies.entries()) {
    const selected = models(declaration, { anthropic: 'fixture-key' }, async () => Response.json(body)).resolve({ provider: 'anthropic', id: 'claude-haiku-4-5-20251001' }, { operation: 'generation' as const, tools: false, structured_output: false })
    const result = readGeneration((await selected.generation.execute(selected.generation.prepare(input, selected.settings), call)).content)
    assert.equal(result.status, ['completed', 'incomplete', 'refused'][index])
    assert.deepEqual(result.incomplete_details, body.stop_reason === 'max_tokens' ? { reason: 'max_output_tokens' } : undefined)
    assert.equal((result.metadata as { stop_reason: string }).stop_reason, body.stop_reason)
  }
  const errors = models(declaration, { anthropic: 'fixture-key' }, async () => new Response('fixture-key must not enter history', { status: 429 }))
    .resolve({ provider: 'anthropic', id: 'claude-haiku-4-5-20251001' }, { operation: 'generation' as const, tools: false, structured_output: false })
  assert.deepEqual(await errors.generation.execute(errors.generation.prepare(input, errors.settings), call),
    { isError: true, content: { error: { type: 'api_error', message: 'Anthropic request failed with HTTP 429', status: 429, retryable: true, retry_after_ms: null } }, retry: {kind: 'rate_limit'} })
  const uncertain = models(declaration, { anthropic: 'fixture-key' }, async () => { throw new Error('network failure') })
    .resolve({ provider: 'anthropic', id: 'claude-haiku-4-5-20251001' }, { operation: 'generation' as const, tools: false, structured_output: false })
  assert.deepEqual(await uncertain.generation.execute(uncertain.generation.prepare(input, uncertain.settings), call),
    { isError: true, content: { error: { type: 'api_error', message: 'Anthropic connection failed', status: null, retryable: true, retry_after_ms: null } }, retry: {kind: 'connection'} })
})

test('explicit output has reversible JSON wrapping, while absent and empty input remain distinct', async () => {
  const selected = models(declaration, { anthropic: 'fixture-key' }, async () => Response.json({ content: [{ type: 'text', text: '{"result":4}' }], stop_reason: 'end_turn' }))
    .resolve({ provider: 'anthropic', id: 'claude-haiku-4-5-20251001' }, { operation: 'generation' as const, tools: false, structured_output: true })
  const prepared = selected.generation.prepare({ instructions: 'Return four.', output: { type: 'integer' }, tools: [], turns: [] }, selected.settings)
  assert.equal(readGeneration((await selected.generation.execute(prepared, call)).content).text, '4')
  const empty = selected.generation.prepare({ instructions: 'Return four.', input: '', tools: [], turns: [] }, selected.settings)
  assert.notDeepEqual((prepared as { body: Json }).body, (empty as { body: Json }).body)
  assert.throws(() => selected.generation.prepare(input, { max_output_tokens: 32, effort: 'high' }))
  assert.throws(() => selected.generation.prepare(input, { max_output_tokens: 32, temperature: 2 }))
})
