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
  // Public instances are not all work: the running machine names its detached
  // and nonpublic executions too. A full History export is evidence only on
  // request; it outgrew the export allowance on a user's 286 MB History.
  if (historyOutput) await writeFile(historyOutput, Buffer.from(JSON.stringify(await request('/bundles?bytes=134217728&values=200000'))), {flag: 'wx', mode: 0o600})
  data.global = await request('/machine/work')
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
  // An original call that ended without a reported charge, cancelled or left
  // unknown by a stop, cannot be interrupted again. Its external charge remains
  // outstanding across delivery; never settle or erase it to make the runtime
  // appear idle. Missing evidence still refuses delivery.
  assert.ok(receipts.every(item => item.version >= usage.since && item.call?.dispatched === true
    && ['cancelled', 'unknown'].includes(item.call.outcome?.status)), 'Usage has work without an original terminal outcome')
  assert.equal(data.global.unresolvedCalls, 0, 'The machine work has unresolved calls')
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
