import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {request, snapshot, requireQuiescent} from './desktop-observe.mjs'

// Explicit format replacement after desktop delivery. Re-prepare the ORIGINAL
// selected packages through public owners. An explicitly requested state restart
// appends a continuation; History, workspaces and Usage are never reset.
const [artifact, output, restart, ...extra] = process.argv.slice(2)
if (!/^sha256:[a-f0-9]{64}$/.test(artifact ?? '') || !output || extra.length
  || restart !== undefined && restart !== '--reset-state')
  throw Error('Usage: desktop-refresh.mjs <expected-artifact> <new-private-receipt.json> [--reset-state]')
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
if (restart) {
  receipt.continuations = []
  for (const original of before['/instances?limit=128'].items) {
    assert.equal(original.conversation, true)
    const current = (await request('/machine')).agents.find(item => item.id === original.agentId)
    assert.equal(current?.available, true)
    const settings = await request('/instances/' + encodeURIComponent(original.id) + '/settings')
    const retained = before['/preparations'].items.find(item => item.root === settings.appliedPreparation)
    assert.ok(retained)
    const defaults = receipt.updates.find(item => item.selected?.preparation === current.selection.preparation
      || item.prepared.root === current.selection.preparation)
    assert.ok(defaults)
    // Preserve this instance's selected connections and the shared agent grants.
    const prepared = await request('/preparations', {root: retained.installation.package.$ref,
      permissions: defaults.prepared.installation.permissions,
      ...(retained.installation.connections ? {connections: retained.installation.connections} : {})})
    assert.equal(prepared.available, true)
    const path = '/instances/' + encodeURIComponent(original.id) + '/update'
    const input = {executionId: original.executionId, preparation: prepared.root, resetState: true}
    const item = {original, prepared, review: await request(path, {...input, dryRun: true})}
    receipt.continuations.push(item)
    await save('state-restart-reviewed')
    item.updated = await request(path, {...input, review: item.review.review})
    await save('state-restarted')
  }
}
receipt.after = await snapshot('C:/Berry', output + '.after.bundle')
requireQuiescent(receipt.after)
assert.equal(receipt.after.artifact, artifact)
assert.equal(receipt.after.current.machineId, before.current.machineId)
assert.equal(receipt.after.current.generation, before.current.generation)
assert.equal(receipt.after.current.home?.instanceId, before.current.home?.instanceId)
assert.deepEqual(receipt.after['/resources/usage'], before['/resources/usage'])
assert.deepEqual(receipt.after['/resources/secrets'].entries, before['/resources/secrets'].entries)
assert.deepEqual(receipt.after['/instances?limit=128'].items.map(item => item.id).sort(), before['/instances?limit=128'].items.map(item => item.id).sort())
for (const item of receipt.continuations ?? []) {
  const current = receipt.after['/instances?limit=128'].items.find(next => next.id === item.original.id)
  assert.equal(current?.executionId, item.updated.executionId)
  assert.equal(current.available, true)
  const settings = await request('/instances/' + encodeURIComponent(current.id) + '/settings')
  assert.deepEqual(settings.permissions, item.prepared.installation.permissions)
  const execution = await request('/executions/' + encodeURIComponent(current.executionId))
  assert.equal(execution.resetState, true)
  const original = await request('/executions/' + encodeURIComponent(item.original.executionId))
  const prior = before.executions.find(value => value.id === original.id)
  for (const key of ['calls', 'ports', 'state', 'input', 'target', 'origin']) assert.deepEqual(original[key], prior[key])
}
await save('verified')
console.log(JSON.stringify({stage: receipt.stage, artifact, selections: receipt.updates.length,
  restartedStates: receipt.continuations?.length ?? 0, generation: receipt.after.current.generation}))
