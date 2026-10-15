import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {request, snapshot, requireQuiescent} from './desktop-observe.mjs'

// Explicit delivery of one captured package through the ordinary reviewed API.
// Preserve the selected grants, other selections and existing conversation.
const [candidatePath, bundlePath, output, ...extra] = process.argv.slice(2)
if (!candidatePath || !bundlePath || !output || extra.length)
  throw Error('Usage: desktop-select.mjs <candidate.json> <package.bundle|distribution:<package@version>> <new-private-receipt.json>; or --verify <accepted-receipt.json> <new-private-verification.json>')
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
receipt = {at: new Date().toISOString(), candidate, before, stage: 'reviewed-input'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const save = async (stage, values) => {
  Object.assign(receipt, values, {stage})
  await writeFile(output, JSON.stringify(receipt, null, 2))
}
// A distribution source is captured from the installed artifact asserted above.
const admitted = bundlePath.startsWith('distribution:')
  ? await request('/resources/configuration', {action: 'capture', package: bundlePath.slice('distribution:'.length)})
  : await request('/bundles', JSON.parse(await readFile(bundlePath, 'utf8')))
if (candidate.root !== undefined) assert.equal(admitted.root, candidate.root)
await save('admitted', {admitted})
// Installed means authorized: the update keeps every original grant and adds
// what the new source requires from this machine's supplied capabilities.
const connections = original.installation.connections
const inspection = await request('/bundles/' + encodeURIComponent(admitted.root) + '/inspection', connections ? {connections} : {})
const required = inspection.permissions.filter(item => !item.optional)
assert.deepEqual(required.filter(item => !item.available).map(item => item.id), [], 'The new source requires capabilities this machine does not supply')
const permissions = [...new Set([...original.installation.permissions, ...required.map(item => item.id)])]
const prepared = await request('/preparations', {root: admitted.root, permissions, ...(connections ? {connections} : {})})
assert.equal(prepared.available, true)
assert.deepEqual([...prepared.installation.permissions].sort(), [...permissions].sort())
await save('prepared', {inspection, prepared})
const selectionPath = '/installations/' + encodeURIComponent(previous.id)
const selectionInput = {version: previous.version, root: prepared.root}
const selectionReview = await request(selectionPath, {...selectionInput, dryRun: true})
await save('selection-reviewed', {selectionReview})
const selected = await request(selectionPath, {...selectionInput, review: selectionReview.review})
await save('selected', {selected})
if (instance) {
const updatePath = '/instances/' + encodeURIComponent(instance.id) + '/update'
const updateInput = {executionId: instance.executionId, preparation: prepared.root}
const updateReview = await request(updatePath, {...updateInput, dryRun: true})
await save('conversation-reviewed', {updateReview})
const updated = await request(updatePath, {...updateInput, review: updateReview.review})
await save('conversation-updated', {updated})
}
}
const {candidate, before, prepared, selected, updated} = receipt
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
if (candidate.instanceId) assert.equal(after['/instances?limit=128'].items.find(item => item.id === instance.id)?.executionId, updated.executionId)
else assert.deepEqual(after['/instances?limit=128'], before['/instances?limit=128'], 'Selection alone cannot open or change conversations')
assert.deepEqual(after['/resources/usage'], before['/resources/usage'], 'Source activation cannot dispatch paid work')
Object.assign(receipt, {stage: 'verified', after})
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: candidatePath === '--verify' ? 'wx' : 'w', mode: 0o600})
console.log(JSON.stringify({stage: receipt.stage, artifact: after.artifact, preparation: prepared.root,
  instance: instance.id, execution: updated?.executionId, permissions: prepared.installation.permissions.length}))
