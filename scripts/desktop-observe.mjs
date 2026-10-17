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
