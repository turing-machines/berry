import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {request} from './desktop-observe.mjs'

// Explicitly promote an observed user choice to the installed agent's existing
// selection. No union of different conversations, source replacement or replay.
const [selectionId, instanceId, output, ...extra] = process.argv.slice(2)
if (!selectionId || !instanceId || !output || extra.length) throw Error('Usage: desktop-agent-access.mjs <selection> <instance> <new-receipt.json>')
const instance = (await request('/instances?limit=128')).items.find(item => item.id === instanceId)
assert.ok(instance)
const origin = (await request('/executions/' + encodeURIComponent(instance.executionId))).origin
assert.equal(origin?.selection, selectionId)
const before = (await request('/installations')).selections
const selected = before.find(item => item.id === selectionId)
assert.ok(selected)
const settings = await request('/instances/' + encodeURIComponent(instanceId) + '/settings')
const preparations = (await request('/preparations')).items
const current = preparations.find(item => item.root === selected.preparation)
const desired = preparations.find(item => item.root === settings.preparation)
assert.ok(current && desired?.available)
assert.deepEqual(current.installation.package, desired.installation.package)
assert.deepEqual(current.installation.composition, desired.installation.composition)
assert.deepEqual(current.installation.connections, desired.installation.connections)
assert.deepEqual(settings.permissions, desired.installation.permissions)
const path = '/installations/' + encodeURIComponent(selectionId), input = {version: selected.version, root: desired.root}
const review = await request(path, {...input, dryRun: true})
const receipt = {at: new Date().toISOString(), selectionId, instanceId, before, settings, review, stage: 'reviewed'}
await writeFile(output, JSON.stringify(receipt, null, 2), {flag: 'wx', mode: 0o600})
const accepted = await request(path, {...input, review: review.review})
Object.assign(receipt, {accepted, stage: 'accepted'})
await writeFile(output, JSON.stringify(receipt, null, 2))
const after = (await request('/installations')).selections
assert.deepEqual(after.filter(item => item.id !== selectionId), before.filter(item => item.id !== selectionId))
assert.deepEqual(after.find(item => item.id === selectionId), accepted)
Object.assign(receipt, {after, stage: 'verified'})
await writeFile(output, JSON.stringify(receipt, null, 2))
console.log(JSON.stringify({stage: 'verified', selectionId, instanceId, permissions: settings.permissions.length, preparation: desired.root}))
