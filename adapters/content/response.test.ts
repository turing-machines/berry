import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readResponseMessage} from './response.ts'

test('response values require a recognized message type and role', () => {
  const response = {type: 'response.completed', response: {id: 'answer', content: 'Done'}}
  assert.deepEqual(readResponseMessage(response), response)
  for (const value of [
    {type: ['response.delta'], response: {id: 'answer', content: 42}},
    {...response, type: {toString: null}},
    {...response, response: {...response.response, role: ['user']}},
    {...response, response: {...response.response, role: {toString: null}}},
  ]) assert.equal(readResponseMessage(value), undefined)
})
