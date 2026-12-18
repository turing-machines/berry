import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Ajv2020} from 'ajv/dist/2020.js'
import {Ajv} from 'ajv'
import {schemaDocument, documentValidator, isAdditiveSchemaExtension, requiredSchemaKeys} from '../utils/schema-document.ts'
import {envelopeSchema} from '../utils/json-schema.ts'
import type {Schema} from '../runtime/linking/contract.ts'
import type {Value} from '../runtime/memory/value.ts'

test('schema documents have isolated references and strict validation without coercion', () => {
  const schema = {type: 'object', $defs: {value: {type: 'integer', minimum: 2}},
    properties: {value: {$ref: '#/$defs/value'}}, required: ['value'], additionalProperties: false}
  const document = JSON.stringify(schema), check = documentValidator(document)
  assert.equal(check({value: 2}), null)
  assert.match(check({value: '2'})!, /integer/)
  assert.equal(documentValidator(document), check, 'Repeated selection reuses the bounded validator cache')
  assert.throws(() => documentValidator(JSON.stringify({$ref: 'https://not-a-provider.invalid/schema'})), /resolve reference/)
  const annotated = JSON.stringify({...schema, 'x-display-order': 1})
  assert.equal(documentValidator(annotated)({value: 2}), null)
  assert.throws(() => documentValidator(annotated, true), /unknown keyword/,
    'A cached foreign schema cannot bypass authored-contract checks')
  assert.equal(documentValidator(document, true)({value: 2}), null)
  assert.equal(documentValidator(annotated)({value: 2}), null)
  assert.throws(() => documentValidator(JSON.stringify({$schema: 'https://unknown.invalid/assertion-vocabulary', type: 'object'})), /Supported schema documents/)
  assert.throws(() => documentValidator(JSON.stringify({type: 'object', required: 'value'})), /schema is invalid/)
  assert.notEqual(documentValidator(JSON.stringify({type: 'number'}))(Infinity), null)
  assert.throws(() => documentValidator(JSON.stringify({$async: true, type: 'object'})), /Asynchronous schema/)
  assert.throws(() => schemaDocument({document: 'true'}), /must be an object/)

  // Registration is local to one validator, even when two documents use the
  // same explicit identity. A later document cannot rewrite an accepted rule.
  const id = 'https://schemas.example/value'
  const integer = documentValidator(JSON.stringify({$id: id, type: 'integer'}))
  const string = documentValidator(JSON.stringify({$id: id, type: 'string'}))
  assert.equal(integer(2), null)
  assert.notEqual(integer('2'), null)
  assert.equal(string('2'), null)
  assert.notEqual(string(2), null)
  const recursive = documentValidator(JSON.stringify({type: 'object', additionalProperties: false,
    properties: {next: {anyOf: [{type: 'null'}, {$ref: '#'}]}}}))
  assert.equal(recursive({next: {next: null}}), null)
  assert.notEqual(recursive({next: {next: 2}}), null)
})

test('schema refusals identify declared operands and choices without disclosing dictionary keys or rejected data', () => {
  const check = documentValidator(JSON.stringify({properties: {decisions: {type: 'array', items: {enum: ['allow', 'deny']}},
    notes: {additionalProperties: {type: 'integer'}}}}))
  const input = {decisions: ['private answer']}
  assert.equal(check(input), 'data/decisions/0 must be one of "allow", "deny"')
  assert.equal(check.read(input).error, check(input))
  assert.equal(check({notes: {'private key': false}}), 'data/notes/* must be integer')
  const alternative = documentValidator('{"anyOf":[{"type":"integer"},{"type":"boolean"}]}')
  assert.equal(alternative('private'), 'data must match a schema in anyOf. data must be integer. data must be boolean')
})

test('a schema reads JSON-text operands without changing valid strings or admitting a partial repair', () => {
  const schema = {type: 'object', additionalProperties: false, required: ['items', 'literal'],
    properties: {literal: {type: ['string', 'number']}, items: {type: 'array', items: {$ref: '#/$defs/item'}}},
    $defs: {item: {type: 'object', required: ['a~/b'], additionalProperties: false, properties: {'a~/b': {type: 'integer'}}}}}
  const read = documentValidator(JSON.stringify(schema))
  const valid = {literal: '42', items: [{'a~/b': 2}, {'a~/b': 3}]}
  assert.equal(read.read(valid).value, valid)
  const proposed = {literal: '42', items: JSON.stringify([{'a~/b': '2'}, {'a~/b': 3}])}
  assert.ok(read(proposed))
  assert.deepEqual(read.read(JSON.stringify(proposed)), {value: valid, error: null})
  for (const items of ['prose []', '[{"a~/b":1,"a~/b":2}]', '[{"a~/b":"2"},{"other":3}]',
    '[{"a~/b":9007199254740993}]', '[{"a~/b":1e999}]', JSON.stringify(JSON.stringify(valid.items))]) {
    const invalid = {...proposed, items}
    const result = read.read(invalid)
    assert.ok(result.error)
    assert.equal(result.value, invalid)
  }
  assert.equal(documentValidator('{}').read('{"slot":2}').value, '{"slot":2}')
  assert.ok(documentValidator('{"enum":["admin"]}').read('"admin"').error)
  const nullable = documentValidator(JSON.stringify({$defs: schema.$defs, anyOf: [{type: 'null'}, schema]}))
  assert.deepEqual(nullable.read(proposed), {value: valid, error: null})
  const alternatives = documentValidator(JSON.stringify({oneOf: ['x', 'y'].map(key => ({
    type: 'object', required: [key], properties: {[key]: {type: 'integer'}},
  }))}))
  assert.ok(alternatives.read({x: '1', y: '2'}).error)
  const fenced = ['```json', '{"slot":2}', '```'].join('\n')
  assert.deepEqual(documentValidator('{"type":"object"}').read(fenced), {value: {slot: 2}, error: null})
})

test('protocol envelopes preserve value constraints, references and literal schema annotations', () => {
  const recursive: Schema = {type: 'object', additionalProperties: false, required: ['value', 'next'],
    properties: {value: {type: 'integer'}, next: {anyOf: [{type: 'null'}, {$ref: '#'}]}}}
  const cases: readonly {schema: Schema; valid: Value; invalid: Value}[] = [
    {schema: {type: 'integer', minimum: 0}, valid: 4, invalid: -1},
    {schema: {type: 'null'}, valid: null, invalid: 'null'},
    {schema: {type: 'array', items: {type: 'integer'}}, valid: [1, 2], invalid: [1, 'two']},
    {schema: {type: 'object', properties: {optional: {type: 'string'}}, additionalProperties: false}, valid: {}, invalid: {optional: 1}},
    {schema: {$defs: {number: {type: 'integer', minimum: 3}}, $ref: '#/$defs/number'}, valid: 3, invalid: 2},
    {schema: recursive, valid: {value: 1, next: {value: 2, next: null}}, invalid: {value: 1, next: {result: {value: 2, next: null}}}},
    {schema: {type: 'object', const: {$ref: '#/literal'}, default: {$ref: '#/literal'}}, valid: {$ref: '#/literal'}, invalid: {$ref: '#/properties/result/literal'}},
    {schema: {$schema: 'http://json-schema.org/draft-07/schema#', type: 'object',
      definitions: {value: {properties: {text: {type: 'string', minLength: 2}}, required: ['text']}},
      allOf: [{dependencies: {flag: {$ref: '#/definitions/value'}, text: ['flag']}}]},
      valid: {flag: true, text: 'valid'}, invalid: {flag: true, text: 'x'}},
    {schema: {$schema: 'http://json-schema.org/draft-07/schema#', type: 'array', definitions: {value: {type: 'string', minLength: 2}},
      items: [{type: 'boolean'}], additionalItems: {$ref: '#/definitions/value'}}, valid: [true, 'valid'], invalid: [true, 2]},
  ]
  for (const property of ['input', 'result', 'a~/b']) for (const declared of [false, true]) for (const {schema, valid, invalid} of cases) {
    const original = {...schema, ...(declared ? {$id: 'https://schemas.example/business'} : {})}
    const bytes = JSON.stringify(original)
    // This witness checks schema relocation against a provider-side validator.
    // Register the original resource first: Ajv otherwise recurses indefinitely
    // when a nested $id resource consists only of a $ref and definitions.
    const ajv = schema.$schema === 'http://json-schema.org/draft-07/schema#'
      ? new Ajv({strict: false}) : new Ajv2020({strict: false})
    const direct = ajv.compile(original), wire = ajv.compile(envelopeSchema(original, property))
    assert.equal(JSON.stringify(original), bytes)
    assert.equal(direct(valid), true)
    assert.equal(wire({[property]: valid}), true)
    assert.equal(direct(invalid), false)
    assert.equal(wire({[property]: invalid}), false)
    assert.equal(wire({}), false)
    assert.equal(wire({[property]: valid, extra: 1}), false)
  }
})

test('additive schema extension permits sound evolution while rejecting widening or breaking changes', () => {
  const closed = (properties: Record<string, Value>, required = ['a']) => ({
    type: 'object', additionalProperties: false, required, properties,
  })
  const intCount = {type: 'integer', minimum: 0}
  const typedOpen = (properties: Record<string, Value>) => ({
    type: 'object', additionalProperties: intCount, required: ['inputTokens', 'totalTokens'], properties,
  })

  // Description edits and adding optional properties to closed objects are sound.
  assert.equal(isAdditiveSchemaExtension(
    closed({a: {type: 'string', description: 'old'}}),
    closed({a: {type: 'string', description: 'new'}, b: {type: 'integer'}}),
  ), true)
  // Adding a required property, removing a property, or changing a scalar type is rejected.
  assert.equal(isAdditiveSchemaExtension(
    closed({a: {type: 'string'}}),
    closed({a: {type: 'string'}, b: {type: 'integer'}}, ['a', 'b']),
  ), false)
  assert.equal(isAdditiveSchemaExtension(
    closed({a: {type: 'string'}, b: {type: 'integer'}}),
    closed({a: {type: 'string'}}),
  ), false)
  assert.equal(isAdditiveSchemaExtension({type: 'integer'}, {type: 'number'}), false)
  // Adding a typed optional property to an untyped open object could reject prior valid values.
  assert.equal(isAdditiveSchemaExtension(
    {type: 'object', required: ['a'], properties: {a: {type: 'string'}}},
    {type: 'object', required: ['a'], properties: {a: {type: 'string'}, b: {type: 'integer'}}},
  ), false)
  // Relaxing a closed object to an explicit typed extension point is backward-compatible,
  // and evolving optional counters on that typed extension point is both backward- and forward-compatible.
  const closedUsage = {anyOf: [{type: 'null'}, {type: 'object', additionalProperties: false, required: ['inputTokens', 'totalTokens'],
    properties: {inputTokens: intCount, totalTokens: intCount, cachedTokens: intCount}}]}
  const openUsageV1 = {anyOf: [{type: 'null'}, typedOpen({inputTokens: intCount, totalTokens: intCount, cachedTokens: intCount})]}
  const openUsageV2 = {anyOf: [{type: 'null'}, typedOpen({inputTokens: intCount, totalTokens: intCount, cachedTokens: intCount, reasoningTokens: intCount})]}
  const invalidUsage = {anyOf: [{type: 'null'}, typedOpen({inputTokens: intCount, totalTokens: intCount, label: {type: 'string'}})]}
  assert.equal(isAdditiveSchemaExtension(closedUsage, openUsageV2), true)
  assert.equal(isAdditiveSchemaExtension(openUsageV2, closedUsage), false)
  assert.equal(isAdditiveSchemaExtension(openUsageV1, openUsageV2), true)
  assert.equal(isAdditiveSchemaExtension(openUsageV2, openUsageV1), true)
  assert.equal(isAdditiveSchemaExtension(invalidUsage, openUsageV1), false)
  // Covariant recursion through array items.
  assert.equal(isAdditiveSchemaExtension(
    {type: 'array', items: closed({a: {type: 'string'}})},
    {type: 'array', items: closed({a: {type: 'string'}, note: {type: 'string'}})},
  ), true)
  // Required envelope helper normalizes key order and rejects empty/invalid lists.
  assert.deepEqual(requiredSchemaKeys({required: ['b', 'a']}), ['a', 'b'])
  assert.equal(requiredSchemaKeys({required: []}), null)
  assert.equal(requiredSchemaKeys({}), null)
})
