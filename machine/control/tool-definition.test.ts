import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateDefinition, validateInput, validateOutput, type ToolDefinition } from './tool-definition.ts'

test('schema defaults are independent and unsupported keywords fail at binding admission', () => {
  const definition: ToolDefinition = { name: 'number-output', description: 'Optional text to number', output: { type: 'integer' } }
  validateDefinition(definition)
  validateInput(definition, undefined)
  validateInput(definition, '')
  validateOutput(definition, 3)
  assert.throws(() => validateInput(definition, null))
  assert.throws(() => validateOutput(definition, '3'))
  for (const schema of [{ type: 'string', pattern: '.' }, { type: 'array' }, { type: 'object', required: null }, null]) {
    assert.throws(() => validateDefinition({ name: 'bad', description: 'Invalid schema', input: schema } as ToolDefinition))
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
