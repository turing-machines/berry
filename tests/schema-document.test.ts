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
  assert.throws(() => documentValidator(encode({type: 'object', vendorValidation: true})), /unknown keyword/)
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
