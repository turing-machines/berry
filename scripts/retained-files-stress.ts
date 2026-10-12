import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, stat, writeFile} from 'node:fs/promises'
import {openAsBlob} from 'node:fs'
import {createHash, randomBytes} from 'node:crypto'
import {join, resolve} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {retainedFileTools} from '../adapters/workspace/retained-files.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {compose} from '../composition/compose.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'

// Deliberately separate from the ordinary suite: retains a 500 MiB witness,
// its original History and report under the existing local evidence directory.
if (process.argv.length !== 2) throw new Error('This witness takes no arguments')
const base = resolve('node_modules/.cache')
await mkdir(base, {recursive: true})
const directory = await mkdtemp(join(base, 'berry-retained-files-')), workspacePath = join(directory, 'workspace')
await mkdir(workspacePath)
const state = join(directory, 'state.sqlite'), clock = new SystemClock(), workspace = new Workspace(workspacePath)
const computer = new LocalComputerResource('file-witness', {}, clock, undefined, undefined, undefined, workspace)
const invoke: Binding = {id: 'invoke', version: 'witness', definition: {name: 'invoke', description: 'Invoke one explicitly granted operation'},
  step: ({state, input, results}) => state === null
    ? {state: 'waiting', consume: [], calls: [{target: (input as {name: string}).name, args: (input as {args: Json}).args}]}
    : {state, consume: results.map(result => result.id), calls: [], ...(results[0] ? {result: results[0].outcome} : {wait: true})}}
const open = () => compose(state, machine => [invoke, ...computer.bindings, ...retainedFileTools('files', workspace, value => machine.retain(value))], 2)
let machine = await open(), server: Host | undefined
const started = performance.now(), observations: Json[] = []
let peakRSS = 0, peakHeap = 0
const sampling = setInterval(() => {const memory = process.memoryUsage(); peakRSS = Math.max(peakRSS, memory.rss); peakHeap = Math.max(peakHeap, memory.heapUsed)}, 100)
const call = async (name: string, args: Json) => {
  const id = await machine.start('invoke', {name, args}, [name], {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 300000})
  const result = await machine.run(id)
  observations.push({id, name, status: result.status})
  return result
}
try {
  const generated = await call("computer.exec", {command: process.execPath, timeout: 30000, args: ['--input-type=module', '-e',
    `import {open} from 'node:fs/promises'; import {createHash,randomFillSync} from 'node:crypto';
const file=await open('source.bin','wx'), hash=createHash('sha256'), buffer=Buffer.alloc(1048576);
try {for(let i=0;i<500;i++){randomFillSync(buffer);hash.update(buffer);await file.writeFile(buffer)}await file.sync()}
finally {await file.close()}
console.log(JSON.stringify({bytes:500*1048576,sha256:'sha256:'+hash.digest('hex')}))`]})
  assert.equal(generated.status, 'completed', JSON.stringify(generated))
  const processResult = generated.content as {exitCode: number; stdout: string}
  assert.equal(processResult.exitCode, 0)
  const expected = JSON.parse(processResult.stdout) as {bytes: number; sha256: string}
  assert.equal((await call("computer.read_media", {path: 'source.bin', mediaType: 'application/octet-stream'})).status, 'failed', 'Original whole-value path is the negative control')
  const retained = await call("files.retain", {path: 'source.bin', mediaType: 'application/octet-stream', filename: 'source.bin'})
  assert.equal(retained.status, 'completed', JSON.stringify(retained))
  const file = retained.content as {file: {$ref: string}; bytes: number; sha256: string}
  assert.equal(file.bytes, expected.bytes); assert.equal(file.sha256, expected.sha256)
  assert.ok(JSON.stringify(retained).length < 1000)
  const machineId = machine.id
  await rm(join(workspacePath, 'source.bin'))
  await machine.close(); machine = await open()
  assert.equal(machine.id, machineId)
  const offset = 250 * 1048576 - 11, length = 37
  const ranged = await call('files.read', {file: file.file, encoding: 'base64', offset, length})
  assert.equal(ranged.status, 'completed', JSON.stringify(ranged))
  const exported = await call("files.export", {file: file.file, path: 'restored.bin'})
  assert.equal(exported.status, 'completed', JSON.stringify(exported))
  const restoredHash = createHash('sha256')
  for await (const chunk of workspace.stream('restored.bin', expected.bytes, new AbortController().signal)) restoredHash.update(chunk)
  assert.equal('sha256:' + restoredHash.digest('hex'), expected.sha256)
  const token = randomBytes(32).toString('hex')
  server = new Host(machine, {token, limits: {calls: 4, steps: 12, concurrency: 2, timeout: 300000}}, clock)
  const url = await server.listen(), client = new Api({url, token}, fetch), signal = AbortSignal.timeout(300000)
  assert.equal((await fetch(url + '/files/' + encodeURIComponent(file.file.$ref))).status, 401)
  const sought = Buffer.concat(await Array.fromAsync(client.file(file.file.$ref, signal, {offset, length})))
  assert.deepEqual(sought, Buffer.from((ranged.content as {data: string}).data, 'base64'))
  const downloadHash = createHash('sha256')
  let downloaded = 0
  for await (const chunk of client.file(file.file.$ref, signal)) {downloaded += chunk.length; downloadHash.update(chunk)}
  assert.equal(downloaded, expected.bytes); assert.equal('sha256:' + downloadHash.digest('hex'), expected.sha256)
  await server.close()
  machine = await compose(join(directory, 'uploaded.sqlite'), [], 2)
  server = new Host(machine, {token, limits: {calls: 4, steps: 12, concurrency: 2, timeout: 300000}}, clock)
  const receiver = new Api({url: await server.listen(), token}, fetch)
  const uploaded = await receiver.retainFile(await openAsBlob(join(workspacePath, 'restored.bin'), {type: 'application/octet-stream'}), 'source.bin', AbortSignal.timeout(300000))
  assert.equal(uploaded.bytes, expected.bytes); assert.equal(uploaded.sha256, expected.sha256); assert.deepEqual(uploaded.file, file.file)
  assert.deepEqual(Buffer.concat(await Array.fromAsync(receiver.file(uploaded.file.$ref, signal, {offset, length}))), sought)
  const report = {directory, machineId, ...expected, root: file.file.$ref, observations, downloaded, seekBytes: sought.length,
    uploadedBytes: uploaded.bytes, receivingMachine: machine.id,
    sourceRemoved: true, reopened: true, peakRSS, peakHeap, elapsedMs: performance.now() - started,
    databaseBytes: (await stat(state)).size, scope: 'Real process, Control, SQLite History, scoped file Tools and authenticated HTTP client; no inference or media-quality claim.'}
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally {
  clearInterval(sampling)
  await server?.close(); await machine.close(); await computer.close(); await workspace.close()
}
