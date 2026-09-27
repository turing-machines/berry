import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { minimaxDialect } from './dialect.ts'
import { plainDialect } from '../models/dialect.ts'
import { toolCall, toolSchema } from '../models/format.ts'
import { validateInput, validateValue, type Schema, type ToolDefinition } from '../../machine/control/tool-definition.ts'
import { encode, type Json } from '../../machine/memory/value.ts'

const failure = JSON.parse(readFileSync(new URL('../../tests/fixtures/minimax-tool-text.json', import.meta.url), 'utf8'))

test('M3 text projection is append-only at every envelope boundary and preserves ordinary data', () => {
  const cases = [
    ['<think>hidden</think>Ready', 'Ready'],
    [' <mm:think>hidden</mm:think><think>second</think>ready', 'ready'],
    ['</think>Ready', 'Ready'],
    ['</mm:think>', ''],
    ['<think>hidden</think>', ''],
    ['  ordinary lower-case text', '  ordinary lower-case text'],
    ['`<think>` is a literal tag', '`<think>` is a literal tag'],
    ['```xml\n<think>example</think>\n```', '```xml\n<think>example</think>\n```'],
    ['"<think>quoted</think>"', '"<think>quoted</think>"'],
    ['<function_calls>plain XML</function_calls>', '<function_calls>plain XML</function_calls>'],
    ['Spaces  ', 'Spaces  '],
  ]
  for (const [source, expected] of cases as [string, string][]) {
    for (let cut = 0; cut <= source.length; cut++) {
      const text = minimaxDialect.text()
      let shown = text.write(source.slice(0, cut))
      assert.ok(expected.startsWith(shown))
      shown += text.write(source.slice(cut)) + text.finish()
      assert.equal(shown, expected)
      assert.equal(text.value, expected)
      assert.equal(text.error, undefined)
    }
    const text = minimaxDialect.text()
    assert.equal([...source].map(char => text.write(char)).join('') + text.finish(), expected)
  }
  const live = minimaxDialect.text()
  assert.equal(live.write('Answer'), 'Answer', 'Ordinary text must not wait for finish')
})

test('the retained failed site response cannot masquerade as a completed answer', () => {
  const raw: string = failure.choices[0].message.content
  for (const width of [1, 7, 256, raw.length]) {
    const text = minimaxDialect.text()
    let shown = ''
    for (let i = 0; i < raw.length; i += width) shown += text.write(raw.slice(i, i + width))
    shown += text.finish()
    assert.equal(shown, '')
    assert.match(text.error!, /native tool markup/)
  }
  const identity = plainDialect.text()
  assert.equal(identity.write(raw), raw, 'Removing the dialect reproduces the original visible failure')
  const unfinished = minimaxDialect.text()
  unfinished.write('<mm:think>unfinished')
  assert.equal(unfinished.finish(), '')
  assert.match(unfinished.error!, /unfinished reasoning/)
})

test('JSON-value encoding is declared, strict and preserves all JSON types under the original schema', () => {
  const definition: ToolDefinition = { name: 'record', description: 'Store a value', input: { type: 'object', properties: {
    value: {}, note: { type: 'string' }, nested: { type: 'array', items: {} },
  }, required: ['value', 'note', 'nested'], additionalProperties: false } }
  const codec = minimaxDialect.tool(toolSchema(definition))
  assert.equal(codec.schema.properties!.value!.type, 'string')
  const values: Json[] = [null, false, true, 0, 42, '', 'null', 'false', '42', '{"a":1}', ['x'], { n: [false, null, 'null'] }, '🌍']
  for (const value of values) {
    const wire = { value: encode(value), note: 'literal ]<]minimax[> <think>', nested: [encode(value)] }
    validateValue(wire, codec.schema)
    const result = toolCall('call', definition.name, [definition], () => codec.decode(wire))
    assert.equal(result.error, undefined)
    assert.deepEqual(result.args, { value, note: wire.note, nested: [value] })
    validateInput(definition, result.args)
    if (typeof value !== 'string') assert.notDeepEqual(wire, result.args, 'Bypassing decoding must fail this witness')
  }
  const bad = toolCall('call', definition.name, [definition], () => codec.decode({ value: 'not JSON' }))
  assert.match(bad.error!, /Expected valid JSON/)
  assert.equal(Object.hasOwn(bad, 'args'), false)
  const unencoded = toolCall('call', definition.name, [definition], () => codec.decode({ value: null }))
  assert.match(unencoded.error!, /JSON-encoded string/)
  const wrong = codec.decode({ value: 'null', note: null, nested: [] })
  assert.throws(() => validateInput(definition, wrong), /\$\.note: expected string/)
  assert.equal((wrong as Record<string, Json>).note, null, 'Do not repair null into a string')
})

test('open root objects, wrapped routine inputs, nested enums and unexpected fields retain their contracts', () => {
  const open: ToolDefinition = { name: 'open', description: '', input: { type: 'object' } }
  const openCodec = minimaxDialect.tool(toolSchema(open))
  assert.deepEqual(toolCall('x', 'open', [open], () => openCodec.decode({ input: '{"-A":1,"nested":false}' })).args, { '-A': 1, nested: false })
  const any: ToolDefinition = { name: 'any', description: '', input: {} }
  const anyCodec = minimaxDialect.tool(toolSchema(any))
  assert.deepEqual(toolCall('x', 'any', [any], () => anyCodec.decode({ input: '[1,null,"null"]' })).args, [1, null, 'null'])
  const schema: Schema = { type: 'object', properties: { value: {} }, additionalProperties: false,
    enum: [{ value: { n: 1 } }] }
  const codec = minimaxDialect.tool(schema)
  const wire = { value: '{"n":1}' }
  validateValue(wire, codec.schema)
  validateValue(codec.decode(wire), schema)
  assert.throws(() => validateValue(codec.decode({ ...wire, extra: 1 }), schema), /expected one of|unexpected extra/)
})
