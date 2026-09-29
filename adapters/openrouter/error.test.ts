import {test} from 'node:test'
import assert from 'node:assert/strict'
import {requestError} from './error.ts'

test('provider request diagnostics retain only recognized causes, never raw external content', () => {
  for (const [message, expected] of [
    ['Assistant tool call function.arguments must be valid JSON.', /previous assistant tool call/],
    ['Request could not be processed', /without a more specific diagnostic/],
  ] as const) {
    const error = requestError('OpenRouter', 400, {message:'Provider returned error',metadata:{
      raw:JSON.stringify({error:{message,secret:'private input'}})},user_id:'private identifier'})
    assert.match(error.error.message, expected)
    assert.equal(error.error.retryable, false)
    assert.equal(JSON.stringify(error).includes('private'), false)
  }
  assert.equal(requestError('OpenRouter', 400, {message:'secret fixture-key'}).error.message, 'OpenRouter request failed with HTTP 400')
  assert.equal(requestError('OpenRouter', 429, {},new Headers({'retry-after':'2'})).error.retry_after_ms, 2000)
  assert.equal(requestError('OpenRouter', 429, {}).error.retryable, true)
})
