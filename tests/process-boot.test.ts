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
})
