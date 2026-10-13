import {offeredTools} from './fixtures/model-calls.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models as configuredModels } from '../composition/models.ts'
import { OpenRouterGeneration } from '../components/openrouter/generation.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { readGeneration, type GenerationInput } from '../machine/models/generation.ts'
import type { ToolDefinition } from '../machine/control/tool-definition.ts'
import type { Port } from '../machine/ports/port.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { setup, limits } from './helpers.ts'

const models: typeof configuredModels = (source, keys, send) => configuredModels(source, keys, send, ['openrouter-minimax-m3', 'openrouter-minimax-m3-stream'])

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const failed = JSON.parse(readFileSync(new URL('./fixtures/minimax-tool-text.json', import.meta.url), 'utf8'))
const selection = (stream: boolean) => ({ select: { operation: 'generation' as const, interaction: stream ? 'stream' as const : 'request' as const } })
const needs = { operation: 'generation' as const, tools: true, structured_output: false }
const empty: GenerationInput = { instructions: 'Use offered tools.', input: 'Check', tools: [], turns: [] }

function reply(content: string | null, calls?: Json[]) {
  return { id: 'response', provider: 'Together', model: 'minimax/minimax-m3', choices: [{ finish_reason: calls ? 'tool_calls' : 'stop',
    message: { role: 'assistant', content, reasoning_details: [{ type: 'reasoning.text', text: 'retained', format: 'unknown', index: 0 }],
      ...(calls ? { tool_calls: calls } : {}) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }
}

function response(body: ReturnType<typeof reply>, stream: boolean): Response {
  if (!stream) return Response.json(body)
  const { message, finish_reason } = body.choices[0]!
  const delta = (value: Json, finish: string | null = null) => `data: ${JSON.stringify({ id: body.id, provider: body.provider, model: body.model,
    choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`
  const frames = [delta({ role: 'assistant', reasoning_details: message.reasoning_details })]
  const content = message.content ?? ''
  for (let i = 0; i < content.length; i += 7) frames.push(delta({ content: content.slice(i, i + 7) }))
  if (message.tool_calls) frames.push(delta({ tool_calls: message.tool_calls.map((call, index) => ({ ...(call as object), index })) }))
  frames.push(delta({}, finish_reason), 'data: [DONE]\n\n')
  return new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } })
}

test('M3 request and SDK streaming share projection, raw continuation and exact offered schemas', async () => {
  for (const stream of [false, true]) {
    const definition: ToolDefinition = { name: 'record', description: 'Store input', input: {} }
    const native = { id: 'native-id', type: 'function', function: { name: 'record', arguments: '{"input":"[1,false,null,\\\"null\\\"]"}' } }
    const raw = reply('<think>private</think></mm:think>Checking.', [native])
    const requests: any[] = [], emitted: Json[] = []
    const catalog = models(source, { openrouter: 'test-key' }, async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return response(raw, stream)
    })
    const selected = catalog.resolve(selection(stream), needs)
    const input = { ...empty, tools: [definition] }
    const prepared = selected.generation.prepare(input, selected.settings)
    const port: Port = { async emit(message) { emitted.push(message.content); return emitted.length },
      async emitBatch() { throw new Error('Unexpected batch') }, async receive() { throw new Error('Unexpected input') } }
    const result = readGeneration((await selected.generation.execute(prepared, { id: 'test', signal: new AbortController().signal, ...(stream ? { port } : {}) })).content)
    assert.equal(result.status, 'tool_calls')
    assert.equal(result.text, 'Checking.')
    assert.deepEqual(result.calls, [{ id: 'native-id', name: 'record', args: [1, false, null, 'null'] }])
    if (stream) assert.equal(emitted.join(''), result.text)
    const continuation = result.continuation as { content: string; tool_calls: Json[] }
    assert.equal(continuation.content, raw.choices[0]!.message.content)
    assert.deepEqual(continuation.tool_calls, [native])
    const next = selected.generation.prepare({ ...input, turns: [{ response: result, results: [{ id: 'native-id', outcome: { status: 'completed', content: 'stored' } }] }] }, selected.settings) as { body: { messages: Json[] } }
    assert.deepEqual(next.body.messages[2], result.continuation)
    assert.deepEqual(requests[0].provider, { only: ['together'], require_parameters: true, allow_fallbacks: true })
    assert.equal(requests[0].tools[0].function.parameters.properties.input.type, 'string')
    assert.throws(() => selected.generation.prepare(input, { ...selected.settings, extra_body: { messages: [] } }))
    const changed = { ...(prepared as any), body: { ...(prepared as any).body, tools: [] } }
    assert.match(String((await selected.generation.execute(changed, { id: 'changed', signal: new AbortController().signal, ...(stream ? { port } : {}) })).content), /schemas do not match/)
    assert.equal(requests.length, 1, 'Reject mismatched prepared schemas before any IO')
  }
})

test('failed site response remains evidence but cannot dispatch a write or become a successful completion', async t => {
  for (const stream of [false, true]) {
    let requests = 0, writes = 0
    const catalog = models(source, { openrouter: 'test-key' }, async () => { requests++; return response(failed, stream) })
    const write = { id: "computer.write_text", version: '1', tool: { definition: { name: "computer.write_text", description: 'Write file' },
      async execute() { writes++; return { isError: false, content: '' } } } }
    const program = parseRoutine(`---\nname: author\ndescription: Author a site\nmodel:\n  select: {operation: generation, interaction: ${stream ? 'stream' : 'request'}}\ntools: [computer.write_text]\n---\nCreate the requested site.`)
    const composed = composeRoutines([program], catalog, [write], [...catalog.bindings.map(b => b.id), "computer.write_text", 'author']).routines[0]!
    const c = await setup([...catalog.bindings, write, composed.binding])
    t.after(() => c.control.close())
    const id = await c.control.start('author', 'Create a site.', composed.permissions, limits)
    assert.equal((await c.control.run(id)).status, 'failed')
    assert.equal(writes, 0)
    assert.equal(requests, 3, 'Malformed received output permits only two corrective attempts')
    const call = (await c.control.details(id)).calls[0]!
    const result = readGeneration(call.outcome!.content)
    assert.equal(result.status, 'incomplete')
    assert.equal(result.text, '')
    assert.deepEqual(result.calls, [])
    assert.equal((result.continuation as { content: string }).content, failed.choices[0].message.content)
    assert.match((result.metadata as { error: string }).error, /native tool markup/)
    assert.match(result.error!, /native tool markup/)
    if (stream) assert.deepEqual((await c.control.read(call.id)).records, [])
  }
  // Independent counterfactual: bypass the injected dialect on the same fixture.
  const selected = models(source, { openrouter: 'test-key' }, fetch).resolve(selection(false), needs)
  const identity = new OpenRouterGeneration(selected.descriptor, 'test-key', async () => Response.json(failed), new SystemClock(), {identity: 'controlled-model'})
  const raw = readGeneration((await identity.execute(identity.prepare(empty, selected.settings), { id: 'identity', signal: new AbortController().signal })).content)
  assert.equal(raw.status, 'completed')
  assert.match(raw.text, /<function_calls>/)
})

test('received tool markup gets bounded feedback while prior effects remain accepted and refusals stay terminal', async t => {
  for (const stream of [false, true]) for (const finish of ['stop', 'tool_calls', 'content_filter', 'insufficient_system_resource']) {
    const requests: any[] = []
    let writes = 0
    const catalog = models(source, {openrouter: 'test-key'}, async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      requests.push(body)
      if (requests.length === 1) return response(reply(null, [{id: 'saved', type: 'function', function: {name: offeredTools(body.tools.map((item: any) => item.function.name)).name('computer.write_text'), arguments: '{}'}}]), stream)
      if (requests.length === 2) {
        const malformed = structuredClone(failed)
        malformed.choices[0].finish_reason = finish
        return response(malformed, stream)
      }
      return response(reply('Ready.'), stream)
    })
    const write = {id: "computer.write_text", version: '1', tool: {definition: {name: "computer.write_text", description: 'Write', input: {type: 'object' as const, additionalProperties: false}},
      async execute() {writes++; return {isError: false, content: 'saved once'}}}}
    const program = parseRoutine(`---\nname: author\ndescription: Author\nmodel: {select: {operation: generation, interaction: ${stream ? 'stream' : 'request'}}}\ntools: [computer.write_text]\n---\nSave once and report.`)
    const routine = composeRoutines([program], catalog, [write], [...catalog.bindings.map(b => b.id), "computer.write_text"]).routines[0]!
    const c = await setup([...catalog.bindings, write, routine.binding])
    t.after(() => c.control.close())
    const id = await c.control.start('author', 'Work', routine.permissions, limits)
    const outcome = await c.control.run(id)
    const recoverable = ['stop', 'tool_calls'].includes(finish)
    assert.equal(outcome.status, recoverable ? 'completed' : 'failed', `${stream}/${finish}`)
    assert.equal(requests.length, recoverable ? 3 : 2)
    assert.equal(writes, 1)
    if (recoverable) {
      const messages = JSON.stringify(requests[2].messages)
      assert.match(messages, /No tool calls from that response were executed/)
      assert.match(messages, /saved once/)
      assert.equal(messages.includes('<function_calls>'), false)
    }
    const observed = (await c.control.details(id)).calls.filter(call => call.target?.definition.name === 'generate')
    const rejected = readGeneration(observed[1]!.outcome!.content)
    assert.equal(!!rejected.error, recoverable)
    assert.equal(rejected.status, finish === 'content_filter' ? 'refused' : 'incomplete')
  }
})

test('native argument type errors still come from Control and feed back without executing the tool', async t => {
  let writes = 0
  const requests: any[] = []
  const catalog = models(source, { openrouter: 'test-key' }, async (_url, init) => {
    const body = JSON.parse(String(init?.body)); requests.push(body)
    return Response.json(requests.length === 1 ? reply(null, [{ id: 'bad', type: 'function', function: { name: offeredTools(body.tools.map((item: any) => item.function.name)).name('computer.write_text'), arguments: '{"content":null}' } }]) : reply('Stopped.'))
  })
  const write = { id: "computer.write_text", version: '1', tool: { definition: { name: "computer.write_text", description: 'Write file',
    input: { type: 'object' as const, properties: { content: { type: 'string' as const } }, required: ['content'], additionalProperties: false } },
    async execute() { writes++; return { isError: false, content: '' } } } }
  const program = parseRoutine("---\nname: author\ndescription: Test\nmodel: {provider: openrouter, id: minimax/minimax-m3}\ntools: [computer.write_text]\n---\nUse the tool.")
  const routine = composeRoutines([program], catalog, [write], [...catalog.bindings.map(b => b.id), "computer.write_text", 'author']).routines[0]!
  const c = await setup([...catalog.bindings, write, routine.binding])
  t.after(() => c.control.close())
  const id = await c.control.start('author', 'Write', routine.permissions, limits)
  assert.equal((await c.control.run(id)).status, 'completed')
  assert.equal(writes, 0)
  assert.equal(requests.length, 2)
  const feedback = requests[1].messages.find((message: { role: string }) => message.role === 'tool')
  assert.match(JSON.stringify(feedback), /expected string/)
  assert.equal(feedback.tool_call_id, 'bad')
  assert.equal(immutable(JSON.parse(requests[1].messages.find((message: { role: string }) => message.role === 'assistant').tool_calls[0].function.arguments)).content, null)
})
