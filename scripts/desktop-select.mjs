import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {request, snapshot, requireQuiescent} from './desktop-observe.mjs'

// Explicit delivery of one captured package through the ordinary reviewed API.
// Preserve the selected grants, other selections and existing conversation.
const [candidatePath, bundlePath, output, ...extra] = process.argv.slice(2)
if (!candidatePath || !bundlePath || !output || extra.length)
  throw Error('Usage: desktop-select.mjs <candidate.json> <package.bundle> <new-private-receipt.json>; or --verify <accepted-receipt.json> <new-private-verification.json>')
let receipt
if (candidatePath === '--verify') {
  receipt = JSON.parse(await readFile(bundlePath, 'utf8'))
  assert.ok(receipt.selected && (!receipt.candidate.instanceId || receipt.updated?.executionId), 'Only an accepted update can be verified')
} else {
const candidate = JSON.parse(await readFile(candidatePath, 'utf8'))
const before = await snapshot()
requireQuiescent(before)
assert.equal(before.artifact, candidate.artifact)
assert.equal(before.current.machineId, candidate.expectedMachineId)
assert.equal(before.current.generation, candidate.expectedGeneration)
const previous = before['/installations'].selections.find(item => item.id === candidate.previous.id)
assert.deepEqual(previous, candidate.previous, 'Another selection changed; do not replace it')
const original = before['/preparations'].items.find(item => item.root === previous.preparation)
// An explicit source update can replace a preparation whose former exact Tool
// contracts are no longer supplied. The new preparation and reviewed continuation
// still have to pass the platform's ordinary compatibility checks.
assert.ok(original, 'The original preparation must remain retained')
const instance = before['/instances?limit=128'].items.find(item => item.id === candidate.instanceId)
assert.ok(!candidate.instanceId || instance, 'The explicitly selected conversation must still exist')
const settings = instance ? await request('/instances/' + encodeURIComponent(instance.id) + '/settings') : undefined
const instanceOriginal = settings ? before['/preparations'].items.find(item => item.root === settings.preparation) : original
assert.ok(instanceOriginal, 'The conversation preparation must remain retained')
if (settings) assert.deepEqual(instanceOriginal.installation.permissions, settings.permissions)
receipt = {at: new Date().toISOString(), candidate, before, settings, stage: 'reviewed-input'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const save = async (stage, values) => {
  Object.assign(receipt, values, {stage})
  await writeFile(output, JSON.stringify(receipt, null, 2))
}
const admitted = await request('/bundles', JSON.parse(await readFile(bundlePath, 'utf8')))
assert.equal(admitted.root, candidate.root)
await save('admitted', {admitted})
const prepared = await request('/preparations', {root: admitted.root, permissions: original.installation.permissions,
  ...(original.installation.connections ? {connections: original.installation.connections} : {})})
assert.equal(prepared.available, true)
assert.deepEqual(prepared.installation.permissions, original.installation.permissions)
await save('prepared', {prepared})
// Conversation permission changes are independent of installation defaults.
// Recompile each accepted selection with its own grants and model connections.
const instancePrepared = instanceOriginal.root === original.root ? prepared : await request('/preparations', {
  root: admitted.root, permissions: instanceOriginal.installation.permissions,
  ...(instanceOriginal.installation.connections ? {connections: instanceOriginal.installation.connections} : {}),
})
assert.equal(instancePrepared.available, true)
assert.deepEqual(instancePrepared.installation.permissions, settings?.permissions ?? original.installation.permissions)
await save('conversation-prepared', {instancePrepared})
const selectionPath = '/installations/' + encodeURIComponent(previous.id)
const selectionInput = {version: previous.version, root: prepared.root}
const selectionReview = await request(selectionPath, {...selectionInput, dryRun: true})
await save('selection-reviewed', {selectionReview})
const selected = await request(selectionPath, {...selectionInput, review: selectionReview.review})
await save('selected', {selected})
if (instance) {
const updatePath = '/instances/' + encodeURIComponent(instance.id) + '/update'
const updateInput = {executionId: instance.executionId, preparation: instancePrepared.root}
const updateReview = await request(updatePath, {...updateInput, dryRun: true})
await save('conversation-reviewed', {updateReview})
const updated = await request(updatePath, {...updateInput, review: updateReview.review})
await save('conversation-updated', {updated})
}
}
const {candidate, before, settings, prepared, instancePrepared, selected, updated} = receipt
const previous = candidate.previous, instance = {id: candidate.instanceId}
const after = await snapshot()
requireQuiescent(after)
assert.deepEqual(after['/installations'].selections.filter(item => item.id !== previous.id),
  before['/installations'].selections.filter(item => item.id !== previous.id))
for (const item of before['/preparations'].items)
  assert.deepEqual(after['/preparations'].items.find(next => next.root === item.root), item)
for (const item of before['/targets'].items)
  assert.deepEqual(after['/targets'].items.find(next => next.id === item.id), item)
const configuration = structuredClone(before['/resources/configuration'])
configuration.configuration.packages = configuration.configuration.packages.map(item => item.id === previous.id
  ? {...item, package: selected.root, preparation: selected.preparation} : item)
configuration.versions[previous.id] = selected.version
assert.deepEqual(after['/resources/configuration'], configuration)
assert.deepEqual(after['/installations'].selections.find(item => item.id === previous.id), selected)
const nextSettings = candidate.instanceId ? await request('/instances/' + encodeURIComponent(instance.id) + '/settings') : undefined
if (nextSettings) {
  assert.equal(after['/instances?limit=128'].items.find(item => item.id === instance.id)?.executionId, updated.executionId)
  assert.equal(nextSettings.preparation, instancePrepared.root)
  assert.deepEqual(nextSettings.permissions, settings.permissions)
} else assert.deepEqual(after['/instances?limit=128'], before['/instances?limit=128'], 'Selection alone cannot open or change conversations')
assert.deepEqual(after['/resources/usage'], before['/resources/usage'], 'Source activation cannot dispatch paid work')
Object.assign(receipt, {stage: 'verified', after, nextSettings})
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: candidatePath === '--verify' ? 'wx' : 'w', mode: 0o600})
console.log(JSON.stringify({stage: receipt.stage, artifact: after.artifact, preparation: instancePrepared.root, defaultPreparation: prepared.root,
  instance: instance.id, execution: updated?.executionId, permissions: (nextSettings?.permissions ?? prepared.installation.permissions).length}))
