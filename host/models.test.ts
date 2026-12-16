import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolveModel, type ModelCandidate} from './models.ts'
import {Content} from '../runtime/memory/content.ts'
import type {Value} from '../runtime/memory/value.ts'

test('model selection is exact and never guesses an account or falls back from an unavailable choice', () => {
  const model = (provider: string, name: string, id: string): ModelCandidate => ({kind: 'generation', provider, model: name, id})
  const first = model('first', 'large', 'first-key'), second = model('second', 'large', 'second-key')
  const resolve = (requirement: Value, supplied: readonly ModelCandidate[] = [first, second], selected?: string) =>
    resolveModel(new Content(requirement, 4096), supplied, selected).id
  assert.equal(resolve({kind: 'generation'}, [first, second], second.id), 'second-key')
  assert.equal(resolve({kind: 'generation', provider: 'first', model: 'large'}, [first, second], second.id), 'first-key')
  for (const supplied of [[first], [first, second], []]) assert.throws(() => resolve({kind: 'generation'}, supplied), /unavailable/)
  assert.throws(() => resolve({kind: 'generation'}, [first], 'removed-key'), /unavailable/)
  assert.throws(() => resolve({kind: 'generation', provider: 'removed', model: 'large'}, [first], 'first-key'), /unavailable/)
  assert.throws(() => resolve({kind: 'generation', provider: 'first', model: 'large'},
    [first, model('first', 'large', 'another-key')], 'first-key'), /Ambiguous/)
  assert.throws(() => resolve({kind: 'generation'}, [first, {...second, id: first.id}], 'first-key'), /duplicate/)
  for (const value of [{kind: 'generation', model: 'large'}, {kind: 'generation', provider: 'first'},
    {kind: 'generation', provider: '', model: 'large'}, {kind: 'generation', select: {}}, {operation: 'generation'}]) {
    assert.throws(() => resolve(value), /Invalid model requirement/)
  }
})
