import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { models } from '../composition/models.ts'
import { readGeneration, type GenerationInput } from '../machine/models/generation.ts'
import { validateInput, type ToolDefinition } from '../machine/control/tool-definition.ts'
import type { Port } from '../machine/ports/port.ts'
import type { Json } from '../machine/memory/value.ts'

// Protocol cases complement the official MiniMax Provider Verifier with Berry's
// declared JSON-value encoding, raw continuation and visible streaming contract.
// Paid, sequential, bounded requests; no tools have external effects.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-minimax-live-'))
console.log(directory)
const requests: Json[] = [], results: Json[] = []
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: process.env.OPENROUTER_API_KEY }, async (url, init) => {
  assert.ok(requests.length < 5, 'Protocol evaluation exceeded five explicit requests')
  const body = JSON.parse(String(init?.body))
  assert.equal(body.model, 'minimax/minimax-m3')
  assert.deepEqual(body.provider, { only: ['together'], allow_fallbacks: true, require_parameters: true })
  requests.push(body)
  return fetch(url, init)
}, ['openrouter-minimax-m3', 'openrouter-minimax-m3-stream'])
const definition: ToolDefinition = { name: 'record', description: 'Record typed data, then finish.', input: { type: 'object', properties: {
  label: { type: 'string' }, payload: {}, options: { type: 'object' },
}, required: ['label', 'payload', 'options'], additionalProperties: false } }
const expected = { label: 'null', payload: [null, false, 0, '', 'null', '42', { items: [1, '🌍'] }], options: { '-A': 1, nested: { enabled: false } } }
let error = ''
try {
  for (const interaction of ['request', 'stream'] as const) for (const structured of [false, true]) {
    const selected = catalog.resolve({ select: { operation: 'generation', interaction }, max_output_tokens: 4096 },
      { operation: 'generation', tools: true, structured_output: structured })
    const input: GenerationInput = { instructions: 'Call record exactly once with the supplied values. Respect the tool schema and its JSON encoding instructions. After its result, '
      + (structured ? 'return the string READY using the required JSON response format.' : 'return exactly READY and nothing else.'),
      input: `The exact typed values to record are: ${JSON.stringify(expected)}`, tools: [definition], turns: [],
      ...(structured ? {output: {type: 'string' as const}} : {}) }
    const shown: Json[] = []
    const port: Port = { async emit(message) { shown.push(message.content); return shown.length },
      async emitBatch() { throw new Error('Unexpected batch') }, async receive() { throw new Error('Unexpected input') } }
    const call = { id: interaction, signal: AbortSignal.timeout(90000), ...(interaction === 'stream' ? { port } : {}) }
    const firstResult = await selected.generation.execute(selected.generation.prepare(input, selected.settings), call)
    assert.equal(firstResult.isError, false, JSON.stringify(firstResult.content))
    const first = readGeneration(firstResult.content)
    results.push({ interaction, structured, stage: 'tool', result: first, shown: [...shown] })
    assert.equal((first.metadata as { provider: string }).provider, 'Together')
    assert.equal(first.status, 'tool_calls')
    assert.equal(first.calls.length, 1)
    const proposal = first.calls[0]!
    assert.equal(proposal.name, 'record')
    assert.equal(proposal.error, undefined)
    validateInput(definition, proposal.args)
    assert.deepEqual(proposal.args, expected)
    if (interaction === 'stream' && !structured) assert.equal(shown.join(''), first.text)
    shown.length = 0
    const secondResult = await selected.generation.execute(selected.generation.prepare({ ...input, turns: [
      { response: first, results: [{ id: proposal.id, outcome: { status: 'completed', content: 'Recorded exactly.' } }] },
    ] }, selected.settings), call)
    assert.equal(secondResult.isError, false, JSON.stringify(secondResult.content))
    const second = readGeneration(secondResult.content)
    results.push({ interaction, structured, stage: 'continuation', result: second, shown: [...shown] })
    assert.equal(second.status, 'completed')
    assert.equal(structured ? JSON.parse(second.text) : second.text.trim(), 'READY')
    if (interaction === 'stream' && !structured) assert.equal(shown.join(''), second.text)
    const sent = requests.at(-1) as { messages: { role: string }[] }
    assert.deepEqual(sent.messages.find(message => message.role === 'assistant'), first.continuation)
  }
  const selected = catalog.resolve({ select: { operation: 'generation', interaction: 'request' }, max_output_tokens: 4096 },
    { operation: 'generation', tools: false, structured_output: true })
  const input: GenerationInput = { instructions: 'Return ready=true.', tools: [], turns: [],
    output: { type: 'object', properties: { ready: { type: 'boolean' } }, required: ['ready'], additionalProperties: false } }
  const result = readGeneration((await selected.generation.execute(selected.generation.prepare(input, selected.settings),
    { id: 'structured', signal: AbortSignal.timeout(90000) })).content)
  results.push({ stage: 'structured', result })
  assert.equal(result.status, 'completed')
  assert.deepEqual(JSON.parse(result.text), { ready: true })
} catch (cause) { error = cause instanceof Error ? cause.message : String(cause); process.exitCode = 1 }
finally {
  writeFileSync(join(directory, 'report.json'), JSON.stringify({ status: error ? 'failed' : 'passed', error, requests, results }, null, 2))
  console.log(JSON.stringify({ status: error ? 'failed' : 'passed', error, requests: requests.length }))
}
