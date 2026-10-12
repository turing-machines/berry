import {test} from 'node:test'
import assert from 'node:assert/strict'
import {HostComponents} from '../composition/components.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestComponent} from './fixtures/component.ts'

test('machine binding captures its permission ceiling before opening the host', async t => {
  const host = new HostComponents(undefined, undefined, {packages: [], capabilities: []})
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  const grants: string[] = []
  const binding = host.bind(machine, grants, {version: 'test', entries: () => []})
  grants.push("machine.state.read")
  await binding
  assert.deepEqual(await host.permissions(machine), [], 'Mutation after invocation cannot add a saved host grant')
})

for (const boundary of ['constructor', 'bind'] as const) test(`${boundary} captures the machine package selection before construction`, async t => {
  let starts = 0
  const component = new TestComponent('original', [], () => {starts++; return {value: {}}})
  const request = {package: 'original@1', enabled: true}
  const configuration = {packages: [request], capabilities: []}
  const host = new HostComponents(undefined, undefined, boundary === 'constructor' ? configuration : {packages: []}, [{component, targets: []}])
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  let binding: Promise<unknown>
  if (boundary === 'constructor') {
    request.enabled = false
    binding = host.bind(machine, [], {version: 'test', entries: () => []})
  } else {
    binding = host.bind(machine, [], {version: 'test', entries: () => []}, configuration)
    request.enabled = false
  }
  await binding
  assert.equal(starts, 1, 'The admitted package choice is a value, not a mutable caller-owned object')
  const selected = await machine.state!.get('machine.components', 'original')
  assert.equal((selected.value as {enabled: boolean}).enabled, true)
})
