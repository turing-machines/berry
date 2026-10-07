import {spawn, execFileSync} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import {mkdir, readFile, writeFile, readdir, symlink, realpath} from 'node:fs/promises'
import {createServer} from 'node:net'
import {join, resolve, dirname} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {runExperiment} from '../evals/runner.ts'
import {EvidenceReader} from '../evals/evidence.ts'
import assert from 'node:assert/strict'

const instance = 'acceptance-' + randomUUID().slice(0, 8)
const directory = resolve('cloud/.state/acceptance', instance), source = join(directory, 'cloud')
await mkdir(source, {recursive: true})
const files: Record<string, string> = {}
async function capture(path: string) {
  const original = resolve('cloud', path)
  const entries = await readdir(original, {withFileTypes: true}).catch(error => {if (error.code === 'ENOTDIR') return null; throw error})
  if (entries) {for (const entry of entries) {if (entry.isSymbolicLink()) throw new Error('Cloud acceptance source cannot contain symlinks'); await capture(join(path, entry.name))} return}
  const bytes = await readFile(original)
  files[path] = createHash('sha256').update(bytes).digest('hex')
  await mkdir(dirname(join(source, path)), {recursive: true}); await writeFile(join(source, path), bytes)
}
for (const path of ['src', 'scripts', 'migrations', 'client', 'package.json', 'package-lock.json']) await capture(path)
await symlink(await realpath('cloud/node_modules'), join(source, 'node_modules'), 'junction')
const identity = createHash('sha256').update(JSON.stringify(files)).digest('hex')
await writeFile(join(directory, 'cloud-source.json'), JSON.stringify({identity, commit: execFileSync('git', ['rev-parse', 'HEAD'], {cwd: 'cloud', encoding: 'utf8'}).trim(), files}))
const reservation = createServer()
await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
const address = reservation.address()
if (!address || typeof address === 'string') throw new Error('Could not select an isolated Cloud port')
await new Promise<void>(resolve => reservation.close(() => resolve()))
const cancellation = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => cancellation.abort())
const launch = () => spawn(process.execPath, ['scripts/dev.ts', instance], {cwd: source, stdio: ['ignore', 'pipe', 'pipe'],
  env: {...process.env, BERRY_CLOUD_DEV_STRIPE: '', BERRY_CLOUD_DEV_PORT: String(address.port), BERRY_CLOUD_DEV_EMAIL_VERIFICATION: 'manual'}})
let child = launch()
let diagnostics = '', overflow = false
const retain = (bytes: Buffer) => {
  if (overflow) return
  if (Buffer.byteLength(diagnostics) + bytes.length > 8388608) {
    overflow = true; cancellation.abort(new Error('Cloud diagnostics exceeded acceptance limit')); child.kill('SIGTERM'); return
  }
  diagnostics += bytes.toString()
}
const observe = () => {
  child.stdout!.on('data', retain); child.stderr!.on('data', retain)
  return new Promise<number | null>((resolve, reject) => {child.once('exit', resolve); child.once('error', reject)})
}
let exit = observe()
async function readiness() {
  const deadline = Date.now() + 120000
  let ready: {pid: number; origin: string; connection: string} | undefined
  while (!ready) {
    cancellation.signal.throwIfAborted()
    if (child.exitCode !== null) throw new Error('Isolated Cloud failed; inspect retained cloud.log')
    const value = await readFile(join(source, '.state/development', instance, 'ready.json'), 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
    if (value?.pid === child.pid) ready = value
    if (Date.now() >= deadline) throw new Error('Isolated Cloud readiness deadline exceeded')
    if (!ready) await delay(100)
  }
  return ready
}
try {
  const ready = await readiness()
  const result = await runExperiment({root: process.cwd(), scenario: 'evals/scenarios/cloud-local.ts', resource: 'eval-laptop', signal: cancellation.signal, timeoutMs: 360000,
    desktop: {directory: resolve(process.argv[2] ?? 'clients/desktop/release/win-unpacked'), node: process.env.BERRY_WINDOWS_NODE ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'},
    environment: {}, input: {origin: ready.origin, connection: ready.connection, instance, cloudSource: identity},
    onStart: path => console.log('Local Cloud evaluation: ' + path)})
  await writeFile(join(directory, 'result.json'), JSON.stringify(result))
  if (result.consecutive !== 1) throw new Error('Local Cloud desktop acceptance did not pass; inspect retained evaluation evidence')
  const evidence = await EvidenceReader.open(join(result.directory, 'trials/001/evidence'))
  type Quota = {unit: string; available: string; reserved: string; charged: string}
  const before = await evidence.json<{email: string; accountId: string; enrollmentId: string; quotas: Quota[]; periods: unknown}>('desktop/account-after')
  child.kill('SIGTERM'); assert.equal(await exit, 0)
  child = launch(); exit = observe()
  const reopened = await readiness()
  assert.equal(reopened.connection, ready.connection, 'Restart must preserve the accepted supplier policy identity')
  const login = await fetch(ready.origin + '/api/auth/sign-in/email', {method: 'POST', headers: {origin: ready.origin, 'content-type': 'application/json'},
    body: JSON.stringify({email: before.email, password: 'local-development-password'}), signal: cancellation.signal})
  assert.equal(login.status, 200)
  const token = login.headers.get('set-auth-token'); assert.ok(token); await login.body?.cancel()
  const headers = {authorization: 'Bearer ' + token}
  const accountResponse = await fetch(ready.origin + '/api/account', {headers, signal: cancellation.signal}); assert.equal(accountResponse.status, 200)
  const account = await accountResponse.json() as {account: {id: string}; quotas: Quota[]; periods: unknown}
  assert.equal(account.account.id, before.accountId)
  assert.deepEqual(account.quotas.map(({unit, available, reserved, charged}) => ({unit, available, reserved, charged})), before.quotas)
  assert.deepEqual(account.periods, before.periods, 'Restart must not issue another Free period')
  const enrollments = await (await fetch(ready.origin + '/api/enrollments', {headers, signal: cancellation.signal})).json() as {id: string}[]
  assert.ok(enrollments.some(enrollment => enrollment.id === before.enrollmentId))
  await writeFile(join(directory, 'restart.json'), JSON.stringify({passed: true, cloudSource: identity, accountId: before.accountId,
    enrollmentId: before.enrollmentId, quotas: account.quotas, periods: account.periods}), {mode: 0o600})
  console.log('PASS: desktop → machine → local Cloud → controlled supplier → quota settlement and retained restart')
} finally {
  if (child.exitCode === null) child.kill('SIGTERM')
  await exit; await writeFile(join(directory, 'cloud.log'), diagnostics, {mode: 0o600})
  console.log('Private Cloud source, state and diagnostics: ' + directory)
}
