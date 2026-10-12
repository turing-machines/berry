import {test} from 'node:test'
import assert from 'node:assert/strict'
import {unexpectedConversationDiagnostics} from '../evals/scenarios/desktop.ts'

test('desktop restart grading distinguishes owned shutdown polling from runtime or unrelated failures', () => {
  const request = {type: 'requestfailed', at: 110, method: 'GET', url: 'http://127.0.0.1:1234/machine', error: 'net::ERR_CONNECTION_REFUSED'}
  const console = {type: 'error', at: 111, url: request.url, message: 'Failed to load resource: net::ERR_CONNECTION_REFUSED'}
  const closure = {at: 100, end: 120, machineUrl: 'http://127.0.0.1:1234'}
  const original = structuredClone([request, console])
  assert.deepEqual(unexpectedConversationDiagnostics(original, [closure]), [])
  assert.deepEqual(original, [request, console], 'Original shutdown evidence is not discarded or rewritten')
  const failures = [
    {...request, at: 99}, {...request, at: 121}, {...request, method: 'POST'},
    {...request, url: 'http://127.0.0.1:1235/machine'}, {...request, error: 'net::ERR_FAILED'},
    {...console, at: 99}, {...console, at: 121}, {...console, at: 500}, {...console, url: 'http://127.0.0.1:1235/machine'},
    {...console, message: 'Application error'}, {type: 'pageerror', at: 110, message: 'Application error'},
  ]
  assert.deepEqual(unexpectedConversationDiagnostics([request, console, ...failures], [closure]), failures)
  assert.deepEqual(unexpectedConversationDiagnostics([request, console], []), [request, console])
  assert.deepEqual(unexpectedConversationDiagnostics([console], [closure]), [console], 'A console message needs its exact failed GET witness')
  assert.deepEqual(unexpectedConversationDiagnostics([request, console], [{at: 100, end: 120}]), [request, console])
})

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

test('an explicit connection switch qualifies only cancelled reads of its original machine during that switch', () => {
  const transition = {kind: 'disconnect' as const, at: 100, end: 120, machineUrl: 'http://127.0.0.1:1234'}
  const cancelled = {type: 'requestfailed', method: 'GET', url: transition.machineUrl + '/resources/ui', at: 110, error: 'net::ERR_ABORTED'}
  const failures = [{...cancelled, method: 'POST'}, {...cancelled, at: 121}, {...cancelled, url: 'http://127.0.0.1:5678/resources/ui'}]
  assert.deepEqual(unexpectedConversationDiagnostics([cancelled, ...failures], [transition]), failures)
  assert.deepEqual(unexpectedConversationDiagnostics([cancelled], [{at: 100, end: 120, machineUrl: transition.machineUrl}]), [cancelled])
  assert.deepEqual(unexpectedConversationDiagnostics([cancelled], []), [cancelled])
  const unpaired = {type: 'error', at: 110, url: cancelled.url, message: 'Failed to load resource: net::ERR_CONNECTION_REFUSED'}
  assert.deepEqual(unexpectedConversationDiagnostics([cancelled, unpaired], [transition]), [unpaired])
})

test('agent selection qualifies only obsolete machine reads during its recorded action', () => {
  const selection = {kind: 'selection' as const, at: 100, end: 120, machineUrl: 'http://127.0.0.1:1234'}
  const cancelled = {type: 'requestfailed', method: 'GET', url: selection.machineUrl + '/machine', at: 110, error: 'net::ERR_ABORTED'}
  const instances = {...cancelled, url: selection.machineUrl + '/instances?after=0&limit=128'}
  const failures = [{...cancelled, method: 'POST'}, {...cancelled, at: 121}, {...cancelled, url: selection.machineUrl + '/calls'},
    {...cancelled, url: 'http://127.0.0.1:5678/machine'}, {...cancelled, error: 'net::ERR_CONNECTION_RESET'}]
  assert.deepEqual(unexpectedConversationDiagnostics([cancelled, instances, ...failures], [selection]), failures)
  assert.deepEqual(unexpectedConversationDiagnostics([cancelled, instances], []), [cancelled, instances])
})
