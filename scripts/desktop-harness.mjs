import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {request, snapshot} from './desktop-observe.mjs'

// Deliver an explicitly selected detected-harness update through its existing
// review owner. Activation is deferred until the ordinary host restart.
const [input, output, ...extra] = process.argv.slice(2)
if (!input || !output || extra.length) throw Error('Usage: desktop-harness.mjs <explicit-candidate.json> <new-receipt.json>')
const candidate = JSON.parse(await readFile(input, 'utf8')), before = await snapshot()
assert.equal(before.artifact, candidate.artifact)
assert.equal(before.current.machineId, candidate.machineId)
assert.equal(before.current.generation, candidate.generation)
const previous = before['/installations'].selections.find(item => item.id === candidate.previous.id)
assert.deepEqual(previous, candidate.previous)
const original = before['/preparations'].items.find(item => item.root === previous.preparation)
assert.ok(original)
const inventory = await request('/resources/harnesses', {action: 'refresh'})
const detected = inventory.candidates.find(item => item.id === candidate.candidate)
assert.ok(detected?.installed)
assert.equal(detected.path, candidate.path)
assert.equal(detected.location, candidate.location)
const receipt = {at: new Date().toISOString(), candidate, before, detected, stage: 'observed'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const save = async values => {
  Object.assign(receipt, values)
  await writeFile(output, JSON.stringify(receipt, null, 2))
}
const reviewed = await request('/resources/harnesses', {action: 'review-update', candidate: candidate.candidate})
assert.equal(reviewed.installation, previous.id)
assert.deepEqual([...reviewed.permissions].sort(), [...original.installation.permissions].sort())
await save({reviewed, stage: 'reviewed'})
const applied = await request('/resources/harnesses', {action: 'update', candidate: candidate.candidate, review: reviewed.review})
await save({applied, stage: 'selected'})
assert.equal(applied.installation, previous.id)
assert.equal(applied.application, 'next-host-open')
const after = await snapshot()
assert.deepEqual(after['/installations'].selections.filter(item => item.id !== previous.id),
  before['/installations'].selections.filter(item => item.id !== previous.id))
assert.deepEqual(after['/resources/components'].selections.filter(item => item.id !== candidate.component),
  before['/resources/components'].selections.filter(item => item.id !== candidate.component))
const selected = after['/resources/components'].selections.find(item => item.id === candidate.component)
assert.equal(selected.selection.package.id, 'harness')
assert.equal(selected.selection.package.revision, candidate.revision)
assert.deepEqual(after['/instances?limit=128'], before['/instances?limit=128'])
assert.deepEqual(after['/resources/usage'], before['/resources/usage'])
assert.deepEqual(after['/resources/secrets'], before['/resources/secrets'])
for (const item of before['/preparations'].items)
  assert.deepEqual(after['/preparations'].items.find(next => next.root === item.root), item)
await save({after, stage: 'verified'})
console.log(JSON.stringify({stage: 'verified', installation: previous.id, application: applied.application}))
