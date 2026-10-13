import assert from 'node:assert/strict'
import {copyFile, mkdtemp, readFile, writeFile, link, rename, rm} from 'node:fs/promises'
import {join, resolve, dirname, win32} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL, fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {spawn} from 'node:child_process'
import {guardWorkload} from './workload.ts'

// A disposable native-filesystem witness. The supplied original is only copied;
// no process or live profile is opened. Launch under the existing workload owner.
const [distribution, original, output, ...extra] = process.argv.slice(2)
if (!distribution || !original || !output || extra.length)
  throw Error('Usage: repack-history-check.mjs <distribution> <schema-1-snapshot> <new-report.json>')
await guardWorkload()
if (process.platform !== 'win32') {
  const {prepareDesktop, retainDesktop, hostPath, windowsPath, windowsArgument} = await import('../evals/windows/platform.ts')
  const root = fileURLToPath(new URL('..', import.meta.url))
  const desktop = await prepareDesktop(root, resolve(distribution), '/mnt/c/Berry/resources/runtime/node/node.exe', join(root, 'clients/app/node_modules'))
  const release = await retainDesktop(desktop, dirname(resolve(output)))
  try {
    const command = [desktop.node, windowsPath(fileURLToPath(import.meta.url)),
      win32.dirname(desktop.executable),
      windowsPath(resolve(original)), windowsPath(resolve(output))].map(windowsArgument).join(' ')
    const child = spawn(hostPath(desktop.job), ['120000', desktop.root, command,
      ...(process.env.BERRY_WORKLOAD_ID ? [process.env.BERRY_WORKLOAD_TELEMETRY, process.env.BERRY_WORKLOAD_SESSION] : [])],
      {stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true, timeout: 150000})
    const code = await new Promise((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
    if (code !== 0) throw Error('Native history replacement witness failed: ' + code)
  } finally {await release()}
  process.exit(0)
}
const load = path => import(pathToFileURL(join(distribution, 'resources/runtime/host', path)).href)
const [{repackHistory}, {FileStore}, {RuntimeCompatibility}] = await Promise.all([
  'composition/history-repack.ts', 'adapters/stores/file.ts', 'composition/runtime-compatibility.ts'].map(load))
const artifact = 'sha256:' + createHash('sha256').update(await readFile(join(distribution, '.berry-desktop-files.json'))).digest('hex')
const directory = await mkdtemp(join(tmpdir(), 'berry-history-repacking-'))
const source = join(directory, 'machine.sqlite'), candidate = source + '.candidate', backup = source + '.original'
let guard
try {
  await copyFile(original, source)
  const digest = path => readFile(path).then(bytes => createHash('sha256').update(bytes).digest('hex'))
  const before = await digest(source)
  const conversion = await repackHistory(source, candidate)
  const reader = await RuntimeCompatibility.open(candidate)
  const inspection = reader.inspect(artifact)
  await reader.close()
  await writeFile(source + '.lock', '')
  guard = new DatabaseSync(source + '.lock', {readOnly: true})
  guard.exec('BEGIN'); guard.prepare('SELECT name FROM sqlite_schema').all()
  await link(source, backup)
  await rename(candidate, source)
  assert.equal(await digest(backup), before)
  assert.equal(await digest(original), before)
  const refused = new FileStore(source)
  await assert.rejects(refused.boundaries(), /lock|locked|writer/i)
  await refused.close().catch(() => {})
  guard.close(); guard = undefined
  const reopened = await RuntimeCompatibility.open(source)
  try {assert.deepEqual(reopened.inspect(artifact), inspection)} finally {await reopened.close()}
  const report = {artifact, platform: process.platform, conversion, inspection, exactOriginal: before,
    atomicReplacement: true, writerExcludedAcrossReplacement: true, originalUnchanged: true}
  await writeFile(output, JSON.stringify(report, null, 2), {flag: 'wx', mode: 0o600})
  console.log(JSON.stringify({artifact, verified: true, revision: inspection.revision}))
} finally {guard?.close(); await rm(directory, {recursive: true, force: true})}
