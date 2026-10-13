import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Host} from '../composition/host.ts'
import {agentId} from '../machine/agents.ts'
import {address} from '../machine/memory/value.ts'
import {agentPermissionsFixture, initialPermissions, permittedTools} from './fixtures/agent-permissions.ts'

test('retained name grants keep catalog presentation without acquiring executable bindings', async t => {
  const f = await agentPermissionsFixture(undefined, undefined, undefined, undefined, 1)
  t.after(() => f.close())
  const callback = 'machine.ui.update'
  const installed = f.machine.installations.find(item => item.root === f.root)!.installation
  assert.ok(installed.permissions.includes(callback))
  assert.ok(!installed.bindings.some(target => target.id === callback))
  const settings = await f.agents.settings(f.id)
  const choice = settings.choices.find(item => item.id === callback)!
  assert.deepEqual(choice.presentation, {category: 'internal', group: 'machine.ui', kind: 'tool'})
  assert.equal(choice.available, false)
  assert.equal(choice.selected, undefined)
  assert.equal(choice.applied, undefined)
  assert.deepEqual(settings.permissions, installed.permissions)
  assert.equal(f.requests.length, 0)
  assert.deepEqual(f.effects, [])
})

test('one agent selection governs existing and future instances, independent agents and immutable accepted history', async t => {
  const f = await agentPermissionsFixture()
  const host = new Host(f.machine, {limits: f.limits, token: 'agent-wide-permissions-controlled-owner-token'}, f.clock)
  t.after(async () => {await host.close(); await f.close()})
  const builder = agentId('builder', 'builder')
  const earlier = await f.agents.start(builder, undefined, 'earlier-instance')
  await f.machine.selectInstallation('independent', 0, f.root)
  const independent = await f.agents.start(agentId('independent', 'builder'), undefined, 'independent-instance')
  await host.listen()
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 400; i++) {if (await check()) return; await delay(5)}
    assert.fail('Agent access did not converge')
  }
  await until(async () => [f.id, earlier, independent].every(id => f.machine.inspect(id).status === 'idle'))
  const accepted = [f.id, earlier, independent].map(id => ({id, permissions: address(f.machine.inspect(id).permissions), calls: address(f.machine.inspect(id).calls)}))
  const before = await f.agents.settings(earlier)
  const granted = await f.agents.configure(earlier, before.version, permittedTools)
  await until(async () => (await f.agents.settings(f.id)).status === 'applied')
  assert.equal(granted.version, (await f.agents.settings(f.id)).version)
  assert.deepEqual((await f.agents.settings(f.id)).permissions, [...permittedTools].sort())
  assert.deepEqual((await f.agents.settings(independent)).permissions, [...initialPermissions].sort())
  const future = await f.agents.start(builder, undefined, 'future-instance')
  assert.ok(f.machine.inspect(future).permissions.includes('higgsfield.mcp'))
  await until(async () => f.machine.inspect(future).status === 'idle')
  const revoked = await f.agents.configure(future, granted.version, initialPermissions)
  await until(async () => (await f.agents.settings(f.id)).status === 'applied' && (await f.agents.settings(earlier)).status === 'applied')
  for (const id of [f.id, earlier, future]) {
    const current = await f.agents.settings(id)
    assert.equal(current.version, revoked.version)
    assert.deepEqual(current.permissions, [...initialPermissions].sort())
    assert.ok(!f.machine.inspect(f.machine.queries.latest(id)).permissions.includes('higgsfield.mcp'))
    assert.equal(f.machine.installations.find(item => item.root === current.appliedPreparation)!.installation.package?.$ref,
      f.machine.installations.find(item => item.root === f.root)!.installation.package?.$ref)
  }
  for (const original of accepted) {
    assert.equal(address(f.machine.inspect(original.id).permissions), original.permissions)
    assert.equal(address(f.machine.inspect(original.id).calls), original.calls)
  }
  await assert.rejects(f.agents.configure(earlier, granted.version, permittedTools), /changed/)
  assert.equal(f.requests.length, 0, 'Permission changes perform no generation')
  assert.deepEqual(f.effects, [])
  assert.deepEqual(f.machine.state!.keys('machine.agent-settings'), [], 'There is no per-instance permission store')
})
