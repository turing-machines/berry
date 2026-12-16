import assert from 'node:assert/strict'
import {test} from 'node:test'
import {A2UI, formsCatalog} from './protocol.ts'

test('a snapshot returns the immutable surface its catalog validated even if the live surface changes', () => {
  const protocol = new A2UI([{...formsCatalog, validate(surface) {
    assert.ok(Object.isFrozen(surface) && Object.isFrozen(surface.components) && Object.isFrozen(surface.data))
    protocol.apply({version: 'v0.9.1', deleteSurface: {surfaceId: surface.surfaceId}})
  }}])
  protocol.apply({version: 'v0.9.1', createSurface: {surfaceId: 'notes', catalogId: formsCatalog.id}})

  assert.equal(protocol.snapshot().surfaceId, 'notes')
  assert.throws(() => protocol.snapshot(), /no live surface/)
})
