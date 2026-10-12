import {OpenRouterComponent} from './component.ts'
import {AnthropicComponent} from '../anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../../composition/models.ts'
import { readGeneration, type GenerationInput } from '../../machine/models/generation.ts'
import type { Json } from '../../machine/memory/value.ts'

const selection = { provider: 'openrouter', id: 'anthropic/claude-sonnet-5', effort: 'low', max_output_tokens: 2048 }
const needs = { operation: 'generation' as const, tools: true, structured_output: false }
const call = { id: 'local-call', signal: new AbortController().signal }
const declaration = [new OpenRouterComponent(), new AnthropicComponent()]
const input: GenerationInput = { instructions: 'Use the tool.', input: 'some text', tools: [{ name: 'echo', description: 'Echo text' }], turns: [] }

test('OpenRouter preserves reasoning and tool-call IDs and enforces its declared routing and settings', async () => {
  const message = { role: 'assistant', content: null,
    reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque-data', id: 'reasoning-id', format: 'anthropic-claude-v1' }],
    tool_calls: [{ id: 'remote-call', type: 'function', function: { name: 'echo', arguments: JSON.stringify({input: JSON.stringify('some text')}) } }] }
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-key')
    assert.equal(init?.signal?.aborted, false)
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(body.provider, { require_parameters: true, allow_fallbacks: true, sort: 'latency', preferred_max_latency: {p90: 10} })
    assert.deepEqual(body.reasoning, { effort: 'low' })
    assert.equal(body.max_tokens, 2048)
    assert.equal(body.model, 'anthropic/claude-sonnet-5')
    assert.equal(body.stream, false)
    return Response.json({ id: 'response-id', model: 'served-model', provider: 'served-provider',
      choices: [{ finish_reason: 'tool_calls', message }], usage: { prompt_tokens: 10, completion_tokens: 3, cost: 0.00002 } })
  }
  const catalog = models(declaration, { openrouter: 'fixture-key' }, send)
  const selected = catalog.resolve(selection, needs)
  const prepared = selected.generation.prepare(input, selected.settings)
  assert.equal(JSON.stringify(prepared).includes('fixture-key'), false)
  const result = readGeneration((await selected.generation.execute(prepared, call)).content)
  assert.deepEqual(result.usage, { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, cost: 0.00002 })
  assert.deepEqual(result.calls, [{ id: 'remote-call', name: 'echo', args: 'some text' }])
  assert.deepEqual(result.metadata, { id: 'response-id', model: 'served-model', provider: 'served-provider', finish_reason: 'tool_calls' })
  assert.deepEqual(result.continuation, message)
  const next = selected.generation.prepare({ ...input, turns: [{ response: result, results: [{ id: 'remote-call', outcome: { status: 'completed', content: 'done' } }] }] }, selected.settings)
  const body = (next as { body: { messages: Json[] } }).body
  assert.deepEqual(body.messages[2], message)
  assert.deepEqual(body.messages[3], { role: 'tool', tool_call_id: 'remote-call', content: 'done' })
  assert.throws(() => catalog.resolve({ ...selection, effort: 'invented' }, needs))
  assert.throws(() => catalog.resolve({ ...selection, temperature: 0.2 }, needs))
})

test('OpenRouter handles structured completion, refusal, incomplete output and malformed arguments without dispatch', async () => {
  const cases = [
    { finish_reason: 'stop', message: { role: 'assistant', content: '{"result":7}' }, expected: 'completed' },
    { finish_reason: 'length', message: { role: 'assistant', content: '{"result":' }, expected: 'incomplete' },
    { finish_reason: 'insufficient_system_resource', message: { role: 'assistant', content: null }, expected: 'incomplete' },
    { finish_reason: 'content_filter', message: { role: 'assistant', content: null }, expected: 'refused' },
  ]
  for (const { expected, ...choice } of cases) {
    const selected = models(declaration, { openrouter: 'fixture-key' }, async () => Response.json({ choices: [choice] })).resolve(selection, needs)
    const request = selected.generation.prepare({ ...input, output: { type: 'integer' } }, selected.settings)
    const result = readGeneration((await selected.generation.execute(request, call)).content)
    assert.equal(result.status, expected)
    assert.deepEqual(result.incomplete_details, choice.finish_reason === 'length' ? { reason: 'max_output_tokens' } : undefined)
    assert.equal((result.metadata as { finish_reason: string }).finish_reason, choice.finish_reason)
    if (expected === 'completed') assert.equal(result.text, '7')
  }
  const selected = models(declaration, { openrouter: 'fixture-key' }, async () => Response.json({ choices: [{ finish_reason: 'tool_calls',
    message: { role: 'assistant', content: null, tool_calls: [{ type: 'function', id: 'broken', function: { name: 'echo', arguments: '{broken' } }] } }] }))
    .resolve(selection, needs)
  const malformed = await selected.generation.execute(selected.generation.prepare(input, selected.settings), call)
  assert.equal(malformed.isError, false)
  const proposal = readGeneration(malformed.content).calls[0]!
  assert.match(proposal.error!, /Expected valid JSON/)
  assert.equal(Object.hasOwn(proposal, 'args'), false)
  const errors = models(declaration, { openrouter: 'fixture-key' }, async () => Response.json({ error: { message: 'fixture-key' } })).resolve(selection, needs)
  assert.deepEqual(await errors.generation.execute(errors.generation.prepare(input, errors.settings), call),
    { isError: true, content: 'OpenRouter returned a generation error' })
})

test('a lost connection is a retryable API failure that keeps its sanitized transport cause', async () => {
  const send: typeof fetch = async () => {
    throw Object.assign(new TypeError('fetch failed: secret-host-detail'), {cause: Object.assign(new Error('read ECONNRESET secret'), {code: 'ECONNRESET'})})
  }
  const catalog = models(declaration, { openrouter: 'fixture-key' }, send)
  const selected = catalog.resolve(selection, needs)
  const result = await selected.generation.execute(selected.generation.prepare(input, selected.settings), call)
  assert.equal(result.isError, true)
  const content = result.content as {error: Json; diagnostic: Json}
  assert.deepEqual(content.error, {type: 'api_error', message: 'OpenRouter connection failed', status: null, retryable: true, retry_after_ms: null})
  const text = JSON.stringify(content.diagnostic)
  assert.match(text, /"code":"ECONNRESET"/, 'The recognized transport code distinguishes a reset from a timeout or a name failure')
  assert.match(text, /Connection reset/)
  assert.equal(text.includes('secret'), false, 'Raw SDK and socket messages never cross the boundary')
})

test('composition chooses only configured connections and preserves an explicit provider', () => {
  const send: typeof fetch = async () => { throw new Error('Selection must not perform IO') }
  const both = models(declaration, { anthropic: 'direct-key', openrouter: 'gateway-key' }, send)
  assert.equal(both.resolve({ select: { operation: 'generation', input_modalities: ['text'] } }, needs).descriptor.connection, 'openrouter-grok-4.7-stream')
  assert.equal(both.resolve({ provider: 'anthropic', id: 'claude-haiku-4-5-20251001' }, needs).descriptor.connection, 'anthropic-haiku')
  assert.throws(() => models(declaration, { anthropic: 'direct-key' }, send).resolve(selection, needs), /No configured model/)
})

test('a contradictory JSON completion/error envelope cannot authorize an automatic retry', async () => {
  const catalog = models(declaration, {openrouter: 'fixture-key'}, async () => Response.json({
    error: {code: 503}, choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Completed'}}],
  }))
  const selected = catalog.resolve(selection, needs)
  assert.deepEqual(await selected.generation.execute(selected.generation.prepare(input, selected.settings), call),
    {isError: true, content: 'OpenRouter returned a generation error'})
})

test('final schemas constrain only tool-free text requests; media and tool use retain local final validation', async () => {
  for (const connection of ['openrouter-minimax-m3', 'openrouter-minimax-m3-stream',
    'openrouter-deepseek-v4.1-flash', 'openrouter-deepseek-v4.1-flash-stream']) {
    for (const tools of [[], input.tools]) for (const media of [false, true]) {
      const streaming = connection.endsWith('-stream')
      const catalog = models(declaration, {openrouter: 'fixture-key'}, async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        assert.equal(!!body.response_format, tools.length === 0 && !media)
        assert.equal(!!body.plugins?.some((plugin: {id: string}) => plugin.id === 'response-healing'), tools.length === 0 && !media && !streaming)
        assert.match(body.messages[0].content, /Final response format/)
        if (streaming) return new Response('data: ' + JSON.stringify({id:'response', choices:[{index:0,finish_reason:'stop',delta:{role:'assistant',content:'not JSON'}}]}) + '\n\ndata: [DONE]\n\n', {headers:{'content-type':'text/event-stream'}})
        return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'not JSON'}}]})
      }, [connection])
      const selected = catalog.resolve({select: {operation: 'generation'}, max_output_tokens: 512},
        {operation: 'generation', tools: tools.length > 0, structured_output: true})
      const result = await selected.generation.execute(selected.generation.prepare({...input, input: media ? {parts:[{mediaType:'image/png',raw:'AQ=='}]} : input.input!, tools, output: {type: 'integer'}}, selected.settings), {...call,
        ...(streaming ? {port:{async emit(){return 1},async emitBatch(){return []},async receive(){throw Error('No input')}}} : {})})
      assert.match(readGeneration(result.content).error!, /schema/, 'Omitting wire constraints must retain the validation failure')
    }
  }
})

test('OpenRouter explicitly preserves optional arguments and replays earlier prepared requests unchanged', async () => {
  const sent: any[] = []
  const selected = models(declaration, {openrouter: 'fixture-key'}, async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: null,
      tool_calls: [{id: 'create', type: 'function', function: {name: "computer_write_text", arguments: '{"path":"note.txt","content":"hello"}'}}]}}]})
  }, ['openrouter-gpt-6-luna']).resolve({select: {operation: 'generation'}}, needs)
  const tool = {name: "computer_write_text", description: 'Omit version to create a new file.', input: {type: 'object' as const,
    properties: {path: {type: 'string' as const}, content: {type: 'string' as const}, version: {type: 'string' as const}},
    required: ['path', 'content'], additionalProperties: false}}
  const prepared = selected.generation.prepare({...input, tools: [tool]}, selected.settings) as any
  assert.equal(prepared.body.tools[0].function.strict, false)
  assert.deepEqual(prepared.body.tools[0].function.parameters, tool.input)
  const result = readGeneration((await selected.generation.execute(prepared, call)).content)
  assert.deepEqual(result.calls[0]!.args, {path: 'note.txt', content: 'hello'})
  const retained = structuredClone(prepared)
  delete retained.body.tools[0].function.strict
  assert.equal((await selected.generation.execute(retained, call)).isError, false)
  assert.deepEqual(sent, [prepared.body, retained.body])
  const changed = structuredClone(prepared)
  changed.body.tools[0].function.parameters.required.push('version')
  assert.equal((await selected.generation.execute(changed, call)).isError, true)
  assert.equal(sent.length, 2, 'Changed tool semantics are refused before IO')
})
