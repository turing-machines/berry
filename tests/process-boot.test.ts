import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {processBoot, readProcessBoot, macProcessBoot} from '../components/computer/boot.ts'
import {ProcessOwners, ownerIdentity} from '../components/computer/owner.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {address} from '../machine/memory/value.ts'
import {createServer} from 'node:http'

const environment = Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))

test('local boot evidence is stable, bounded and does not expose the host machine identifier', async () => {
  const first = await processBoot(environment)
  assert.ok(first, 'A supported Linux, Windows or macOS host must supply actual boot evidence')
  assert.deepEqual(await processBoot(environment), first)
  assert.match(first.host, /^sha256:[a-f0-9]{64}$/)
  assert.deepEqual(readProcessBoot(first), first)
  assert.throws(() => readProcessBoot({...first, boot: '00000000-0000-0000-0000-000000000000'}))
  assert.throws(() => readProcessBoot({...first, host: 'another-host'}))
  assert.throws(() => ownerIdentity({token: 'a'.repeat(64), version: 'driver', context: {cwd: '.', deadline: null}, boot: {}}))
})

test('macOS boot evidence uses one platform UUID and the actual boot session, with no timestamp fallback', () => {
  const host = '6C07CFF9-8496-4B14-B663-4568989FD65F', boot = randomUUID()
  const registry = `+-o IOPlatformExpertDevice\n    "IOPlatformUUID" = "${host}"\n`
  const first = macProcessBoot(registry, boot.toUpperCase() + '\n')
  assert.equal(first.host, address(['darwin', host.replaceAll('-', '').toLowerCase()]))
  assert.equal(first.boot, boot)
  assert.deepEqual(macProcessBoot(registry, boot), first)
  assert.notEqual(macProcessBoot(registry, randomUUID()).boot, first.boot)
  for (const value of ['', 'volume-uuid', '00000000-0000-0000-0000-000000000000']) assert.throws(() => macProcessBoot(registry, value))
  for (const value of ['', registry + registry, registry.replace(host, 'abcd'), registry.replace(host, '00000000-0000-0000-0000-000000000000')])
    assert.throws(() => macProcessBoot(value, boot))
})

test('only a different boot of the same local host proves termination; retained bytes stay unchanged', async t => {
  const current = await processBoot(environment)
  assert.ok(current)
  const root = await mkdtemp(join(tmpdir(), 'berry-boot-evidence-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directory = join(root, address('website').slice(7))
  await mkdir(directory, {mode: 0o700})
  const identity = {token: 'a'.repeat(64), version: 'driver', context: {cwd: root, deadline: null}}
  const owners = new ProcessOwners(root, {version: 'driver', component: 'computer', directory: root, environment}, new SystemClock())
  for (const boot of [undefined, current, {...current, host: address('a different host'), boot: randomUUID()}]) {
    await writeFile(join(directory, 'owner.json'), JSON.stringify({...identity, ...(boot ? {boot} : {})}))
    assert.equal(await owners.termination('website'), undefined)
  }
  const previous = {...current, boot: randomUUID()}
  const original = JSON.stringify({...identity, boot: previous})
  await writeFile(join(directory, 'owner.json'), original)
  // Power loss can leave admission unfinished and no journal at all. Neither
  // is permission to repeat work on this boot, nor a reason to ignore another.
  await mkdir(join(directory, 'starting'))
  assert.deepEqual(await owners.termination('website'), {
    reason: 'The original local operating system boot ended; prior process effects remain unconfirmed',
    host: current.host, previousBoot: previous.boot, currentBoot: current.boot,
  })
  assert.equal(await readFile(join(directory, 'owner.json'), 'utf8'), original)
  await assert.rejects(readFile(join(directory, 'journal.json')), {code: 'ENOENT'})
  assert.equal((await owners.active()).size, 0, 'An ended boot cannot occupy a live process slot even without a final journal')
  await writeFile(join(directory, 'owner.json'), JSON.stringify({...identity, boot: current}))
  assert.equal((await owners.active()).size, 1, 'An unfinished start on this boot remains unconfirmed')
  await writeFile(join(directory, 'owner.json'), original)
  const foreign = new ProcessOwners(root, {version: 'another-driver', component: 'computer', directory: root, environment}, new SystemClock())
  await assert.rejects(foreign.termination('website'), /binding changed/)
  // An owner started under the binding's predecessor identity is still its own.
  const succeeded = new ProcessOwners(root, {version: 'succeeding-driver', component: 'computer', directory: root, environment}, new SystemClock(), 'driver')
  assert.equal((await succeeded.termination('website'))?.reason, 'The original local operating system boot ended; prior process effects remain unconfirmed')
  await assert.rejects(new ProcessOwners(root, {version: 'succeeding-driver', component: 'computer', directory: root, environment}, new SystemClock(), 'another-driver').termination('website'), /binding changed/)
})

test('copied process journals cannot send owner credentials or commands to a different boot localhost', async t => {
  const current = await processBoot(environment)
  assert.ok(current)
  const root = await mkdtemp(join(tmpdir(), 'berry-process-placement-'))
  let requests = 0, response: unknown
  const server = createServer((request, reply) => {
    requests++
    request.resume()
    reply.setHeader('x-berry-owner', 'a'.repeat(64))
    reply.setHeader('content-type', 'application/json')
    reply.end(JSON.stringify({value: response}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, {recursive: true, force: true})})
  const owners = new ProcessOwners(root, {version: 'driver', component: 'computer', directory: root, environment}, new SystemClock())
  for (const [name, boot, finished] of [
    ['current', current, true],
    ['foreign', {...current, host: address('foreign host')}, false],
    ['previous', {...current, boot: randomUUID()}, false],
    ['completed-copy', {...current, host: address('foreign host')}, true],
  ] as const) {
    const directory = join(root, address(name).slice(7))
    await mkdir(directory, {mode: 0o700})
    const identity = {token: 'a'.repeat(64), version: 'driver', port: (server.address() as {port: number}).port,
      context: {cwd: root, deadline: null}, boot}
    const observation = {stdout: 'retained output', stderr: '', cursor: 1, more: false,
      state: finished ? 'exited' : 'running', exitCode: finished ? 0 : null, signal: null, timedOut: false, truncated: false}
    const journal = {...identity, finished, offset: 0, observation, pages: [{after: 0, value: observation}]}
    const text = JSON.stringify(journal)
    response = journal
    await writeFile(join(directory, 'owner.json'), JSON.stringify(identity))
    await writeFile(join(directory, 'journal.json'), text)
    const before = requests, handle = await owners.attach(name)
    if (finished) {
      await handle.done
      assert.equal((await handle.read()).stdout, 'retained output')
      assert.equal(handle.cleanupFailure, undefined)
    } else {
      assert.equal((await handle.read()).state, 'unknown')
      await assert.rejects(handle.done, /unavailable/)
      await assert.rejects(handle.write('must not dispatch', false, AbortSignal.timeout(1000)), /no longer writable/)
      await assert.rejects(handle.stop(), /unavailable/)
    }
    assert.equal(requests - before, name === 'current' ? 1 : 0)
    assert.equal(await readFile(join(directory, 'journal.json'), 'utf8'), text)
  }
  const before = requests
  await assert.rejects(ProcessOwners.erase(root), /unconfirmed process owner/)
  assert.equal(requests, before, 'Reset must not contact copied localhost credentials either')
})
