import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Device, type DeviceReference, type DeviceObservation} from '../adapters/audio/device.ts'
import type {MicrophoneSource} from '../adapters/audio/microphone-contract.ts'
import {capture} from './fixtures/audio-capture.ts'

const reference: DeviceReference = {package: 'sensors', id: 'environment', identity: 'remote-node/sensor-1', instance: 'live-1'}
const observed: DeviceObservation = {at: 100, name: 'Environmental sensor', presence: 'present', permission: 'unknown',
  continuity: 'logical-endpoint', detail: 'Supplier observation, no physical continuity attestation'}
class Sensor extends Device {
  readonly interfaces = Object.freeze([{name: 'test.temperature', version: 1}, {name: 'test.humidity', version: 1}])
  constructor(selected = reference, snapshot = observed) {
    super(selected, {kind: 'remote', identity: 'remote-node', description: 'Controlled external node'}, snapshot)
  }
  read() {this.requireAvailable(); return {temperature: 20, humidity: 60}}
}

test('Device preserves observations and fences denied or withdrawn access', () => {
  const device = new Sensor()
  const description = device.describe()
  assert.ok(Object.isFrozen(description.device.observation))
  device.recordObservation({...observed, at: 99, name: 'Renamed sensor'})
  assert.equal(description.device.observation.name, 'Environmental sensor', 'Earlier snapshots are not rewritten')
  assert.equal(device.identity, reference.identity, 'Display changes and a wall-clock correction do not rename access')
  device.recordObservation({...observed, permission: 'denied'})
  assert.throws(() => device.read(), /denied/)
  device.withdraw(101, 'Supplying package was removed')
  assert.equal(device.observation.presence, 'unknown', 'Withdrawal cannot assert destruction or physical disappearance')
  assert.equal(device.matches(reference), false)
  assert.throws(() => device.recordObservation(observed), /cannot be revived/)
  assert.throws(() => device.read(), /unavailable/)
  const replacement = new Sensor({...reference, instance: 'live-2'})
  assert.equal(replacement.identity, device.identity)
  assert.equal(replacement.matches(reference), false)
  assert.deepEqual(replacement.read(), {temperature: 20, humidity: 60})
})

test('family dispatch refuses a non-audio Device and foreign or fabricated references', async () => {
  const device = new Sensor()
  const provider: MicrophoneSource = {id: 'sensors', microphone: () => undefined, discover: async () => ({package: 'sensors', at: 100,
    complete: true, refresh: 'explicit', devices: [device.describe()], detail: 'Controlled inventory'})}
  for (const selected of [reference, {...reference, package: 'another'}, {...reference, instance: 'fabricated'}]) {
    const {outcome} = await capture(provider, {device: selected, samples: 320})
    assert.equal(outcome?.status, 'failed')
    assert.match(JSON.stringify(outcome?.value), /not-started/)
  }
  assert.throws(() => new Sensor({...reference, instance: ''}), /Invalid device instance/)
  assert.throws(() => new Sensor(reference, {...observed, at: -1}), /Invalid device observation/)
})
