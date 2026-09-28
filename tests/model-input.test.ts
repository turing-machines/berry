import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parse, stringify} from 'yaml'
import {models} from '../composition/models.ts'
import {inputLimit} from '../machine/models/input.ts'

const source = readFileSync('assemblies/models.yaml', 'utf8')
test('selected model context capacity and reserved output are checked before inference', async () => {
  for (const connection of ['openrouter-jev', 'openrouter-haiku', 'anthropic-haiku']) {
    const declaration = parse(source)
    declaration.models.find((m: any) => m.connection === connection).context_length = 4096
    let sent = 0
    const catalog = models(stringify(declaration), {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      sent++; throw new Error('Oversized input reached the provider')
    }, [connection])
    const call = {id: 'oversize', signal: new AbortController().signal}
    const result = connection === 'openrouter-jev'
      ? await (async () => {
        const selected = catalog.resolve({select: {operation: 'classification'}}, {operation: 'classification'})
        return selected.classification.execute(selected.classification.prepare({state: 'x'.repeat(9000), questions: {done: {type: 'noul', instructions: 'Is it done?'}}}, {}), call)
      })()
      : await (async () => {
        const selected = catalog.resolve({select: {operation: 'generation'}, max_output_tokens: 4000}, {operation: 'generation', tools: false, structured_output: false})
        return selected.generation.execute(selected.generation.prepare({instructions: 'Read.', input: 'x'.repeat(1000), tools: [], turns: []}, selected.settings), call)
      })()
    assert.equal(sent, 0)
    assert.equal((result.content as any).error.type, 'context_length_exceeded')
    assert.equal((result.content as any).error.context_length, 4096)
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
