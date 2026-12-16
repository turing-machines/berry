import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import fs, {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {processBoot, readProcessBoot, macProcessBoot} from '../adapters/computer/boot.ts'
import {processGroupRunning, processStart, terminateSubject} from '../adapters/process/process-identity.ts'
import {ProcessOwners} from '../adapters/computer/process-owners.ts'
import {ownerIdentity, OwnerJournal} from '../adapters/computer/owner.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Content} from '../runtime/memory/content.ts'
import {createServer} from 'node:http'
import {errorText} from '../utils/error.ts'

const environment = Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))

test('an unavailable identity recheck cannot confirm an orphaned process group has ended', {skip: process.platform !== 'linux'}, async t => {
  const pid = 41_000_001
  let reads = 0
  t.mock.method(fs, 'readFile', async (path: string) => {
    assert.equal(path, `/proc/${pid}/stat`)
    throw Object.assign(new Error('Process identity observation failed'), {code: reads++ === 0 ? 'ESRCH' : 'EACCES'})
  })
  t.mock.method(process, 'kill', (target: number, signal: NodeJS.Signals | 0) => {
    assert.equal(target, -pid)
    assert.equal(signal, 0, 'An unverified identity cannot authorize terminating the group')
    return true
  })
  syncBuiltinESMExports()
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports()})
  await assert.rejects(terminateSubject({pid, start: '100'}, new SystemClock()), /cannot verify the original process identity/)
  assert.equal(reads, 2, 'The unavailable observation follows an absent leader and a surviving group')
})

test('an exiting procfs entry cannot hide the next live process group member', {skip: process.platform !== 'linux'}, async t => {
  const group = 41000001
  t.mock.method(process, 'kill', (target: number, signal: number) => {
    assert.equal(target, -group)
    assert.equal(signal, 0)
    return true
  })
  t.mock.method(fs, 'readdir', async () => ['1', '2'])
  t.mock.method(fs, 'readFile', async (path: string) => {
    if (path === '/proc/1/stat') throw Object.assign(new Error('Process exited during read'), {code: 'ESRCH'})
    assert.equal(path, '/proc/2/stat')
    return `2 (live member) S 1 ${group} 2`
  })
  syncBuiltinESMExports()
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports()})
  assert.equal(await processGroupRunning(group), true)
})

test('macOS zombie process groups are confirmed ended while foreign live groups still refuse EPERM', {skip: process.platform !== 'darwin', timeout: 15000}, async t => {
  const holder = spawn('python3', ['-c', [
    'import subprocess, sys, time',
    'p = subprocess.Popen([sys.executable, "-c", "pass"], start_new_session=True)',
    'while True:',
    '    out = subprocess.check_output(["/bin/ps", "-o", "stat=", "-p", str(p.pid)], text=True).strip()',
    '    if out.startswith("Z"): break',
    '    time.sleep(0.02)',
    'print(p.pid, flush=True)',
    'time.sleep(30)',
  ].join('\n')], {stdio: ['ignore', 'pipe', 'inherit']})
  t.after(() => {holder.kill('SIGKILL')})
  const zombie = Number(await new Promise<string>((resolve, reject) => {
    holder.once('error', reject)
    holder.stdout.once('data', chunk => resolve(String(chunk).trim()))
  }))
  assert.throws(() => process.kill(-zombie, 0), {code: 'EPERM'})
  const start = await processStart(zombie)
  assert.ok(start)
  assert.equal(await processGroupRunning(zombie), false)
  assert.equal(await terminateSubject({pid: zombie, start}, new SystemClock()), 'ended')
  const foreign = execFileSync('/bin/ps', ['-axo', 'pgid=,uid=,stat='], {encoding: 'utf8', env: {PATH: '/usr/bin:/bin', LC_ALL: 'C'}})
    .trim().split('\n').map(line => line.trim().split(/\s+/))
    .map(([pgid, uid, stat]) => ({pgid: Number(pgid), uid: Number(uid), stat: stat ?? ''}))
    .find(row => row.pgid > 1 && row.uid !== process.geteuid?.() && !row.stat.startsWith('Z'))?.pgid
  assert.ok(foreign, 'Expected a live process group owned by another user')
  assert.throws(() => process.kill(-foreign, 0), {code: 'EPERM'})
  await assert.rejects(processGroupRunning(foreign), {code: 'EPERM'})
})

test('local boot evidence is stable, bounded and does not expose the host runtime identifier', async () => {
  const first = await processBoot(environment)
  assert.ok(first, 'A supported Linux, Windows or macOS host must supply actual boot evidence')
  assert.deepEqual(await processBoot(environment), first)
  assert.match(first.host, /^sha256:[a-f0-9]{64}$/)
  assert.deepEqual(readProcessBoot(first), first)
  assert.throws(() => readProcessBoot({...first, boot: '00000000-0000-0000-0000-000000000000'}))
  assert.throws(() => readProcessBoot({...first, host: 'another-host'}))
  assert.throws(() => ownerIdentity({role: 'command' as const, token: 'a'.repeat(64), version: 'driver', context: {cwd: '.', deadline: null}, boot: {}}))
})

test('macOS boot evidence uses one platform UUID and the actual boot session, with no timestamp fallback', () => {
  const host = '6C07CFF9-8496-4B14-B663-4568989FD65F', boot = randomUUID()
  const registry = `+-o IOPlatformExpertDevice\n    "IOPlatformUUID" = "${host}"\n`
  const first = macProcessBoot(registry, boot.toUpperCase() + '\n')
  assert.equal(first.host, new Content(['darwin', host.replaceAll('-', '').toLowerCase()], 128).ref)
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
  const directory = join(root, new Content('website', 128).ref.slice(7))
  await mkdir(directory, {mode: 0o700})
  const identity = {role: 'command' as const, token: 'a'.repeat(64), version: 'driver', context: {cwd: root, deadline: null}}
  const owners = new ProcessOwners(root, {version: 'driver', package: 'computer', directory: root, environment}, new SystemClock())
  for (const boot of [undefined, current, {...current, host: new Content('a different host', 128).ref, boot: randomUUID()}]) {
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
  await assert.rejects(readFile(join(directory, 'journal.sqlite')), {code: 'ENOENT'})
  assert.equal((await owners.active()).size, 0, 'An ended boot cannot occupy a live process slot even without a final journal')
  await writeFile(join(directory, 'owner.json'), JSON.stringify({...identity, boot: current}))
  assert.equal((await owners.active()).size, 1, 'An unfinished start on this boot remains unconfirmed')
  await writeFile(join(directory, 'owner.json'), original)
  const foreign = new ProcessOwners(root, {version: 'another-driver', package: 'computer', directory: root, environment}, new SystemClock())
  await assert.rejects(foreign.termination('website'), /binding changed/)
  await assert.rejects(foreign.attach('website'), /binding changed/)
  assert.equal(await readFile(join(directory, 'owner.json'), 'utf8'), original)
})

test('a lost owner occupies its slot until the recorded process group ends without supplying an exit result', {skip: process.platform === 'win32'}, async t => {
  const boot = await processBoot(environment)
  assert.ok(boot)
  const root = await mkdtemp(join(tmpdir(), 'berry-ended-group-'))
  const directory = join(root, new Content('interrupted', 128).ref.slice(7))
  const server = createServer()
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {detached: true})
  const closed = once(child, 'close')
  t.after(async () => {
    server.close()
    child.stdin.end()
    await closed
    await rm(root, {recursive: true, force: true})
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string' && child.pid)
  const start = await processStart(child.pid)
  assert.ok(start)
  const version = ProcessOwners.bindingVersion(ProcessOwners.identity('computer', undefined, undefined, root))
  const owners = new ProcessOwners(root, {version, package: 'computer', directory: root, environment}, new SystemClock())
  t.after(() => owners.close())
  for (let i = 1; i < ProcessOwners.maxCommands; i++)
    await mkdir(join(root, new Content('reserved-' + i, 128).ref.slice(7), 'starting'), {recursive: true, mode: 0o700})
  const launch = () => owners.start('other', {command: process.execPath, args: ['-e', 'process.stdout.write("ADMITTED")'],
    cwd: root, timeout: 5000, bytes: 4096}, [], [], t.signal)
  await mkdir(directory, {mode: 0o700})
  const identity = {role: 'command' as const, token: 'a'.repeat(64), version, boot, port: address.port, context: {cwd: root, deadline: null}}
  await writeFile(join(directory, 'owner.json'), JSON.stringify(identity))
  const journal = await OwnerJournal.create(directory, identity)
  try {
    journal.write({token: identity.token, version: identity.version, finished: false, offset: 0, subject: {pid: child.pid, start},
      observation: {state: 'running', stdout: '', stderr: '', cursor: 0, more: false, exitCode: null, signal: null, timedOut: false, truncated: false}})
  } finally {journal.close()}
  await new Promise<void>(resolve => server.close(() => resolve()))
  await assert.rejects(launch(), /Process capacity/)
  assert.equal(await processGroupRunning(child.pid), true, 'An inventory must not stop a surviving group')
  child.stdin.end()
  await closed
  const admitted = await launch()
  try {
    await admitted.done
    assert.equal((await admitted.read()).stdout, 'ADMITTED')
  } finally {await admitted.release?.()}
  assert.equal((await owners.active()).size, ProcessOwners.maxCommands - 1)
  const observed = await owners.attach('interrupted')
  try {
    await assert.rejects(observed.done, /unconfirmed/)
    assert.equal(observed.status.state, 'exited')
    assert.equal(observed.status.exitCode, null)
    assert.equal(observed.cleanupFailure, undefined)
    assert.equal((await owners.inspect('interrupted')).finished, false, 'An observation must not rewrite a command result')
  } finally {await observed.release?.()}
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
  const owners = new ProcessOwners(root, {version: 'driver', package: 'computer', directory: root, environment}, new SystemClock())
  for (const [name, boot, finished] of [
    ['current', current, true],
    ['foreign', {...current, host: new Content('foreign host', 128).ref}, false],
    ['previous', {...current, boot: randomUUID()}, false],
    ['completed-copy', {...current, host: new Content('foreign host', 128).ref}, true],
  ] as const) {
    const directory = join(root, new Content(name, 128).ref.slice(7))
    await mkdir(directory, {mode: 0o700})
    const identity = {role: 'command' as const, token: 'a'.repeat(64), version: 'driver', port: (server.address() as {port: number}).port,
      context: {cwd: root, deadline: null}, boot}
    const observation = {stdout: 'retained output', stderr: '', cursor: 1, more: false,
      state: finished ? 'exited' : 'running', exitCode: finished ? 0 : null, signal: null, timedOut: false, truncated: false}
    const journal = {...identity, finished, offset: 0, observation, pages: [{after: 0, value: observation}]}
    response = journal
    await writeFile(join(directory, 'owner.json'), JSON.stringify(identity))
    const stored = await OwnerJournal.create(directory, identity, t.signal)
    try {stored.write({...journal, observation: {...observation, stdout: ''}}, [{after: 0, cursor: 1, stdout: observation.stdout, stderr: ''}])}
    finally {stored.close()}
    const text = await readFile(join(directory, 'journal.sqlite'))
    const before = requests, handle = await owners.attach(name)
    if (finished) {
      await handle.done
      assert.equal((await handle.read()).stdout, 'retained output')
      assert.equal(handle.cleanupFailure, undefined)
    } else {
      const page = await handle.read()
      assert.equal(page.stdout, 'retained output')
      assert.equal(page.exitCode, null)
      await assert.rejects(handle.write('must not dispatch', false, AbortSignal.timeout(1000)), /no longer writable/)
      if (name === 'previous') {
        assert.equal(page.state, 'exited')
        await handle.stop()
        assert.equal(handle.cleanupFailure, undefined)
        await assert.rejects(handle.done, /prior process effects remain unconfirmed/)
      } else {
        assert.equal(page.state, 'unknown')
        await assert.rejects(handle.done, /unavailable/)
        await assert.rejects(handle.stop(), /unavailable/)
      }
    }
    assert.equal(requests - before, name === 'current' ? 1 : 0)
    assert.deepEqual(await readFile(join(directory, 'journal.sqlite')), text)
  }
  // The current local owner was exercised above. Reset now sees only copied
  // records, so even a confirmed copied receipt cannot contact this localhost.
  await rm(join(root, new Content('current', 128).ref.slice(7)), {recursive: true})
  const before = requests
  await assert.rejects(ProcessOwners.erase(root), error => {
    assert.match(errorText(error), /unconfirmed process owner/)
    return true
  })
  assert.equal(requests, before, 'Reset must not contact copied localhost credentials either')
  for (const name of ['foreign', 'completed-copy']) await rm(join(root, new Content(name, 128).ref.slice(7)), {recursive: true})
  await ProcessOwners.erase(root)
  assert.equal(requests, before)
})
