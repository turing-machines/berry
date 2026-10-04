import {test} from 'node:test'
import assert from 'node:assert/strict'
import OpenAI from 'openai'
import {generationError, requestError, responseError} from './error.ts'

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

test('SDK API identity and response codes survive normalization without raw messages', () => {
  const headers = new Headers({'retry-after': '3'})
  for (const code of [502, '502', 'server_error', 401]) {
    const payload = {code, message: 'secret credentials and private input'}
    const error = new OpenAI.APIError(undefined, payload, undefined, headers)
    assert.equal(error.name, 'Error', 'The SDK does not identify APIError through its public name')
    const normalized = generationError(error, 0)!
    assert.ok(normalized)
    assert.deepEqual(normalized, responseError(payload, headers, 0))
    assert.equal(normalized.error.retryable, code !== 401)
    assert.equal(normalized.error.retry_after_ms, 3000)
    assert.equal(JSON.stringify(normalized).includes('secret'), false)
  }
  assert.equal(generationError(new Error('server_error'), 0), undefined, 'Arbitrary exception text does not establish an API failure')
  assert.equal(responseError({code: 'unrecognized', message: 'server_error'}), undefined)
  assert.equal(responseError({code: 200}), undefined)
})
