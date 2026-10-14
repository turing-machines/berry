import assert from 'node:assert/strict'
import {readFile, writeFile, readdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

// Read-only native delivery evidence. The ordinary History and API owners do
// all reading; this fixture never starts work or changes application selection.
const [host, profile, output, candidate, baseline] = process.argv.slice(2)
assert.ok(host && profile && output && /^sha256:[a-f0-9]{64}$/.test(candidate),
  'Supply candidate runtime host, profile, output, artifact identity and optional baseline')
const module = path => import(pathToFileURL(resolve(host, path)).href)
const [{History}, {MemoryStore}, {stateChange}, {address}] = await Promise.all([
  module('machine/history/history.ts'), module('adapters/stores/memory.ts'),
  module('machine/history/state.ts'), module('machine/memory/value.ts'),
])
// The live runtime retains its writer fence. Export through that existing owner;
// do not open, copy or bypass its SQLite file. Validation uses private RAM only.
const connection = JSON.parse(await readFile(join(profile, 'machine', 'connection.json'), 'utf8'))
const request = async path => {
  const response = await fetch(new URL(path, connection.url), {headers: {authorization: 'Bearer ' + connection.token}, signal: AbortSignal.timeout(30000)})
  if (!response.ok) throw new Error('Required read failed: ' + path + ', HTTP ' + response.status)
  return response
}
const bundle = new Uint8Array(await (await request('/bundles')).arrayBuffer())
const history = await History.open(new MemoryStore(), () => assert.fail('Exported identity required'), {bundle})
let retained, comparison
try {
  const heads = new Map()
  for (const commit of history.commits) for (const event of commit.events) {
    const change = stateChange(event)
    if (change) heads.set(JSON.stringify([change.namespace, change.key]), {sequence: commit.sequence, ref: change.value.$ref})
  }
  retained = {machineId: history.machineId, generation: history.generation, revision: history.revision,
    commits: history.commits.map(commit => ({sequence: commit.sequence, hash: address(commit)})),
    values: [...new Set(history.commits.flatMap(commit => commit.values.map(value => value.$ref)))],
    state: Object.fromEntries(heads)}
  if (baseline) {
    const before = JSON.parse(await readFile(baseline, 'utf8'))
    assert.equal(retained.machineId, before.retained.machineId)
    assert.equal(retained.generation, before.retained.generation)
    for (const commit of before.retained.commits) assert.equal(address(history.at(commit.sequence)), commit.hash)
    for (const ref of before.retained.values) assert.ok(history.has(ref), 'Original value missing: ' + ref)
    comparison = {sameIdentity: true, sameGeneration: true, originalCommits: before.retained.commits.length,
      originalValues: before.retained.values.length, historyPrefixExact: true,
      changedState: Object.keys(before.retained.state).filter(key => retained.state[key]?.ref !== before.retained.state[key].ref)}
  }
} finally {await history.close()}
const get = async path => (await request(path)).json()
const requests = {
  info: '/machine', instances: '/instances?after=0&limit=128', targets: '/targets', installations: '/installations',
  preparations: '/preparations', configuration: '/resources/configuration', usage: '/resources/usage',
}
const replies = await Promise.allSettled(Object.values(requests).map(get))
const apiState = Object.fromEntries(Object.keys(requests).map((key, index) => {
  const reply = replies[index]
  if (reply.status === 'rejected') throw new Error('Required read failed: ' + key, {cause: reply.reason})
  return [key, reply.value]
}))
assert.ok(!apiState.instances.more, 'This bounded delivery witness requires a complete instance page')
const custody = {}
for (const directory of await readdir(join(profile, 'machine'), {withFileTypes: true})) if (directory.isDirectory() && directory.name.startsWith('machine.sqlite.secrets')) {
  for (const file of await readdir(join(profile, 'machine', directory.name), {withFileTypes: true})) if (file.isFile())
    custody[join(directory.name, file.name)] = createHash('sha256').update(await readFile(join(profile, 'machine', directory.name, file.name))).digest('hex')
}
const result = {at: new Date().toISOString(), candidate, exportedBytes: bundle.length, retained, api: apiState,
  runtimePid: connection.pid, custody, ...(comparison ? {comparison} : {})}
if (baseline) {
  const before = JSON.parse(await readFile(baseline, 'utf8'))
  comparison.custodyExact = address(custody) === address(before.custody)
  comparison.selectionsExact = address(apiState.installations) === address(before.api.installations)
  comparison.configurationSelectionExact = address(apiState.configuration.configuration) === address(before.api.configuration.configuration)
  comparison.usageExact = address(apiState.usage) === address(before.api.usage)
  comparison.agentAvailabilityLosses = before.api.info.agents.filter(agent => agent.available).flatMap(agent => {
    const current = apiState.info.agents.find(item => item.id === agent.id)
    return !current?.available || current.reason && current.reason !== agent.reason ? [{id: agent.id, reason: current?.reason ?? 'Unavailable'}] : []
  })
  comparison.instanceAvailabilityLosses = before.api.instances.items.filter(instance => instance.available)
    .filter(instance => !apiState.instances.items.some(current => current.id === instance.id && current.available)).map(instance => instance.id)
}
await writeFile(output, JSON.stringify(result, null, 2), {mode: 0o600, flag: 'wx'})
console.log(JSON.stringify({output, machineId: retained.machineId, generation: retained.generation, revision: retained.revision,
  commits: retained.commits.length, values: retained.values.length, instances: apiState.instances.items.length,
  targets: apiState.targets.items.length, preparations: apiState.preparations.items.length, runtimePid: connection.pid,
  custodyFiles: Object.keys(custody).length, ...(comparison ? {comparison} : {})}))
if (comparison) {
  assert.equal(comparison.custodyExact, true, 'Credential custody changed; inspect the retained before/after evidence')
  assert.equal(comparison.selectionsExact, true, 'Agent selection changed; inspect the retained before/after evidence')
  assert.equal(comparison.configurationSelectionExact, true, 'Configuration selection changed; inspect the retained before/after evidence')
  assert.deepEqual(comparison.agentAvailabilityLosses, [], 'An installed agent lost resources; the candidate is not ready')
  assert.deepEqual(comparison.instanceAvailabilityLosses, [], 'An existing instance is unavailable; the candidate is not ready')
}
