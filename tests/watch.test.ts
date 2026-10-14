import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {watch} from '../server/watch.ts'

test('a busy watch source cannot accumulate reads on an unchanged source; cancellation joins both', {timeout: 5000}, async () => {
  let quietReads = 0, quietClosed = false, busyClosed = false
  const stop = new AbortController()
  const sources = new Map<string, (signal: AbortSignal) => AsyncIterable<unknown>>([
    ['quiet', async function* (signal) {
      try {quietReads++; await delay(60000, undefined, {signal}); yield 'unreachable'}
      finally {quietClosed = true}
    }],
    ['busy', async function* () {
      try {for (let i = 0; ; i++) yield i} finally {busyClosed = true}
    }],
  ])
  let count = 0
  for await (const item of watch(sources, stop.signal)) {
    assert.equal(item.name, 'busy'); assert.equal(item.value, count++)
    if (count === 1000) break
  }
  assert.equal(quietReads, 1)
  assert.equal(quietClosed, true); assert.equal(busyClosed, true)
})

test('a source failure leaves an independent reader active until its original cancellation', {timeout: 5000}, async () => {
  let closed = false
  const failure = new Error('controlled source failure')
  const sources = new Map<string, (signal: AbortSignal) => AsyncIterable<unknown>>([
    ['waiting', async function* (signal) {
      try {await delay(60000, undefined, {signal}); yield 'unreachable'} finally {closed = true}
    }],
    ['failed', async function* () {throw failure}],
  ])
  const stream = watch(sources, new AbortController().signal)
  assert.deepEqual((await stream.next()).value, {name: 'failed', failure})
  assert.equal(closed, false)
  await stream.return(undefined)
  assert.equal(closed, true)
})
