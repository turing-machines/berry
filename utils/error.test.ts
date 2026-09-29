import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorDiagnostic } from './error.ts'

test('exception diagnostics bound messages and causes without enumerating thrown objects', () => {
  const circular = new Error('x'.repeat(10_000))
  circular.cause = circular
  const result = errorDiagnostic(circular)
  assert.equal(result.message.length, 2048)
  assert.equal(result.cause!.message, 'Circular cause omitted')
  let chain = new Error('root')
  for (let i = 0; i < 100; i++) chain = new Error('wrapped', { cause: chain })
  assert.ok(JSON.stringify(errorDiagnostic(chain)).length < 500)
  assert.deepEqual(errorDiagnostic({ password: 'secret' }), { name: 'ThrownValue', message: 'Thrown non-Error value (object)' })
  assert.deepEqual(errorDiagnostic('text failure'), { name: 'ThrownValue', message: 'text failure' })
  assert.doesNotThrow(() => errorDiagnostic(Object.defineProperty(new Error(), 'message', { get() { throw Error('broken getter') } })))
  const proxy = Proxy.revocable(new Error(), {})
  proxy.revoke()
  assert.doesNotThrow(() => errorDiagnostic(proxy.proxy))
})
