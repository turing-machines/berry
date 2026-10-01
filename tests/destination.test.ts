import {test} from 'node:test'
import assert from 'node:assert/strict'
import {encodeDestination, parseDestination, validateDestination} from '../clients/shared/destination.ts'

const machineId = 'machine-01'

test('destination links round trip exact instances and preserve placement', () => {
  const value = {kind: 'instance' as const, machineId, generation: 7, instanceId: 'machine-01/execution/12', presentation: 'window' as const}
  const encoded = encodeDestination(value)
  assert.deepEqual(parseDestination(encoded), value)
  assert.match(encoded, /^berry:\/\/open\/instance\//)
})

test('agent links distinguish opening an existing instance from creating another', () => {
  const open = {kind: 'agent' as const, machineId, selectionId: 'installation:plate', action: 'open' as const}
  const fresh = {kind: 'agent' as const, machineId, selectionId: 'installation:plate', action: 'new' as const}
  assert.deepEqual(parseDestination(encodeDestination(open)), open)
  assert.deepEqual(parseDestination(encodeDestination(fresh)), fresh)
  assert.deepEqual(parseDestination(encodeDestination(fresh, {origin: 'https://berry.example'})), fresh)
})

test('prepared links retain the exact root and export', () => {
  const value = {kind: 'prepared' as const, machineId, root: `sha256:${'a'.repeat(64)}`, entry: 'main'}
  assert.deepEqual(parseDestination(encodeDestination(value)), value)
})

test('destination validation rejects unsafe or incomplete links', () => {
  assert.throws(() => validateDestination({kind: 'instance', machineId, instanceId: '../other'}), /Invalid destination instance/)
  assert.throws(() => parseDestination('berry://open/agent/id?machine=machine-01'), /Invalid destination action/)
  assert.throws(() => parseDestination('https://other.example/open/instance/id?machine=machine-01', {origin: 'https://berry.example'}), /not trusted/)
  assert.throws(() => parseDestination('berry://open/prepared/root?machine=machine-01&entry=main'), /Prepared destination is incomplete/)
})
