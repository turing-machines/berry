import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SystemClock} from '../adapters/clock/system.ts'
import {address} from '../machine/memory/value.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import type {Service} from '../machine/services.ts'
import type {ToolDefinition} from '../machine/control/tool-definition.ts'
import {native, processIOBytes} from '../components/computer/service.ts'
import {crashingHost, freePort, openHost, prepareSite, retained, retainedEntries, startSite, type Host} from './fixtures/service-supervision.ts'

// A service is desired state: once started it runs until it is explicitly
// stopped, through every kind of restart, and never as two live copies.
// Each witness runs real detached process owners and a real HTTP server.
const system = new SystemClock()

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-supervision-')), port = await freePort()
  await prepareSite(root)
  const hosts: Host[] = []
  const starts = async () => (await readFile(join(root, 'site', 'starts'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .map(line => line.split(' ').map(Number) as [number, number])
  t.after(async () => {
    for (const host of hosts.reverse()) await host.close().catch(() => {})
    for (const [pid, owner] of await starts()) for (const id of [pid, owner]) {try {process.kill(id, 'SIGKILL')} catch {}}
    await rm(root, {recursive: true, force: true})
  })
  const open = async (records?: readonly string[], before?: Parameters<typeof openHost>[3]) => {
    const host = await openHost(root, records, undefined, before); hosts.push(host); return host
  }
  const serves = async () => {
    try {return await (await fetch(`http://127.0.0.1:${port}/`, {signal: AbortSignal.timeout(2000)})).text()} catch {return undefined}
  }
  const until = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, what: string): Promise<T> => {
    let value!: T
    for (let attempt = 0; attempt < 600; attempt++) {
      value = await read()
      if (accept(value)) return value
      await system.wait(50)
    }
    assert.fail(`${what}: ${JSON.stringify(value)}`)
  }
  const record = (host: Host, id: string) => host.services.record(id) as Promise<Service>
  const owner = (id: string, incarnation = 0) => join(root, 'owners', address(incarnation ? `${id}/incarnation/${incarnation}` : id).slice(7))
  return {root, port, open, serves, starts, until, record, owner}
}

const alive = (pid: number) => {try {process.kill(pid, 0); return true} catch {return false}}

test('a host crash reattaches the surviving service without launching another copy', async t => {
  const f = await fixture(t)
  const crashed = await crashingHost(f.root, f.port)
  const [[original]] = await f.starts() as [[number, number]]
  const next = await f.open(crashed.records)
  const restored = await f.until(() => f.record(next, crashed.id), service => service.status === 'running', 'reattached')
  assert.equal(restored.incarnation ?? 0, 0, 'The original process is attached, not replaced')
  assert.equal(await f.serves(), `up ${original}`)
  assert.equal((await f.starts()).length, 1, 'Nothing was launched again')
})

test('a service that exits while its host is down runs again as a new incarnation on the next start', async t => {
  const f = await fixture(t)
  const crashed = await crashingHost(f.root, f.port)
  const [[original]] = await f.starts() as [[number, number]]
  process.kill(original, 'SIGKILL')
  await f.until(async () => alive(original), value => !value, 'original exited')
  await f.until(async () => JSON.parse(await readFile(join(f.owner(crashed.id), 'journal.json'), 'utf8')).finished, value => value === true, 'owner finished')
  const next = await f.open(crashed.records)
  const restored = await f.until(() => f.record(next, crashed.id), service => service.status === 'running' && (service.incarnation ?? 0) > 0, 'restarted')
  assert.equal(restored.incarnation, 1)
  const [, [successor]] = await f.starts() as [[number, number], [number, number]]
  assert.equal(await f.serves(), `up ${successor}`)
  assert.equal((await f.starts()).length, 2)
})

test('an owner and its service killed on the same boot are restarted once their end is proven', async t => {
  const f = await fixture(t)
  // While the host keeps running, it converges on its own.
  const host = await f.open()
  const id = await startSite(host, f.port)
  const [[first, firstOwner]] = await f.starts() as [[number, number]]
  for (const pid of [firstOwner, first]) process.kill(pid, 'SIGKILL')
  const live = await f.until(() => f.record(host, id), service => service.status === 'running' && service.incarnation === 1, 'restarted by the running host')
  assert.equal(live.desired, 'running')
  const [, [second]] = await f.starts() as [[number, number], [number, number]]
  assert.equal(await f.serves(), `up ${second}`)
  // When the host dies too, the next host proves the end and restarts it.
  await host.close()
  const crashed = await crashingHost(f.root, f.port)
  const [, , [third, thirdOwner]] = await f.starts() as [unknown, unknown, [number, number]]
  for (const pid of [thirdOwner, third]) process.kill(pid, 'SIGKILL')
  const next = await f.open(crashed.records)
  const restored = await f.until(() => f.record(next, crashed.id), service => service.status === 'running' && service.incarnation === 1, 'restarted after host crash')
  assert.equal(restored.desired, 'running')
  assert.equal(await f.serves(), `up ${(await f.starts())[3]![0]}`)
  assert.equal((await f.starts()).length, 4, 'Exactly one launch per proven end')
})

test('a service whose owner died while the service kept running is terminated before its successor starts', {skip: process.platform === 'win32'}, async t => {
  const f = await fixture(t)
  const crashed = await crashingHost(f.root, f.port)
  const [[original, owner]] = await f.starts() as [[number, number]]
  process.kill(owner, 'SIGKILL')
  await f.until(async () => alive(owner), value => !value, 'owner exited')
  assert.equal(await f.serves(), `up ${original}`, 'The orphaned service still holds its port')
  const next = await f.open(crashed.records)
  await f.until(() => f.record(next, crashed.id), service => service.status === 'running' && service.incarnation === 1, 'successor running')
  assert.equal(alive(original), false, 'The orphan was terminated')
  const [, [successor]] = await f.starts() as [[number, number], [number, number]]
  assert.equal(await f.serves(), `up ${successor}`)
  assert.equal((await f.starts()).length, 2)
})

test('a service from an earlier operating system boot is restarted, whatever restore flag it retains', async t => {
  const f = await fixture(t)
  const crashed = await crashingHost(f.root, f.port)
  const [[original, owner]] = await f.starts() as [[number, number]]
  for (const pid of [owner, original]) process.kill(pid, 'SIGKILL')
  // A reboot leaves the launch identity of the previous kernel boot.
  const path = join(f.owner(crashed.id), 'owner.json'), identity = JSON.parse(await readFile(path, 'utf8'))
  assert.ok(identity.boot, 'The launch records its boot')
  await writeFile(path, JSON.stringify({...identity, boot: {...identity.boot, boot: randomUUID()}}))
  // The person's site was retained with restore:false by an earlier release.
  const next = await f.open(await retained(crashed.records, service => ({...service, restore: false})))
  const restored = await f.until(() => f.record(next, crashed.id), service => service.status === 'running' && service.incarnation === 1, 'restarted after reboot')
  assert.equal(restored.desired, 'running')
  assert.equal((await f.starts()).length, 2)
  assert.match(await f.serves() ?? '', /^up /)
})

test('a site retained with restore:false serves again after an orderly restart', async t => {
  const f = await fixture(t)
  const first = await f.open()
  const id = await startSite(first, f.port)
  await first.close()
  assert.equal(await f.serves(), undefined, 'An orderly quit stops the site')
  const next = await f.open(await retained(await first.image(), service => ({...service, restore: false})))
  const restored = await f.until(() => f.record(next, id), service => service.status === 'running', 'served again')
  assert.equal(restored.incarnation, 1)
  assert.match(await f.serves() ?? '', /^up /)
  assert.equal((await f.starts()).length, 2)
})

test('a crash-looping service restarts with growing delays and a visible reason until it is stopped', async t => {
  const f = await fixture(t)
  // Services' restart delays are observed and shortened; process time is real.
  const waits: number[] = []
  const clock = new class extends SystemClock {
    override async wait(milliseconds: number, signal?: AbortSignal) {
      if (milliseconds < 1000) return super.wait(milliseconds, signal)
      waits.push(milliseconds)
      return super.wait(20, signal)
    }
  }()
  const host = await openHost(f.root, [], clock)
  t.after(() => host.close())
  await writeFile(join(f.root, 'site', 'crash.mjs'), `import {appendFileSync} from 'node:fs'
appendFileSync('crashes', Date.now() + '\\n')
process.exit(3)`)
  const binding = host.hosting.bindings.find(binding => binding.id === 'machine.service.start')!
  if (!('tool' in binding)) throw new Error('Missing machine.service.start')
  const receipt = await binding.tool.execute({name: 'Crash loop', command: 'node', args: ['crash.mjs'], cwd: 'site'}, {id: 'crash-loop', signal: AbortSignal.timeout(60000)}) as unknown as {content: Service}
  const crashes = async () => (await readFile(join(f.root, 'site', 'crashes'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length
  await f.until(crashes, count => count >= 6, 'six attempts')
  // Between attempts the failure is the observation, with its next attempt.
  const looping = await f.until(() => f.record(host, receipt.content.id), service => service.status === 'failed' && (service.restarts ?? 0) >= 4, 'backing off')
  assert.equal(looping.desired, 'running')
  assert.match(looping.reason ?? '', /^Service exited with 3\. Services restarts it in \d+ s$/, 'The reason says why and when')
  const delays = waits.slice(0, 5)
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000], 'Delays double from one second')
  const stopped = await host.services.stop(receipt.content.id)
  assert.equal(stopped.desired, 'stopped')
  const count = await crashes(), observed = waits.length
  await system.wait(500)
  assert.equal(await crashes(), count, 'A stop ends the loop')
  assert.equal(waits.length, observed, 'No restart is scheduled after a stop')
})

test('an explicit stop is never undone by an orderly restart, a host crash or a reboot', async t => {
  const f = await fixture(t)
  const first = await f.open()
  const id = await startSite(first, f.port)
  const stopped = await first.services.stop(id)
  assert.deepEqual([stopped.desired, stopped.status], ['stopped', 'stopped'])
  // The History image a crash right after the stop would leave.
  const image = await first.image()
  await first.close()
  for (const records of [image, await first.image()]) {
    const next = await f.open(records)
    await system.wait(300)
    assert.deepEqual([(await f.record(next, id)).desired, (await f.record(next, id)).status], ['stopped', 'stopped'])
    await next.close()
  }
  // The same retained stop after an earlier boot.
  const path = join(f.owner(id), 'owner.json'), identity = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({...identity, boot: {...identity.boot, boot: randomUUID()}}))
  const rebooted = await f.open(image)
  await system.wait(300)
  assert.equal((await f.record(rebooted, id)).desired, 'stopped')
  assert.equal(await f.serves(), undefined)
  assert.equal((await f.starts()).length, 1, 'Nothing was started again')
})

test('a service and an agent Target accepted under the predecessor contract text keep working after the contract changes', async t => {
  const f = await fixture(t)
  const first = await f.open()
  // The predecessor identity hashed that day's Tool text with the very same
  // execution fields; History retains it as the driver's constructor input.
  const predecessor: ToolDefinition = {...native, description: 'An earlier contract text of machine.service.start.',
    input: {...native.input!, properties: {...native.input!.properties, restore: {type: 'boolean'}}}}
  const descriptor = {implementation: 'process-service-v2', workspace: first.workspace.version, computer: first.computer.version, durable: first.computer.durable,
    grants: null, authority: 'admitted-recipient', bytes: processIOBytes, inputBytes: processIOBytes, diagnostics: 1024, io: true, definition: predecessor}
  const memory = new Memory()
  await first.machine.admit(exportBundle(memory, memory.put(descriptor)))
  const version = address(descriptor), url = `http://127.0.0.1:${f.port}/`
  await first.close()
  // A service that release started and stopped in order, as its History holds it.
  const id = 'service:' + address('earlier-site-call').slice(7)
  const image = await retainedEntries(await first.image(), services => [...services, {id, name: 'Earlier site', driver: 'process', binding: version,
    configuration: {name: 'Earlier site', command: 'node', args: ['serve.mjs', String(f.port)], cwd: 'site', url, restore: false},
    restore: false, desired: 'running', status: 'stopped'}])
  // An installed agent pinned that release's start Target.
  const captured = {implementation: 'hosting-v1', definition: predecessor, driver: version}
  let target: Awaited<ReturnType<Host['hosting']['delegated']>>['bindings'][number] | undefined
  const next = await f.open(image, async hosting => {
    const reproduced = await hosting.delegated([], captured)
    reproduced.activate?.()
    target = reproduced.bindings.find(binding => binding.id === 'machine.service.start')
  })
  const restored = await f.until(() => f.record(next, id), service => service.status === 'running', 'earlier service running')
  assert.deepEqual([restored.binding, restored.incarnation], [version, 1], 'The exact accepted identity runs the next incarnation')
  assert.match(await f.serves() ?? '', /^up /)
  assert.equal(target?.version, address(captured), 'The pinned Target is reproduced exactly')
  assert.ok(target && 'tool' in target)
  assert.equal(target.tool.definition.description, predecessor.description)
  await next.services.stop(id)
  // The reproduced Target accepts its retired input; the service is kept running all the same.
  const receipt = await target.tool.execute({name: 'Copy', command: 'node', args: ['serve.mjs', String(f.port)], cwd: 'site', url, restore: false},
    {id: 'copy-call', signal: AbortSignal.timeout(60000)}) as unknown as {isError: boolean; content: Service}
  assert.equal(receipt.isError, false, JSON.stringify(receipt.content))
  assert.deepEqual([receipt.content.binding, receipt.content.status, receipt.content.temporary], [version, 'running', undefined])
  // The current Tool no longer offers the retired input.
  const current = next.hosting.bindings.find(binding => binding.id === 'machine.service.start')!
  assert.ok('tool' in current && current.version !== target.version)
  assert.equal('restore' in (current.tool.definition.input!.properties as object), false)
})

test('a service accepted while its Computer was named by its launch environment keeps working', async t => {
  const f = await fixture(t)
  const first = await f.open()
  // The very same execution fields; the Computer is named by the identity it
  // had while its search path was part of it, as History retains it.
  const descriptor = {implementation: 'process-service-v3', workspace: first.workspace.version, computer: first.computer.predecessor, durable: first.computer.durable,
    grants: null, authority: 'admitted-recipient', bytes: processIOBytes, inputBytes: processIOBytes, diagnostics: 1024, io: true}
  assert.notEqual(first.computer.predecessor, first.computer.version)
  const memory = new Memory()
  await first.machine.admit(exportBundle(memory, memory.put(descriptor)))
  const version = address(descriptor), url = `http://127.0.0.1:${f.port}/`
  await first.close()
  const id = 'service:' + address('environment-named-site-call').slice(7)
  const image = await retainedEntries(await first.image(), services => [...services, {id, name: 'Environment-named site', driver: 'process', binding: version,
    configuration: {name: 'Environment-named site', command: 'node', args: ['serve.mjs', String(f.port)], cwd: 'site', url},
    desired: 'running', status: 'stopped'}])
  const next = await f.open(image)
  const restored = await f.until(() => f.record(next, id), service => service.status === 'running', 'environment-named service running')
  assert.deepEqual([restored.binding, restored.incarnation], [version, 1], 'The accepted identity runs the next incarnation')
  assert.match(await f.serves() ?? '', /^up /)
  await next.services.stop(id)
})
