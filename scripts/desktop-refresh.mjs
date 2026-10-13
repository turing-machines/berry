import assert from 'node:assert/strict'
import {writeFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {request, snapshot, requireQuiescent} from './desktop-observe.mjs'

// Explicit format replacement after desktop delivery. Re-prepare the ORIGINAL
// selected packages through public owners. Discarding old work is a separate,
// explicitly requested operation; this script never invents a state migration.
const [artifact, output, discard, ...extra] = process.argv.slice(2)
if (!/^sha256:[a-f0-9]{64}$/.test(artifact ?? '') || !output || extra.length
  || discard !== undefined && discard !== '--discard-history')
  throw Error('Usage: desktop-refresh.mjs <expected-artifact> <new-private-receipt.json> [--discard-history]')
const before = await snapshot('C:/Berry', output + '.before.bundle')
assert.equal(before.artifact, artifact)
requireQuiescent(before)
const receipt = {started: new Date().toISOString(), artifact, before, updates: [], stage: 'observed'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const save = async stage => {
  receipt.stage = stage
  await writeFile(output, JSON.stringify(receipt, null, 2))
}
for (const previous of before['/installations'].selections.filter(item => item.root !== null)) {
  const original = before['/preparations'].items.find(item => item.root === previous.preparation)
  assert.ok(original?.installation.package, 'Refresh requires the original retained package')
  assert.equal(original.installation.package.$ref, previous.root)
  const prepared = await request('/preparations', {root: previous.root, permissions: original.installation.permissions,
    ...(original.installation.connections ? {connections: original.installation.connections} : {})})
  assert.equal(prepared.available, true)
  for (const key of ['package', 'permissions', 'connections'])
    assert.deepEqual(prepared.installation[key], original.installation[key])
  assert.deepEqual(prepared.package, original.package)
  assert.deepEqual(prepared.agents, original.agents)
  const update = {previous, prepared}
  receipt.updates.push(update)
  await save('prepared')
  if (prepared.root !== previous.preparation) {
    const path = '/installations/' + encodeURIComponent(previous.id), input = {version: previous.version, root: prepared.root}
    update.review = await request(path, {...input, dryRun: true})
    await save('reviewed')
    update.selected = await request(path, {...input, review: update.review.review})
    assert.equal(update.selected.root, previous.root)
    await save('selected')
  }
}
receipt.prepared = await snapshot()
requireQuiescent(receipt.prepared)
assert.equal(receipt.prepared.current.machineId, before.current.machineId)
assert.equal(receipt.prepared.current.generation, before.current.generation)
assert.deepEqual(receipt.prepared['/resources/usage'], before['/resources/usage'])
await save('prepared-verified')
if (discard) {
  // The authorized operation removes old conversations, not unrelated projects
  // or financial evidence. Refuse a broader deletion than the observed task.
  const empty = async path => {
    for (const entry of await readdir(path, {withFileTypes: true})) {
      assert.ok(entry.isDirectory(), 'Workspace contains user data; history disposal requires a separate preservation plan')
      await empty(join(path, entry.name))
    }
  }
  await empty(join(process.env.APPDATA, 'Berry Language Machine/machine/workspace'))
  assert.deepEqual((await request('/resources/services')).items, [])
  const usage = receipt.prepared['/resources/usage']
  for (const key of ['completed', 'pending', 'outstanding', 'unknown', 'unpriced']) assert.equal(usage[key], 0)
  assert.equal(usage.usd, '0')
  // Export every accepted value before the explicit Reset; do not recreate or
  // overwrite the old history after its generation has been retired.
  receipt.resetBefore = await snapshot('C:/Berry', output + '.before-reset.bundle')
  requireQuiescent(receipt.resetBefore)
  assert.equal(receipt.resetBefore.artifact, artifact)
  assert.equal(receipt.resetBefore.current.generation, before.current.generation)
  await save('reset-authorized')
  const started = performance.now()
  receipt.reset = await request('/reset', {generation: receipt.resetBefore.current.generation})
  await save('reset-accepted')
  const deadline = Date.now() + 120000
  for (;;) {
    if (Date.now() > deadline) throw Error('Reset readiness deadline exceeded; inspect the original accepted receipt')
    const current = await request('/machine').catch(() => undefined)
    if (current?.generation > before.current.generation && current.home?.instanceId
      && current.agents.every(agent => agent.available)) break
    await delay(500)
  }
  receipt.resetMs = performance.now() - started
  receipt.after = await snapshot('C:/Berry', output + '.after.bundle')
  requireQuiescent(receipt.after)
  assert.equal(receipt.after.artifact, artifact)
  assert.equal(receipt.after.current.machineId, before.current.machineId)
  assert.deepEqual(receipt.after['/resources/configuration'].configuration, receipt.prepared['/resources/configuration'].configuration)
  assert.deepEqual(receipt.after['/resources/secrets'].entries, before['/resources/secrets'].entries)
  assert.ok(receipt.after['/instances?limit=128'].items.every(item => !before['/instances?limit=128'].items.some(old => old.id === item.id)))
  for (const update of receipt.updates) {
    const selected = receipt.after['/installations'].selections.find(item => item.id === update.previous.id)
    assert.equal(selected?.root, update.previous.root)
    const held = receipt.after['/preparations'].items.find(item => item.root === selected.preparation)
    assert.equal(held?.available, true)
    assert.deepEqual(held.installation.permissions, update.prepared.installation.permissions)
    assert.deepEqual(held.installation.connections, update.prepared.installation.connections)
  }
}
await save('verified')
console.log(JSON.stringify({stage: receipt.stage, artifact, selections: receipt.updates.length,
  discarded: !!discard, generation: receipt.after?.current.generation ?? before.current.generation, resetMs: receipt.resetMs}))
