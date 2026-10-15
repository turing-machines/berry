import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {request, snapshot} from './desktop-observe.mjs'

// Apply one explicit permission selection through its existing administration
// owner. This does not derive authority from a package or a discovery result.
const args = process.argv.slice(2), verifying = args[0] === '--verify'
const [input, output] = verifying ? args.slice(1) : args
if (!input || !output || args.length !== (verifying ? 3 : 2)) throw Error('Usage: desktop-permissions.mjs [--verify] <explicit-selection-or-accepted-receipt.json> <new-receipt.json>')
let receipt
if (verifying) {
  receipt = JSON.parse(await readFile(input, 'utf8'))
  assert.ok(receipt.applied, 'Verification requires an accepted permission selection')
} else {
const candidate = JSON.parse(await readFile(input, 'utf8')), before = await snapshot()
assert.equal(before.artifact, candidate.artifact)
assert.equal(before.current.machineId, candidate.machineId)
assert.equal(before.current.generation, candidate.generation)
assert.ok(Array.isArray(candidate.permissions) && candidate.permissions.every(id => typeof id === 'string'))
assert.equal(new Set(candidate.permissions).size, candidate.permissions.length)
let path, change, original
if (candidate.scope === 'machine') {
  original = before['/resources/components'].permissions.selected
  path = '/resources/components'
  change = {action: 'permissions', version: original.version, permissions: candidate.permissions}
} else {
  assert.equal(candidate.scope, 'agent')
  assert.ok(before['/instances?limit=128'].items.some(item => item.id === candidate.instance))
  path = '/instances/' + encodeURIComponent(candidate.instance) + '/settings'
  original = await request(path)
  change = {version: original.version, permissions: candidate.permissions,
    machineId: candidate.machineId, generation: candidate.generation}
}
assert.deepEqual({version: original.version, permissions: original.permissions}, candidate.previous)
receipt = {at: new Date().toISOString(), candidate, before, original, path, stage: 'observed'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const applied = await request(path, change)
Object.assign(receipt, {applied, stage: 'applied'})
await writeFile(output, JSON.stringify(receipt, null, 2))
}
const {candidate, before, path} = receipt
const after = await snapshot()
const selected = candidate.scope === 'machine' ? after['/resources/components'].permissions.selected : await request(path)
assert.deepEqual([...selected.permissions].sort(), [...candidate.permissions].sort())
assert.deepEqual(after['/resources/components'].selections, before['/resources/components'].selections)
if (candidate.scope === 'machine') {
  assert.equal(after['/installations'].selections.length, before['/installations'].selections.length)
  for (const previous of before['/installations'].selections) {
    const next = after['/installations'].selections.find(item => item.id === previous.id)
    if (previous.preparation || !next?.preparation) assert.deepEqual(next, previous)
    else {
      // Raising the ceiling may prepare an already selected pending package.
      // The owner may materialize that selection, without changing its intent.
      assert.equal(next.root, previous.root)
      const prepared = after['/preparations'].items.find(item => item.root === next.preparation)
      assert.ok(prepared)
      assert.deepEqual(prepared.installation.permissions, previous.permissions)
      assert.deepEqual(prepared.installation.connections, previous.connections)
    }
  }
}
else {
  const instance = before['/instances?limit=128'].items.find(item => item.id === candidate.instance)
  const origin = (await request('/executions/' + encodeURIComponent(instance.executionId))).origin
  assert.ok(origin?.selection)
  assert.deepEqual(after['/installations'].selections.filter(item => item.id !== origin.selection),
    before['/installations'].selections.filter(item => item.id !== origin.selection))
  assert.deepEqual(after['/resources/components'].permissions, before['/resources/components'].permissions)
}
for (const item of before['/preparations'].items)
  assert.deepEqual(after['/preparations'].items.find(next => next.root === item.root), item)
assert.deepEqual(after['/resources/usage'], before['/resources/usage'])
assert.deepEqual(after['/resources/secrets'], before['/resources/secrets'])
Object.assign(receipt, {after, stage: 'verified'})
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: verifying ? 'wx' : 'w', mode: 0o600})
console.log(JSON.stringify({stage: 'verified', scope: candidate.scope, permissions: selected.permissions.length}))
