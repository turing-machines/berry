import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {models} from '../composition/models.ts'
import type {Json} from '../machine/memory/value.ts'
import {validateValue, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {anthropicDialect} from '../components/anthropic/dialect.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const definition: ToolDefinition = {name: 'capture', description: 'Capture file or inline data.', input: {
  type: 'object', properties: {path: {type: 'string'}, content: {type: 'string'}, version: {type: 'string'}},
  oneOf: [{type: 'object', required: ['path']}, {type: 'object', required: ['content']}], additionalProperties: false,
}}

test('Anthropic unconstrained JSON arguments declare their encoding and preserve every value type', () => {
  const original = {type: 'object' as const, properties: {input: {description: 'The exact argument.'}}, additionalProperties: false}
  const codec = anthropicDialect.tool(original)
  assert.equal(codec.schema.properties!.input!.type, 'string')
  assert.match(codec.schema.properties!.input!.description!, /JSON-encoded/)
  assert.equal(original.properties.input.description, 'The exact argument.')
  for (const input of [null, false, 42, '42', '[42]', [42, {nested: false}], {nested: [42, null]}]) {
    const args = {input: JSON.stringify(input)}
    validateValue(args, codec.schema)
    assert.deepEqual(codec.decode(args), {input})
  }
  assert.throws(() => codec.decode({input: 'not JSON'}))
  assert.throws(() => codec.decode({input: 42}), /JSON-encoded/)
})

test('Anthropic routes encode root unions reversibly while preserving optional business fields and recorded wire requests', async () => {
  for (const direct of [false, true]) for (const legacy of [false, true]) {
    let sent: any
    const args = {path: 'file.md'}
    const send: typeof fetch = async (_url, init) => {
      sent = JSON.parse(String(init!.body))
      const wire = legacy ? args : {input: args}
      return Response.json(direct ? {content: [{type: 'tool_use', id: 'read', name: 'capture', input: wire}], stop_reason: 'tool_use'}
        : {choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: null,
          tool_calls: [{id: 'read', type: 'function', function: {name: 'capture', arguments: JSON.stringify(wire)}}]}}]})
    }
    const catalog = models(source, {openrouter: 'fixture', anthropic: 'fixture'}, send,
      [direct ? 'anthropic-haiku' : 'openrouter-opus-5.5'])
    const selected = catalog.resolve({select: {operation: 'generation', interaction: 'request'}}, {operation: 'generation', tools: true, structured_output: false})
    const prepared = JSON.parse(JSON.stringify(selected.generation.prepare({instructions: 'Capture the file.', input: 'file.md', tools: [definition], turns: []}, selected.settings)))
    const tool = direct ? prepared.body.tools[0] : prepared.body.tools[0].function
    const key = direct ? 'input_schema' : 'parameters'
    assert.equal(tool[key].oneOf, undefined)
    assert.deepEqual(tool[key].properties.input.oneOf, definition.input!.oneOf)
    assert.equal(tool[key].properties.input.required, undefined, 'Optional version must not become required')
    assert.deepEqual(prepared.tools[0], definition)
    if (legacy) tool[key] = definition.input
    const exact = JSON.stringify(prepared.body)
    const result = await selected.generation.execute(prepared, {id: 'call', signal: new AbortController().signal})
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.deepEqual((result.content as any).calls[0].args, args, JSON.stringify({direct, legacy, result}))
    assert.deepEqual(sent, JSON.parse(exact), 'Accepted wire bodies must never be rewritten')
    const continuation = (result.content as any).continuation
    assert.deepEqual(direct ? continuation[0].input : JSON.parse(continuation.tool_calls[0].function.arguments), legacy ? args : {input: args})
  }
})

test('a malformed Anthropic envelope produces tool feedback without repairing or dispatching arguments', async () => {
  for (const args of [{path: 'file.md'}, {input: {path: 'file.md'}, extra: true}, {input: {path: 'file.md', content: 'ambiguous'}}]) {
    const catalog = models(source, {openrouter: 'fixture'}, async () => Response.json({choices: [{finish_reason: 'tool_calls', message: {
      role: 'assistant', content: null, tool_calls: [{id: 'read', type: 'function', function: {name: 'capture', arguments: JSON.stringify(args)}}],
    }}]}), ['openrouter-opus-5.5'])
    const selected = catalog.resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: true, structured_output: false})
    const prepared = selected.generation.prepare({instructions: 'Capture data.', tools: [definition], turns: []}, selected.settings)
    const result = await selected.generation.execute(prepared as Json, {id: 'call', signal: new AbortController().signal})
    assert.equal(result.isError, false)
    const call = (result.content as any).calls[0]
    assert.match(call.error, /Tool was not executed/)
    assert.equal(call.args, undefined)
  }
})
