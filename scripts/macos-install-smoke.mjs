import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {readDesktopProcess} from '../clients/desktop/lifetime.ts'
import {inspectMacPackage, verifyMacPackage} from './macos-package.ts'

if (process.platform !== 'darwin') throw new Error('Run the native installation witness on an actual Mac')
const source = resolve(process.argv[2] ?? `clients/desktop/release/mac${process.arch === 'arm64' ? '-arm64' : ''}/Berry.app`)
const artifact = verifyMacPackage(source)
assert.equal(artifact.arch, process.arch)
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'berry-macos-install-')))
const destination = join(directory, 'Applications/Résumé 🍓 M-?.app'), profile = join(directory, 'profile/Résumé 🍓'), assembly = join(directory, 'machine.yaml')
const connection = join(profile, 'machine/connection.json')
const processFile = join(profile, 'desktop-process.json'), executable = join(destination, 'Contents/MacOS/Berry')
writeFileSync(assembly, 'packages: {berry/local-computer: {version: "3"}, berry/vault: {version: "1"}}\nentry: null\ncapabilities: []\npermissions: []\nlimits: {calls: 32, steps: 64, concurrency: 2, timeout: 30000}\n')
const report = {status: 'running', directory, source: artifact.identity}
console.log('macOS installation evidence: ' + directory)
function deliver(name) {
  const result = spawnSync('npm', ['run', 'desktop', '--', '--source', source, '--destination', destination,
    '--profile', profile, '--isolated', '--machine-config', assembly], {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 240000})
  writeFileSync(join(directory, name + '.log'), (result.stdout ?? '') + (result.stderr ?? ''))
  assert.equal(result.status, 0, 'Canonical delivery failed; inspect ' + name + '.log')
  assert.equal(inspectMacPackage(destination).identity, artifact.identity)
}
async function history(root) {
  const saved = JSON.parse(readFileSync(connection, 'utf8')), limit = 8 * 1024 * 1024
  const response = await fetch(saved.url + '/bundles' + (root ? '/' + encodeURIComponent(root) : '') + '?bytes=' + limit + '&values=10000',
    {headers: {authorization: 'Bearer ' + saved.token}, signal: AbortSignal.timeout(10000)})
  assert.equal(response.status, 200, 'The original running owner must export History')
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes.length <= limit, 'The private witness exceeded its History byte bound')
  const bundle = JSON.parse(bytes)
  assert.equal(bundle.version, 2)
  assert.equal(typeof bundle.root, 'string')
  if (root) assert.equal(bundle.root, root)
  return {root: bundle.root, values: bundle.values.length, bytes}
}
async function machine() {
  const saved = JSON.parse(readFileSync(connection, 'utf8'))
  const response = await fetch(saved.url + '/machine', {headers: {authorization: 'Bearer ' + saved.token}, signal: AbortSignal.timeout(5000)})
  assert.equal(response.status, 200)
  const value = await response.json()
  assert.equal(value.machineId, saved.machineId)
  return value.machineId
}
try {
  deliver('install')
  const first = await readDesktopProcess(processFile), machineId = await machine(), before = await history()
  assert.ok(first)
  assert.equal(first.executable, executable)
  const retained = join(profile, 'machine/retained-file-witness')
  writeFileSync(retained, 'Preserved private profile fixture', {flag: 'wx', mode: 0o600})
  deliver('update-running')
  const second = await readDesktopProcess(processFile)
  assert.ok(second)
  assert.notEqual(second.instance, first.instance, 'Update must stop the original shell and verify its replacement')
  assert.equal(second.executable, executable)
  assert.equal(second.artifactId, first.artifactId)
  assert.equal(await machine(), machineId)
  const after = await history(before.root)
  assert.deepEqual(after.bytes, before.bytes, 'The original immutable History root must retain its exact exported bytes')
  assert.equal(readFileSync(retained, 'utf8'), 'Preserved private profile fixture')
  assert.equal(verifyMacPackage(source).identity, artifact.identity)
  Object.assign(report, {status: 'passed', installed: artifact.identity, machineId,
    running: {executable: second.executable, artifactId: second.artifactId},
    retainedHistory: {root: before.root, values: before.values, bytes: before.bytes.length, sha256: createHash('sha256').update(before.bytes).digest('hex')}})
} catch (error) {
  Object.assign(report, {status: 'failed', error: error.message})
  throw error
} finally {
  try {
    const record = await readDesktopProcess(processFile)
    if (record?.executable === executable) {
      const result = spawnSync(executable, [`--user-data-dir=${profile}`, '--berry-quit'], {stdio: 'ignore', timeout: 15000,
        env: {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: profile}})
      assert.equal(result.status, 0, 'The witness must stop its own installed shell')
      const end = Date.now() + 30000
      while (existsSync(connection) && Date.now() < end) await delay(100)
      assert.equal(existsSync(connection), false, 'The owned backend must confirm exit')
    }
  } finally {writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')}
}
console.log(JSON.stringify(report))
