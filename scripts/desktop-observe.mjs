import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

// Read the running default Windows machine before an explicitly authorized
// delivery. No component construction, inference, mutation or process stopping.
// Observation is evidence, not an idle-work prerequisite for application updates.
export async function request(path, input) {
  if (process.platform !== 'win32') throw Error('Use native Windows Node for the installed desktop observation')
  const connection = JSON.parse(await readFile(join(process.env.APPDATA, 'Berry Language Machine/machine/connection.json'), 'utf8'))
  const response = await fetch(connection.url + path, {method: input === undefined ? 'GET' : 'POST',
    headers: {authorization: 'Bearer ' + connection.token, 'content-type': 'application/json'},
    ...(input === undefined ? {} : {body: JSON.stringify(input)}), signal: AbortSignal.timeout(120000)})
  if (!response.ok) throw Error(path + ': HTTP ' + response.status)
  return response.json()
}

export async function snapshot(installation = 'C:/Berry', historyOutput) {
  const data = {at: new Date().toISOString(), artifact: 'sha256:' + createHash('sha256')
    .update(await readFile(join(installation, '.berry-desktop-files.json'))).digest('hex')}
  for (const path of ['/machine', '/instances?limit=128', '/resources/components', '/resources/secrets',
    '/resources/usage', '/installations', '/resources/configuration', '/targets', '/preparations', '/calls'])
    data[path] = await request(path)
  assert.equal(data['/instances?limit=128'].more, false, 'Instance observation requires another page')
  data.executions = await Promise.all(data['/instances?limit=128'].items.map(item => request('/executions/' + encodeURIComponent(item.executionId))))
  // Public instances are not all work: include detached and nonpublic Control
  // executions by reading the ordinary exported History with its actual reader.
  const load = name => import(pathToFileURL(join(installation, 'resources/runtime/host', name)).href)
  const [{BundleStore}, {History}, {Control}, {Bindings}, {SystemClock}, {executionStatus}, {address}, {State}] = await Promise.all([
    'adapters/stores/bundle.ts', 'machine/history/history.ts', 'machine/control/control.ts',
    'machine/control/bindings.ts', 'adapters/clock/system.ts', 'machine/control/execution.ts', 'machine/memory/value.ts',
    'machine/history/state.ts'].map(load))
  const bytes = Buffer.from(JSON.stringify(await request('/bundles?bytes=134217728&values=200000')))
  if (historyOutput) await writeFile(historyOutput, bytes, {flag: 'wx', mode: 0o600})
  const store = await BundleStore.open((async function* () {yield bytes})(), {bytes: 134217728, values: 200000})
  const history = await History.open(store, () => {throw Error('Expected existing History')})
  const control = await Control.open(history, new Bindings([]), new SystemClock(), 1)
  try {
    const state = new State(history), receipts = []
    const calls = new Map(control.executions.flatMap(execution => execution.calls.map(call =>
      [address(call.id), {call, execution: execution.id}])))
    let after = ''
    for (;;) {
      const keys = state.keys('model-usage', '', after, 64)
      for (const key of keys) {
        const held = await state.get('model-usage', key), receipt = held.value
        if (!receipt || receipt.cost !== null) continue
        const original = calls.get(key)
        receipts.push({key, version: held.version, connection: receipt.connection,
          call: original ? {id: original.call.id, execution: original.execution,
            name: original.call.target?.definition.name, dispatched: original.call.dispatched,
            outcome: original.call.outcome} : null})
      }
      if (keys.length < 64) break
      after = keys.at(-1)
    }
    data.global = {revision: history.revision, head: address(history.at(history.revision - 1)), executions: control.executions.filter(item => !item.outcome)
      .map(item => ({id: item.id, status: executionStatus(item), waitingInput: item.waitingInput,
        unresolved: item.calls.filter(call => !call.outcome).length})), unresolvedCalls: control.unresolvedCalls.length,
      outstandingUsageReceipts: receipts}
  } finally {await control.close()}
  data.current = await request('/machine')
  return data
}

// Live preparation changes still use this assertion; replacing the application
// is explicitly authorized to interrupt work and does not call it.
export function requireQuiescent(data) {
  assert.equal(data['/calls'].length, 0, 'Global Control has unresolved calls')
  const usage = data['/resources/usage']
  assert.equal(usage.pending, 0, 'Usage still owns an active operation')
  const receipts = data.global.outstandingUsageReceipts ?? []
  assert.equal(receipts.length, usage.outstanding, 'Every outstanding Usage receipt needs original Control evidence')
  assert.equal(new Set(receipts.map(item => item.key)).size, receipts.length, 'Usage observations must be distinct')
  assert.equal(new Set(receipts.map(item => item.call?.id)).size, receipts.length, 'Each receipt needs its own original call')
  // A cancelled original call cannot be interrupted again. Its unreported
  // external charge remains outstanding across delivery; never settle or erase
  // it to make the runtime appear idle. Missing evidence still refuses delivery.
  assert.ok(receipts.every(item => item.version >= usage.since && item.call?.dispatched === true
    && item.call.outcome?.status === 'cancelled'), 'Usage has work without an original terminal cancellation')
  assert.equal(data.global.unresolvedCalls, 0, 'Exported Control has unresolved calls')
  assert.ok(data.global.executions.every(item => item.status === 'idle' && item.waitingInput && item.unresolved === 0),
    'Control contains active or non-input waiting work')
  assert.equal(data.current.machineId, data['/machine'].machineId)
  assert.equal(data.current.generation, data['/machine'].generation)
  assert.equal(data['/machine'].revision, data.global.revision, 'The machine changed while its resources were read')
  assert.equal(data.global.revision, data.current.revision, 'The machine changed during observation')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [output, historyOutput, ...extra] = process.argv.slice(2)
  if (!output || extra.length) throw Error('Usage: desktop-observe.mjs <new-private-receipt.json> [<new-private-history.bundle>]')
  const data = await snapshot('C:/Berry', historyOutput)
  await writeFile(output, JSON.stringify(data, null, 2), {flag: 'wx', mode: 0o600})
  console.log(JSON.stringify({at: data.at, artifact: data.artifact, revision: data.global.revision,
    waitingInstances: data.global.executions.length, unresolvedCalls: data.global.unresolvedCalls,
    pendingUsage: data['/resources/usage'].pending,
    outstandingUsage: data['/resources/usage'].outstanding,
    observedOutstandingUsage: data.global.outstandingUsageReceipts.length}))
}
