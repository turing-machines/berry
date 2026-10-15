import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {outputGrammar} from '../components/openrouter/output.ts'
import {requestError} from '../components/openrouter/error.ts'
import {budgetMessage, outputInstructions, outputText, toolCall} from '../adapters/models/format.ts'
import {modelJson} from '../adapters/models/json-text.ts'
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
  const source = [new OpenRouterComponent(), new AnthropicComponent()]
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

test('model-authored JSON that repeats a member name is refused with its place instead of losing data', () => {
  // The live case: the separator between two array objects was dropped, so one object carried every row.
  const rows = {type: 'object', properties: {coverage: {type: 'array', minItems: 1, items: {type: 'object',
    properties: {requirement: {type: 'string'}, status: {type: 'string'}}, required: ['requirement', 'status'], additionalProperties: false}}},
    required: ['coverage'], additionalProperties: false} as Schema
  const merged = '{"coverage":[{"requirement":"first","status":"passed","requirement":"second","status":"passed"}]}'
  assert.deepEqual(JSON.parse(merged).coverage, [{requirement: 'second', status: 'passed'}], 'The platform parser silently keeps the last member')
  assert.throws(() => outputText(merged, rows),
    /Model output does not satisfy the requested schema: Object at \$\.coverage\[0\] repeats the member "requirement"\. .*close each object with \} and open the next with \{/)
  assert.throws(() => outputText('```json\n' + merged + '\n```', rows), /repeats the member "requirement"/)
  assert.throws(() => modelJson('{"a":{"b":[1,{"c":1,"d":2,"c":3}]}}'), /Object at \$\.a\.b\[1\] repeats the member "c"/)
  assert.throws(() => modelJson('{"a\\"b":1,"a\\"b":2}'), /repeats the member "a\\"b"/)
  // Equal names in different objects, and structural characters inside strings, are ordinary data.
  const sound = '{"coverage":[{"requirement":"a, {b}: \\"c\\" ]","status":"passed"},{"requirement":"","status":"}{,"}],"x":{"x":{"x":[]}},"e":{},"s":["x","x"]}'
  assert.deepEqual(modelJson(sound), JSON.parse(sound))
  for (const text of ['"text"', '12', 'null', '[]', '{}', '[[],[{}]]']) assert.deepEqual(modelJson(text), JSON.parse(text))
  assert.throws(() => modelJson('{"a":1,}'), SyntaxError)
  // Tool arguments use the same reading: the proposal is refused with feedback and nothing is dispatched.
  const refused = toolCall('call-1', 'write', [{name: 'write', description: 'Write.', input: {type: 'object'}}], () => modelJson('{"path":"a","path":"b"}'))
  assert.match(refused.error ?? '', /Tool was not executed: Object at \$ repeats the member "path"/)
  assert.equal(refused.args, undefined)
})

test('the model hears about its allowance only near its end', () => {
  assert.equal(budgetMessage({calls: 11, steps: 7, time_ms: 800}), undefined)
  assert.match(budgetMessage({calls: 10, steps: 7, time_ms: 800})!, /^Allowance: 10 calls remain\. Start nothing new/)
  assert.match(budgetMessage({calls: 2, steps: 7, time_ms: 800})!, /Start nothing new/)
  assert.match(budgetMessage({calls: 1, steps: 7, time_ms: 800})!, /^Allowance: this is the final call; no tools are offered\. Return the final answer now/)
  assert.ok(!budgetMessage({calls: 1, steps: 7, time_ms: 800})!.includes('Start nothing new'))
  assert.equal(outputInstructions('Do the task.'), 'Do the task.')
})
