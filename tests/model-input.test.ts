import {describedProviders} from './fixtures/model-providers.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {models, describeModels} from '../composition/models.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const signal = () => new AbortController().signal
const answered = (body: any) => Response.json({model: 'typesafe/jev-1.13', answers: Object.fromEntries(Object.keys(body.questions).map(name =>
  [name, {type: 'noul', noul: 1}])), usage: {input_tokens: 100, output_tokens: 0}})

// A task check failed locally on a 115,172-byte request: a two-bytes-per-token
// estimate refused it against the catalog's 32,000-token context, although JSON
// text measures nearer four bytes per token. A byte count bounds tokens only from
// above, so the provider alone decides that an input does not fit.
test('a classification input within the provider capacity is dispatched, never refused by a local estimate', async () => {
  const bodies: number[] = []
  const selected = models(source, {openrouter: 'fixture'}, async (_url, init) => {
    bodies.push(Buffer.byteLength(String(init?.body)))
    return answered(JSON.parse(String(init?.body)))
  }, ['openrouter-jev']).resolve({select: {operation: 'classification'}}, {operation: 'classification'})
  const questions = {decision: {type: 'noul' as const, instructions: 'Is the goal met?'}, reason: {type: 'noul' as const, instructions: 'Is it verified?'}}
  const state = {progress: {evidence: Array.from({length: 40}, (_, i) => ({id: 'call-' + i, outcome: `{"text":"${'line of observed output\\n'.repeat(120)}"}`}))}}
  const prepared = selected.classification.prepare({state, questions}, {})
  assert.ok(Buffer.byteLength(JSON.stringify(prepared)) > 115172, 'Larger than the request the old estimate refused')
  const result = await selected.classification.execute(prepared, {id: 'large-check', signal: signal()})
  assert.equal(result.isError, false, JSON.stringify(result.content).slice(0, 300))
  assert.equal(bodies.length, 1)
  assert.ok(bodies[0]! > 115172)
})

test('generation inputs beyond the old byte estimate reach the provider at preparation and from a retained request', async () => {
  for (const connection of ['openrouter-haiku', 'anthropic-haiku']) {
    const declaration = structuredClone(describeModels(source)) as {models: any[]; preference: string[]}
    declaration.models.find((m: any) => m.connection === connection).context_length = 4096
    let sent = 0
    const selected = models(describedProviders(declaration), {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      sent++
      return Response.json(connection === 'anthropic-haiku' ? {content: [{type: 'text', text: 'done'}], stop_reason: 'end_turn'}
        : {choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]})
    }, [connection]).resolve({select: {operation: 'generation'}, max_output_tokens: 64}, {operation: 'generation', tools: false, structured_output: false})
    // 9,000 bytes exceed 2 bytes x 4,032 tokens; ordinary text needs about 2,300 tokens.
    const prepared = selected.generation.prepare({instructions: 'Read.', input: 'Observed text. '.repeat(600), tools: [], turns: []}, selected.settings)
    assert.equal((await selected.generation.execute(prepared, {id: 'prepared', signal: signal()})).isError, false)
    const retained = structuredClone(selected.generation.prepare({instructions: 'Read.', input: 'small', tools: [], turns: []}, selected.settings)) as any
    retained.body.messages.push({role: 'user', content: 'Observed text. '.repeat(600)})
    assert.equal((await selected.generation.execute(retained, {id: 'retained', signal: signal()})).isError, false)
    assert.equal(sent, 2, connection)
  }
})

test('provider context rejection retains a repairable constraint without leaking its body or retrying unchanged input', async () => {
  let sent = 0
  const selected = models(source, {openrouter: 'fixture-secret'}, async () => {
    sent++
    return Response.json({error: {message: 'HTTP 400: {"detail":{"error_type":"max_tokens_exceeded"}} fixture-secret'}}, {status: 400})
  }, ['openrouter-jev']).resolve({select: {operation: 'classification'}}, {operation: 'classification'})
  const result = await selected.classification.execute(selected.classification.prepare({state: 'bounded evidence', questions: {done: {type: 'noul', instructions: 'Done?'}}}, {}),
    {id: 'review', signal: signal()})
  assert.equal(sent, 1)
  assert.equal((result.content as any).error.type, 'context_length_exceeded')
  assert.equal((result.content as any).error.context_length, 262144)
  assert.equal(JSON.stringify(result).includes('fixture-secret'), false)
})

test('generation context rejection uses configured compaction rather than transport retry', async () => {
  for (const connection of ['openrouter-haiku', 'anthropic-haiku']) {
    let sent = 0
    const catalog = models(source, {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      sent++
      return Response.json({error: {type: 'invalid_request_error', code: 'context_length_exceeded',
        message: 'prompt is too long: private input'}}, {status: 400})
    }, [connection])
    const selected = catalog.resolve({select: {operation: 'generation'}, max_output_tokens: 64}, {operation: 'generation', tools: false, structured_output: false})
    const result = await selected.generation.execute(selected.generation.prepare({instructions: 'Read.', input: 'small', tools: [], turns: []}, selected.settings),
      {id: 'review', signal: signal()})
    assert.equal(sent, 1)
    assert.equal((result.content as any).error.type, 'context_length_exceeded')
    assert.equal(JSON.stringify(result).includes('private input'), false)
  }
})
