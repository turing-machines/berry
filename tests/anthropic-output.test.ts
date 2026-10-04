import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {outputGrammar} from '../components/anthropic/output.ts'
import {models} from '../composition/models.ts'
import type {Schema} from '../machine/control/tool-definition.ts'
import type {GenerationInput} from '../machine/models/generation.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const output: Schema = {type: 'object', properties: {items: {type: 'array', items: {type: 'integer'}, minItems: 8, maxItems: 8}},
  required: ['items'], additionalProperties: false}
const input: GenerationInput = {instructions: 'Return the requested items.', input: 'Eight items.', tools: [], turns: [], output}

test('Anthropic grammar preserves supported contracts and declines constraints that its SDK would erase', () => {
  const supported: Schema = {type: 'object', properties: {optional: {type: 'array', items: {type: 'string'}, minItems: 1}}, additionalProperties: false}
  assert.equal(outputGrammar(supported), supported, 'Optional properties remain optional')
  for (const unsupported of [output, {type: 'object'}, {type: 'integer', minimum: 1},
    {type: 'integer', maximum: 5}, {type: 'array', items: {type: 'string'}, minItems: 2},
    {type: 'string', oneOf: [{const: 'a'}, {const: 'b'}]}, {type: 'object', const: {a: 1}},
  ] as Schema[]) assert.equal(outputGrammar(unsupported), undefined)
})

test('direct and routed Anthropic retain complete unsupported output contracts and validate them without HTTP grammar refusal', async () => {
  for (const provider of ['anthropic', 'openrouter']) {
    const connection = provider === 'anthropic' ? 'anthropic-haiku' : 'openrouter-opus-5.5'
    const bodies: any[] = []
    let size = 9
    const catalog = models(source, {[provider]: 'fixture-key'}, async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      const text = JSON.stringify({items: Array.from({length: size}, (_, i) => i)})
      return Response.json(provider === 'anthropic'
        ? {id: 'response', type: 'message', role: 'assistant', content: [{type: 'text', text}], stop_reason: 'end_turn', usage: {input_tokens: 1, output_tokens: 1}}
        : {choices: [{finish_reason: 'stop', message: {role: 'assistant', content: text}}]})
    }, [connection])
    const selected = catalog.resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: false, structured_output: true})
    const prepared = selected.generation.prepare(input, selected.settings) as any
    assert.deepEqual(prepared.output, output)
    assert.equal(provider === 'anthropic' ? prepared.body.output_config?.format : prepared.body.response_format, undefined)
    const instructions = provider === 'anthropic' ? prepared.body.system : prepared.body.messages[0].content
    assert.deepEqual(JSON.parse(instructions.split('\n').at(-1)), output)
    const call = {id: 'cardinality', signal: new AbortController().signal}
    const invalid = await selected.generation.execute(prepared, call)
    assert.match((invalid.content as any).error, /array length >= 8 and <= 8; received 9/)
    size = 8
    const valid = await selected.generation.execute(prepared, call)
    assert.equal((valid.content as any).error, undefined)
    assert.equal(JSON.parse((valid.content as any).text).items.length, 8)
    assert.deepEqual(bodies, [prepared.body, prepared.body], 'Execution never rewrites the accepted body')

    const supported: Schema = {type: 'object', properties: {items: {type: 'array', items: {type: 'integer'}, minItems: 1}}, required: ['items'], additionalProperties: false}
    const strict = selected.generation.prepare({...input, output: supported}, selected.settings) as any
    assert.deepEqual(provider === 'anthropic' ? strict.body.output_config.format.schema : strict.body.response_format.json_schema.schema, supported)
    const wrapped = selected.generation.prepare({...input, output: output.properties!.items!}, selected.settings) as any
    assert.equal(provider === 'anthropic' ? wrapped.body.output_config?.format : wrapped.body.response_format, undefined)
    const wrapperInstructions = provider === 'anthropic' ? wrapped.body.system : wrapped.body.messages[0].content
    assert.deepEqual(JSON.parse(wrapperInstructions.split('\n').at(-1)).properties.result, output.properties!.items)
  }
})
