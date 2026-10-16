import {test} from 'node:test'
import assert from 'node:assert/strict'
import {schemaDocument, documentValidator} from '../machine/control/schema-document.ts'
import {validateDefinition, validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {address, encode} from '../machine/memory/value.ts'
import {references} from '../machine/memory/memory.ts'
import {toolSchema} from '../adapters/models/format.ts'
import {objectToolCodec} from '../adapters/models/dialect.ts'

test('foreign schemas retain their own references and original validation without becoming Content edges', () => {
  const original = {type: 'object', $defs: {value: {type: 'integer', minimum: 2}},
    properties: {value: {$ref: '#/$defs/value'}}, required: ['value'], additionalProperties: false}
  const definition: ToolDefinition = {name: 'provider', description: 'Original schema', input: {type: 'object', document: encode(original)}}
  validateDefinition(definition)
  assert.deepEqual(toolSchema(definition), original)
  assert.deepEqual(references(definition), [])
  assert.doesNotThrow(() => validateInput(definition, {value: 2}))
  assert.throws(() => validateInput(definition, {value: '2'}), /integer/)
  assert.throws(() => validateInput(definition, {value: 1}), />= 2/)
  assert.throws(() => validateInput(definition, {value: 2, extra: true}), /additional/)
  assert.equal(documentValidator(encode(original)), documentValidator(encode(original)), 'Repeated selection reuses the bounded validator cache')
  assert.throws(() => documentValidator(encode({$ref: 'https://not-a-provider.invalid/schema'})), /resolve reference/)
  const annotated = {type: 'object', properties: {value: {type: 'integer', minimum: 2, 'x-display-order': 1}}, required: ['value'], additionalProperties: false}
  const check = documentValidator(encode(annotated))
  assert.equal(check({value: 2}), null)
  assert.match(check({value: '2'})!, /integer/)
  assert.match(check({value: 1})!, />= 2/)
  assert.match(check({value: 2, extra: true})!, /additional/)
  assert.throws(() => documentValidator(encode({$schema: 'https://unknown.invalid/assertion-vocabulary', type: 'object'})), /Supported schema documents/)
  assert.throws(() => documentValidator(encode({type: 'object', required: 'value'})), /schema is invalid/)
  assert.notEqual(documentValidator(encode({type: 'number'}))(Infinity), null)
  assert.throws(() => documentValidator(encode({$async: true, type: 'object', required: ['value']})), /Asynchronous schema/)
  assert.throws(() => schemaDocument({document: 'true'}), /must be an object/)
})

test('provider envelopes rebase anonymous schema pointers and preserve instance data and explicit resource IDs', () => {
  for (const declared of [false, true]) {
    const original = {type: 'object', ...(declared ? {$id: 'https://schemas.example/business'} : {}),
      $defs: {value: {type: 'string', minLength: 2}}, allOf: [{properties: {text: {$ref: '#/$defs/value'}}}],
      properties: {text: {type: 'string'}, literal: {const: {$ref: '#/untouched-data'}}}, required: ['text'], additionalProperties: false}
    const before = address(original), codec = objectToolCodec(original as any)
    assert.equal(address(original), before)
    const check = documentValidator(encode(codec.schema))
    const args = {text: 'valid', literal: {$ref: '#/untouched-data'}}
    assert.equal(check({input: args}), null)
    assert.deepEqual(codec.decode({input: args}), args)
    assert.match(check({input: {text: 'x'}})!, /fewer than 2/)
    assert.throws(() => codec.decode({input: args, other: true}), /without additional/)
  }
})

test('one bounded foreign schema cache remains correct after its working set exceeds capacity', () => {
  const original = encode({type: 'integer', minimum: 1, description: 'Working set original'})
  const first = documentValidator(original)
  for (let i = 0; i < 140; i++) {
    const document = encode({type: 'integer', minimum: i, description: 'Working set ' + i})
    const check = documentValidator(document)
    assert.equal(check(i), null)
    assert.notEqual(check(i - 1), null)
    assert.equal(documentValidator(document), check)
  }
  const restored = documentValidator(original)
  assert.notEqual(restored, first, 'The old entry was evicted instead of escaping the shared capacity')
  assert.equal(restored(1), null); assert.notEqual(restored(0), null)
})

test('an accepted definition is remembered by its exact canonical content only', () => {
  const valid: ToolDefinition = {name: 'remembered', description: 'Accepted once', input: {type: 'object', properties: {value: {type: 'integer'}}}}
  validateDefinition(valid)
  validateDefinition({...valid})
  assert.throws(() => validateDefinition({...valid, input: {type: 'object', properties: {value: {type: 'integer', unknown: true}}}} as unknown as ToolDefinition))
  assert.throws(() => validateDefinition({...valid, extra: 'field'} as unknown as ToolDefinition), /Unsupported tool definition field/)
})
