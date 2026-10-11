import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ComponentScope} from '../machine/component.ts'
import {TestComponent} from './fixtures/component.ts'

for (const uncertain of [false, true]) test(`component withdrawal joins reentrant release with ${uncertain ? 'uncertain' : 'confirmed'} cleanup`, async () => {
  let releases = 0, reentrant: Promise<void> | undefined
  const failure = new Error('Original cleanup acknowledgement was lost')
  const component = new TestComponent('owned', [], (_, signal) => {
    signal.addEventListener('abort', () => {
      reentrant = scope.reject(component)
      void reentrant.catch(() => {})
    }, {once: true})
    return {value: {}, close: async () => {
      releases++
      if (uncertain && releases === 1) throw failure
    }}
  })
  const scope = new ComponentScope([component])
  await scope.open()
  const withdrawn = scope.reject(component)
  const results = await Promise.allSettled([withdrawn, reentrant!])
  const final = await Promise.allSettled([scope.close()])
  assert.equal(releases, 1, 'An abort listener cannot acquire a second release of the same allocation')
  assert.equal(reentrant, withdrawn, 'Every release joins the same original acknowledgement')
  assert.deepEqual(results, uncertain
    ? [{status: 'rejected', reason: failure}, {status: 'rejected', reason: failure}]
    : [{status: 'fulfilled', value: undefined}, {status: 'fulfilled', value: undefined}])
  assert.equal(final[0]!.status, uncertain ? 'rejected' : 'fulfilled')
  assert.equal(scope.inspect()[0]!.status, uncertain ? 'unknown' : 'failed')
})
