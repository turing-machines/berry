import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {outputGrammar} from '../adapters/openrouter/output.ts'
import {requestError} from '../adapters/openrouter/error.ts'
import {outputText} from '../adapters/models/format.ts'
import {models} from '../composition/models.ts'
import {validateValue, type Schema} from '../machine/control/tool-definition.ts'
import type {GenerationInput} from '../machine/models/generation.ts'

const model = 'openai/gpt-6-luna'
const choice: Schema = {type: 'string', oneOf: [{const: 'advance', description: 'Continue work.'}, {const: 'done', description: 'Finish work.'}]}
const output: Schema = {type: 'object', properties: {decision: choice}, required: ['decision'], additionalProperties: false}
const input: GenerationInput = {instructions: 'Choose.', input: 'Done.', tools: [], turns: [], output}

test('OpenAI response grammars lower finite exclusive choices without changing their values or descriptions in the contract', () => {
  assert.deepEqual(outputGrammar(output, model), {...output, properties: {decision: {type: 'string', enum: ['advance', 'done']}}})
  assert.equal(choice.oneOf?.[0]?.description, 'Continue work.')
  const original: Schema = {type: 'string', oneOf: [{const: 'a'}, {const: 'a'}, {const: 'b'}]}
  const lowered = outputGrammar(original, model) as Schema
  for (const candidate of ['a', 'b', 'other', null]) {
    const accepts = (schema: Schema) => { try {validateValue(candidate, schema); return true} catch {return false} }
    assert.equal(accepts(lowered), accepts(original))
  }
  assert.throws(() => outputGrammar({oneOf: [{const: 'a'}, {const: 'a'}]}, model), /no valid constant/)
  assert.equal(outputGrammar(output, 'another/model'), output, 'Other provider profiles are not silently rewritten')
})

test('unsupported strict profiles preserve optionality and exclusive validation instead of fabricating required/null fields', () => {
  for (const schema of [
    {type: 'object', properties: {optional: {type: 'string'}}},
    {type: 'object', properties: {optional: {type: 'string'}}, additionalProperties: false},
    {type: 'object', properties: {any: {}}, required: ['any'], additionalProperties: false},
    {type: 'object', properties: {choice: {oneOf: [{type: 'number'}, {type: 'integer'}]}}, required: ['choice'], additionalProperties: false},
  ] as Schema[]) assert.equal(outputGrammar(schema, model), undefined)
  assert.throws(() => outputText('{"choice":1}', {type: 'object', properties: {choice: {oneOf: [{type: 'number'}, {type: 'integer'}]}}}), /matched 2/)
  const many = {type: 'string', enum: Array.from({length: 1001}, (_, i) => String(i))} as const
  assert.equal(outputGrammar(many, model), undefined)
})

test('stream/request preparation shares exact schema lowering and original final validation', async () => {
  const source = readFileSync(new URL('../assemblies/models.yaml', import.meta.url), 'utf8')
  let response = '{"decision":"done"}'
  const catalog = models(source, {openrouter: 'controlled'}, async () => Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: response}}]}))
  for (const interaction of ['request', 'stream'] as const) {
    const selected = catalog.resolve({provider: 'openrouter', id: model}, {operation: 'generation', tools: false, structured_output: true},
      new Set([`openrouter-gpt-6-luna${interaction === 'stream' ? '-stream' : ''}`]))
    const prepared = selected.generation.prepare(input, selected.settings) as any
    assert.deepEqual(prepared.output, output)
    assert.deepEqual(prepared.body.response_format.json_schema.schema, outputGrammar(output, model))
    assert.deepEqual(JSON.parse(prepared.body.messages[0].content.split('\n').at(-1)), output)
    if (interaction === 'stream') continue
    const call = {id: 'output-profile', signal: new AbortController().signal}
    assert.equal(((await selected.generation.execute(prepared, call)).content as any).text, response)
    response = '{"decision":"invented"}'
    assert.match(((await selected.generation.execute(prepared, call)).content as any).error, /exactly one/)
    const optional = {type: 'object' as const, properties: {answer: {type: 'string' as const}}, additionalProperties: false}
    const request = selected.generation.prepare({...input, output: optional}, selected.settings) as any
    assert.equal(request.body.response_format, undefined)
    assert.deepEqual(request.output, optional)
    response = '{}'
    assert.equal(((await selected.generation.execute(request, call)).content as any).text, '{}')
  }
})

test('schema failures expose typed diagnostics without retaining arbitrary provider messages', () => {
  const body = {metadata: {raw: JSON.stringify({error: {code: 'invalid_json_schema', message: 'private prompt or credentials'}})}}
  const error = requestError('OpenRouter', 400, body)
  assert.equal(error.error.retryable, false)
  assert.match(error.error.message, /strict structured-output profile/)
  assert.ok(!JSON.stringify(error).includes('private prompt'))
})
