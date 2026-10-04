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
