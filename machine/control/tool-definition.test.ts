import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateDefinition, validateInput, validateOutput, validateValue, validateSchema, type Schema, type ToolDefinition } from './tool-definition.ts'

test('definition errors locate the exact nested schema instead of only naming its source file', () => {
  assert.throws(() => validateDefinition({name:'router',description:'Schema witness',input:{type:'object',properties:{
    payload:{additionalProperties:true},
  }}}), /\$\.input\.properties\["payload"\].*Unsupported schema keyword: additionalProperties.*Declare the type explicitly/)
})

test('only explicit schemas constrain machine values and unsupported keywords fail at binding admission', () => {
  const definition: ToolDefinition = { name: 'number-output', description: 'Any input to number', output: { type: 'integer' } }
  validateDefinition(definition)
  validateInput(definition, undefined)
  validateInput(definition, '')
  validateOutput(definition, 3)
  validateInput(definition, null)
  assert.throws(() => validateOutput(definition, '3'))
  for (const schema of [{ type: 'string', pattern: '.' }, { type: 'array' }, { type: 'object', required: null }, null]) {
    assert.throws(() => validateDefinition({ name: 'bad', description: 'Invalid schema', input: schema } as ToolDefinition))
  }
})

test('an unsupported schema type names the received value and the accepted strings', () => {
  // An unquoted YAML null arrives here as the null value instead of the string "null".
  assert.throws(() => validateSchema({oneOf: [{type: 'string'}, {type: null}]} as never),
    /\$\.oneOf\[1\]: Unsupported schema type null; type is one of the strings string, number, integer, boolean, null, array, object/)
  assert.throws(() => validateSchema({type: 'text'} as never), /Unsupported schema type "text"; type is one of the strings/)
  assert.throws(() => validateSchema('string' as never), /a schema is an object/)
})

test('numeric bounds reject unsupported types, inverted limits and out-of-range settings', () => {
  const schema: Schema = { type: 'number', minimum: 0, maximum: 1 }
  validateSchema(schema)
  for (const value of [0, 0.5, 1]) validateValue(value, schema)
  for (const value of [-1, 1.01]) assert.throws(() => validateValue(value, schema))
  for (const bad of [{ type: 'number', minimum: 2, maximum: 1 }, { type: 'string', minimum: 0 },
    { type: 'number', maximum: Infinity }]) assert.throws(() => validateSchema(bad as Schema))
})

test('array bounds validate inputs and outputs without coercing, dropping or padding items', () => {
  const schema: Schema = {type: 'array', items: {type: 'integer'}, minItems: 2, maxItems: 2}
  validateSchema(schema)
  const definition = {name: 'pair', description: 'An exact pair', input: schema, output: schema}
  validateInput(definition, [1, 2])
  validateOutput(definition, [1, 2])
  for (const value of [[], [1], [1, 2, 3]]) {
    const original = [...value]
    assert.throws(() => validateInput(definition, value), /array length >= 2 and <= 2; received/)
    assert.throws(() => validateOutput(definition, value), /array length >= 2 and <= 2; received/)
    assert.deepEqual(value, original)
  }
  validateValue([], {type: 'array', items: {}, maxItems: 0})
  validateValue([1, 2, 3], {type: 'array', items: {}, minItems: 2})
  for (const bounds of [{minItems: -1}, {maxItems: 1.5}, {minItems: 2, maxItems: 1}, {maxItems: Infinity}])
    assert.throws(() => validateSchema({type: 'array', items: {}, ...bounds}), /Invalid array bounds/)
  assert.throws(() => validateSchema({type: 'object', minItems: 1}), /Unsupported schema keyword/)
  assert.throws(() => validateValue([1, '2'], schema), /\$\[1\]: expected integer/)
})

test('omitted schemas accept JSON, but never non-recordable values or an absent result', () => {
  const definition = {name: 'identity', description: 'Preserve values'}
  for (const value of [null, '', false, 0, [], {nested: [true, null, 42]}]) {
    validateInput(definition, value)
    validateOutput(definition, value)
  }
  validateInput(definition, undefined)
  assert.throws(() => validateOutput(definition, undefined), /Output of identity:.*JSON/)
  assert.throws(() => validateInput({...definition, input: {}}, undefined), /Input of identity:.*JSON/)
  for (const value of [NaN, Infinity, 1n, {nested: undefined}, new Map()]) {
    assert.throws(() => validateInput(definition, value), /Input of identity:/)
    assert.throws(() => validateOutput(definition, value), /Output of identity:/)
  }
})

test('structured arguments validate required fields, nested items, enums and extra properties', () => {
  const definition: ToolDefinition = { name: 'structured', description: 'Structured test', input: {
    type: 'object', required: ['values'], additionalProperties: false, properties: {
      values: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
    },
  } }
  validateDefinition(definition)
  validateInput(definition, { values: ['a', 'b'] })
  for (const value of [{}, { values: ['c'] }, { values: [3] }, { values: [], extra: true }]) {
    assert.throws(() => validateInput(definition, value))
  }
})

test('schema diagnostics identify nested fields and derive corrections from the declared constraints', () => {
  const schema: Schema = { type: 'object', required: ['items'], additionalProperties: false, properties: {
    items: { type: 'array', items: { type: 'integer', minimum: 2, maximum: 4 } },
    mode: { type: 'string', enum: ['short', 'full'] },
  } }
  for (const [value, message] of [
    [{}, '$: missing items (expected array). Supply this required field in the same object.'],
    [{ items: ['2'] }, '$.items[0]: expected integer; received string. Values are not coerced: use the declared JSON type, not a string containing its representation.'],
    [{ items: [5] }, '$.items[0]: expected >= 2 and <= 4; received 5'],
    [{ items: [], mode: 'other' }, '$.mode: expected one of ["short","full"]'],
    [{ items: [], extra: true }, '$: unexpected extra; allowed fields: items, mode. Remove undeclared fields and pass the declared business arguments directly. Do not add input, with or configuration wrappers unless this schema explicitly declares them.'],
  ] as const) assert.throws(() => validateValue(value, schema), { message })
})

test('call diagnostics identify the owning callable and distinguish input from successful output without exposing values', () => {
  const definition: ToolDefinition = {name: 'extract', description: 'Return text', input: {type: 'string'}, output: {type: 'string'}}
  assert.throws(() => validateInput(definition, {secret: 'hidden'}), /Input of extract: \$: expected string/)
  assert.throws(() => validateOutput(definition, {secret: 'hidden'}), error => {
    assert.match(String(error), /Output of extract: \$: expected string/)
    assert.doesNotMatch(String(error), /hidden/)
    return true
  })
  assert.throws(() => validateOutput({...definition, output: {type: 'array', items: {type: 'integer'}}}, [2, 'wrong']),
    /Output of extract: \$\[1\]: expected integer/)
  validateOutput({...definition, output: {}}, {value: 'supported'})
})
