import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorDiagnostic, errorText } from './error.ts'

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

test('one diagnostic preserves bounded aggregate causes and codes at string boundaries', () => {
  const disk = Object.assign(new Error('Write failed'), {code: 'ENOSPC', password: 'private-payload'})
  const error = new AggregateError([new Error('Owner stopped', {cause: disk})], 'Cleanup failed')
  assert.deepEqual(errorDiagnostic(error).errors?.[0]?.cause, {name: 'Error', message: 'Write failed', code: 'ENOSPC'})
  assert.match(errorText(error), /AggregateError: Cleanup failed \[Error: Owner stopped; caused by Error: Write failed \(ENOSPC\)\]/)
  assert.ok(!errorText(error).includes('private-payload'))
  const disposal = new SuppressedError(new Error('Close failed'), disk, 'Disposal failed')
  assert.deepEqual(errorDiagnostic(disposal).errors?.map(error => error.message), ['Write failed', 'Close failed'])
  const circular = new AggregateError([], 'Loop')
  circular.errors.push(circular)
  assert.match(errorText(circular), /Circular cause omitted/)
  const tree = (depth: number): Error => depth ? new AggregateError(Array.from({length: 20}, () => tree(depth - 1)), 'branch') : new Error('x'.repeat(10000))
  assert.ok(errorText(tree(3)).length < 100000, 'Depth, breadth and total diagnostic traversal are bounded')
})
