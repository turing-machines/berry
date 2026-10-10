import {test} from 'node:test'
import assert from 'node:assert/strict'
import {HostComponents} from '../composition/components.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestComponent} from './fixtures/component.ts'

for (const opened of [false, true]) test(`immediate release withdraws a binding with host already open: ${opened}`, async t => {
  let bindings = 0
  const supplier = new TestComponent('supplier', [], () => ({value: {
    bind: async () => {bindings++; return {value: {bindings: []}}},
  }}))
  const host = new HostComponents(undefined, undefined, {packages: [{package: 'supplier@1'}]}, [{component: supplier, targets: []}])
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  if (opened) await host.open()
  const binding = host.bind(machine, [], {version: 'test', entries: () => []})
  const outcome = binding.then(() => 'published', () => 'withdrawn')
  await host.release(machine)
  assert.equal(await outcome, 'withdrawn', 'Invoking bind already owns the attachment before its first continuation')
  assert.equal(bindings, 0, 'A withdrawn attachment must not open its supplier binding')
  assert.throws(() => host.channels(machine), /unavailable/)
  await host.bind(machine, [], {version: 'test', entries: () => []})
  assert.equal(bindings, 1, 'A new explicit binding is admitted after confirmed release')
})
