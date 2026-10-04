import {describedProviders} from './fixtures/model-providers.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {models, describeModels} from '../composition/models.ts'
import {ModelConstraintError, exceededConstraints} from '../machine/models/constraints.ts'
import {inputLimit} from '../machine/models/input.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
test('classification admits a question batch while checking shared state per question and total input separately', async () => {
  const declaration = structuredClone(describeModels(source)) as {models: any[]; preference: string[]}
  const model = declaration.models.find((m: any) => m.connection === 'openrouter-jev')
  model.context_length = 1000
  model.max_input_tokens = 2000
  let sent = 0
  const selected = models(describedProviders(declaration), {openrouter: 'fixture'}, async () => {
    sent++
    return Response.json({error: {message: 'fixture transport marker'}}, {status: 503})
  }, ['openrouter-jev']).resolve({select: {operation: 'classification'}}, {operation: 'classification'})
  const execute = (state: string, questions: Record<string, {type: 'noul'; instructions: string}>) =>
    selected.classification.execute(selected.classification.prepare({state, questions}, {}), {id: 'capacity', signal: new AbortController().signal})
  const questions = Object.fromEntries(['a', 'b', 'c'].map(name => [name, {type: 'noul' as const, instructions: 'q'.repeat(800)}]))
  await execute('s'.repeat(500), questions)
  assert.equal(sent, 1, 'Each question fits and the whole batch is below the separate total allowance')
  for (const [state, qs] of [['s'.repeat(2100), {a: questions.a!}], ['', {a: {...questions.a!, instructions: 'q'.repeat(2100)}}],
    ['s'.repeat(500), {...questions, d: questions.a!, e: questions.a!}]] as const) {
    assert.throws(() => selected.classification.prepare({state, questions: qs}, {}), ModelConstraintError)
    const result = await selected.classification.execute({model: model.id, state, questions: qs}, {id: 'old', signal: new AbortController().signal})
    assert.equal((result.content as any).error.type, 'context_length_exceeded')
  }
  assert.equal(sent, 1, 'Neither an oversized question, oversized state nor oversized batch reaches transport')
})

test('selected model context capacity and reserved output are checked before inference', async () => {
  for (const connection of ['openrouter-jev', 'openrouter-haiku', 'anthropic-haiku']) {
    const declaration = structuredClone(describeModels(source)) as {models: any[]; preference: string[]}
    declaration.models.find((m: any) => m.connection === connection).context_length = 4096
    let sent = 0
    const catalog = models(describedProviders(declaration), {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      sent++; throw new Error('Oversized input reached the provider')
    }, [connection])
    const call = {id: 'oversize', signal: new AbortController().signal}
    let problem: any
    try {
    await (connection === 'openrouter-jev'
      ? await (async () => {
        const selected = catalog.resolve({select: {operation: 'classification'}}, {operation: 'classification'})
        return selected.classification.execute(selected.classification.prepare({state: 'x'.repeat(9000), questions: {done: {type: 'noul', instructions: 'Is it done?'}}}, {}), call)
      })()
      : await (async () => {
        const selected = catalog.resolve({select: {operation: 'generation'}, max_output_tokens: 4000}, {operation: 'generation', tools: false, structured_output: false})
        return selected.generation.execute(selected.generation.prepare({instructions: 'Read.', input: 'x'.repeat(1000), tools: [], turns: []}, selected.settings), call)
      })())
    assert.fail('Oversized request preparation must fail')
    } catch (error) {
      assert.ok(error instanceof ModelConstraintError)
      problem = error.content
    }
    assert.equal(sent, 0)
    assert.equal(problem.error.type, 'context_length_exceeded')
    assert.equal(problem.error.context_length, 4096)
  }
  assert.equal(inputLimit('small', 4096, 1000), undefined)
})

test('provider context rejection retains a repairable constraint without leaking its body or retrying unchanged input', async () => {
  let sent = 0
  const selected = models(source, {openrouter: 'fixture-secret'}, async () => {
    sent++
    return Response.json({error: {message: 'HTTP 400: {"detail":{"error_type":"max_tokens_exceeded"}} fixture-secret'}}, {status: 400})
  }, ['openrouter-jev']).resolve({select: {operation: 'classification'}}, {operation: 'classification'})
  const result = await selected.classification.execute(selected.classification.prepare({state: 'bounded evidence', questions: {done: {type: 'noul', instructions: 'Done?'}}}, {}),
    {id: 'review', signal: new AbortController().signal})
  assert.equal(sent, 1)
  assert.equal((result.content as any).error.type, 'context_length_exceeded')
  assert.equal((result.content as any).error.context_length, 32000)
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
      {id: 'review', signal: new AbortController().signal})
    assert.equal(sent, 1)
    assert.equal((result.content as any).error.type, 'context_length_exceeded')
    assert.equal(JSON.stringify(result).includes('private input'), false)
  }
})

test('constraint admission is independent of model operation and units', () => {
  const constraints = [
    {name: 'session_duration', scope: 'session', unit: 'milliseconds', value: 61_000, maximum: 60_000},
    {name: 'audio_channels', scope: 'input_frame', unit: 'channels', value: 1, maximum: 1},
    {name: 'buffer', scope: 'stream', unit: 'bytes', value: 5, maximum: 4},
  ]
  assert.deepEqual(exceededConstraints(constraints), [constraints[0], constraints[2]])
  assert.throws(() => exceededConstraints([{...constraints[0]!, value: NaN}]), /Invalid/)
  assert.throws(() => exceededConstraints([{...constraints[0]!, maximum: -1}]), /Invalid/)
})

test('retained generation requests use the same capacity check at execution', async () => {
  for (const connection of ['openrouter-haiku', 'anthropic-haiku']) {
    const declaration = structuredClone(describeModels(source)) as {models: any[]; preference: string[]}
    declaration.models.find((m: any) => m.connection === connection).context_length = 4096
    let sent = 0
    const selected = models(describedProviders(declaration), {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      sent++; throw new Error('Oversized retained request reached transport')
    }, [connection]).resolve({select: {operation: 'generation'}, max_output_tokens: 64},
      {operation: 'generation', tools: false, structured_output: false})
    const retained = structuredClone(selected.generation.prepare({instructions: 'Read.', input: 'small', tools: [], turns: []}, selected.settings)) as any
    retained.body.messages.push({role: 'user', content: 'x'.repeat(9000)})
    const outcome = await selected.generation.execute(retained, {id: 'retained', signal: new AbortController().signal})
    assert.equal(outcome.isError, true)
    assert.equal((outcome.content as any).error.type, 'context_length_exceeded')
    assert.equal(sent, 0)
  }
})

test('request allowance and per-question context are independent declared constraints', () => {
  const declaration = structuredClone(describeModels(source)) as {models: any[]; preference: string[]}
  const descriptor = declaration.models.find((m: any) => m.connection === 'openrouter-jev')
  descriptor.context_length = 1000
  descriptor.max_input_tokens = 500
  const selected = models(describedProviders(declaration), {openrouter: 'fixture'}, fetch, ['openrouter-jev'])
    .resolve({select: {operation: 'classification'}}, {operation: 'classification'})
  assert.throws(() => selected.classification.prepare({state: 'x'.repeat(1100),
    questions: {q: {type: 'noul', instructions: 'Evaluate.'}}}, {}), (error: unknown) => {
      assert.ok(error instanceof ModelConstraintError)
      const content = error.content as any
      assert.equal(content.error.context_length, 500)
      assert.equal(content.error.constraints[0].scope, 'request')
      return true
    })
})
