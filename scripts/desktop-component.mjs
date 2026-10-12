import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {request, snapshot} from './desktop-observe.mjs'

// Review one explicitly requested infrastructure selection through its ordinary
// administration owner. Activation remains the next host opening; no State edits.
const args = process.argv.slice(2), verifying = args[0] === '--verify'
const [candidatePath, output] = verifying ? args.slice(1) : args
if (!candidatePath || !output || args.length !== (verifying ? 3 : 2))
  throw Error('Usage: desktop-component.mjs [--verify] <candidate-or-accepted-receipt.json> <new-private-receipt.json>')
let receipt
if (verifying) {
  receipt = JSON.parse(await readFile(candidatePath, 'utf8'))
  assert.ok(receipt.applied?.selection, 'Verification requires an accepted selection')
} else {
const candidate = JSON.parse(await readFile(candidatePath, 'utf8'))
const before = await snapshot()
assert.equal(before.artifact, candidate.artifact)
assert.equal(before.current.machineId, candidate.expectedMachineId)
assert.equal(before.current.generation, candidate.expectedGeneration)
const previous = before['/resources/components'].selections.find(item => item.id === candidate.previous.id)
assert.deepEqual(previous, candidate.previous, 'The selected component changed; read it before updating')
receipt = {at: new Date().toISOString(), candidate, before, stage: 'observed'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const save = async (stage, values) => {
  Object.assign(receipt, values, {stage})
  await writeFile(output, JSON.stringify(receipt, null, 2))
}
const change = {id: previous.id, version: previous.version, selection: candidate.selection}
const reviewed = await request('/resources/components', {...change, dryRun: true})
await save('reviewed', {reviewed})
const applied = await request('/resources/components', {...change, review: reviewed.review})
await save('selected', {applied})
}
const {candidate, before, applied} = receipt
const previous = candidate.previous
const after = await snapshot()
assert.deepEqual(after['/resources/components'].selections.find(item => item.id === previous.id), applied.selection)
assert.deepEqual(after['/resources/components'].selections.filter(item => item.id !== previous.id),
  before['/resources/components'].selections.filter(item => item.id !== previous.id))
assert.deepEqual(after['/resources/components'].permissions, before['/resources/components'].permissions)
assert.deepEqual(after['/installations'], before['/installations'])
const priorConfiguration = structuredClone(before['/resources/configuration'])
const currentConfiguration = structuredClone(after['/resources/configuration'])
const previousPackages = priorConfiguration.configuration.packages
const currentPackages = currentConfiguration.configuration.packages
assert.equal(currentPackages.length, previousPackages.length)
assert.ok(currentPackages.filter((item, index) => JSON.stringify(item) !== JSON.stringify(previousPackages[index])).length <= 1,
  'Only the reviewed component may change the configuration projection')
priorConfiguration.configuration.packages = currentPackages
priorConfiguration.versions[previous.id] = applied.selection.version
assert.deepEqual(currentConfiguration, priorConfiguration)
assert.deepEqual(after['/resources/usage'], before['/resources/usage'])
for (const item of before['/preparations'].items)
  assert.deepEqual(after['/preparations'].items.find(next => next.root === item.root), item)
Object.assign(receipt, {stage: 'verified', after})
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: verifying ? 'wx' : 'w', mode: 0o600})
console.log(JSON.stringify({stage: receipt.stage, artifact: after.artifact, id: previous.id,
  revision: applied.selection.selection?.package.revision, enabled: applied.selection.selection?.enabled,
  application: applied.application}))
