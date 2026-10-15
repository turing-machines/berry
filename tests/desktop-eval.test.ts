import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Observation} from '../evals/observation.ts'
import {setTimeout as delay} from 'node:timers/promises'

test('usage polling resumes after a failed read and stopping during an outstanding read prevents rearming', async () => {
  let attempts = 0, successes = 0
  const errors: unknown[] = []
  let release!: () => void, entered!: () => void
  const blocked = new Promise<void>(resolve => {release = resolve})
  const observed = new Promise<void>(resolve => {entered = resolve})
  const observer = new Observation(async () => {
    attempts++
    if (attempts === 1) throw new Error('Controlled transient transport failure')
    if (attempts === 3) {entered(); await blocked}
    successes++
  }, error => errors.push(error), 10)
  try {
    await observer.start()
    await Promise.race([observed, delay(2000).then(() => {throw new Error('Polling never recovered')})])
    assert.equal(errors.length, 1)
    assert.equal(successes, 1)
    const stopped = observer.close()
    release(); await stopped; await delay(40)
    assert.equal(attempts, 3)
    assert.equal(successes, 2)
  } finally {release(); await observer.close()}
})
