import {test} from 'node:test'
import assert from 'node:assert/strict'
import {destination, destinationURL, parseDestination} from '../clients/shared/destination.ts'

test('native and web links retain exact identity and never admit commands or ambiguous fields', () => {
  for (const kind of ['thread', 'agent', 'execution'] as const) {
    const value = {kind, machineId: 'machine', generation: 7, id: 'machine/execution/8'}
    assert.deepEqual(parseDestination(destinationURL(value)), value)
    assert.deepEqual(parseDestination(destinationURL(value, 'https://client.example'), 'https://client.example'), value)
    for (const suffix of ['&token=secret', '&generation=8', '&action=new', '#fragment']) {
      assert.throws(() => parseDestination(destinationURL(value) + suffix))
    }
    assert.throws(() => parseDestination(destinationURL(value, 'https://attacker.example'), 'https://client.example'))
  }
  for (const value of [null, [], {kind: 'prepared'}, {kind: 'thread', machineId: 'm', generation: -1, id: 'i'}]) assert.throws(() => destination(value))
  assert.throws(() => parseDestination('berry://user:password@open/thread?machine=m&generation=0&id=i'))
})
