import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Device, type DeviceReference, type DeviceObservation, type DeviceDiscovery} from '../machine/device.ts'
import {AudioCaptureTool} from '../machine/audio.ts'
import {Resource} from '../machine/resource.ts'

const reference: DeviceReference = {component: 'sensors', id: 'environment', identity: 'remote-node/sensor-1', instance: 'live-1'}
const observed: DeviceObservation = {at: 100, name: 'Environmental sensor', presence: 'present', permission: 'unknown',
  continuity: 'logical-endpoint', detail: 'Supplier observation, no physical continuity attestation'}
class Sensor extends Device {
  readonly interfaces = Object.freeze([{name: 'test.temperature', version: 1}, {name: 'test.humidity', version: 1}])
  constructor(selected = reference, snapshot = observed) {
    super(selected, {kind: 'remote', identity: 'remote-node', description: 'Controlled external node'}, snapshot)
  }
  read() {this.requireAvailable(); return {temperature: 20, humidity: 60}}
}

test('Device owns scoped observation and access lifetime without inheriting an audio operation', async () => {
  const device = new Sensor()
  assert.ok(device instanceof Resource)
  assert.equal('capture' in device, false)
  assert.equal('start' in device, false)
  assert.equal('execute' in device, false)
  assert.equal('close' in device, false)
  assert.deepEqual(device.read(), {temperature: 20, humidity: 60})
  const description = device.description
  assert.ok(Object.isFrozen(description.device.observation))
  device.recordObservation({...observed, at: 99, name: 'Renamed sensor'})
  assert.equal(description.device.observation.name, 'Environmental sensor', 'Earlier snapshots are not rewritten')
  assert.equal(device.identity, reference.identity, 'Display changes and a wall-clock correction do not rename access')
  device.recordObservation({...observed, permission: 'denied'})
  assert.throws(() => device.read(), /denied/)
  device.withdraw(101, 'Supplying component was removed')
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
  const provider: DeviceDiscovery = {id: 'sensors', devices: [device], discover: async () => ({component: 'sensors', at: 100,
    complete: true, refresh: 'explicit', devices: [device.description], detail: 'Controlled inventory'})}
  const tool = new AudioCaptureTool(provider)
  for (const selected of [reference, {...reference, component: 'another'}, {...reference, instance: 'fabricated'}]) {
    const outcome = await tool.execute({device: selected, samples: 320}, {id: 'call', signal: AbortSignal.timeout(1000)})
    assert.equal(outcome.isError, true)
    assert.match(JSON.stringify(outcome.content), /not-started/)
  }
  assert.throws(() => new Sensor({...reference, instance: ''}), /Invalid device reference/)
  assert.throws(() => new Sensor(reference, {...observed, at: NaN}), /Invalid device observation/)
})

test('resource provenance and local identity cannot diverge from the original device reference', () => {
  const device = new Sensor()
  assert.equal(Reflect.set(device, 'component', 'another-supplier'), false)
  assert.equal(Reflect.set(device, 'id', 'another-sensor'), false)
  assert.equal(device.matches(reference), true)
  assert.equal(device.description.component, reference.component)
  assert.equal(device.description.id, reference.id)
})
