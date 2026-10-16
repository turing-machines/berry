import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {delimiter, dirname, join} from 'node:path'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Services, type Service} from '../machine/services.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {address} from '../machine/memory/value.ts'
import {compose} from '../composition/compose.ts'
import {Hosting} from '../composition/hosting.ts'

// A desktop update stops Berry with its own Quit and starts the new release on
// the same History and process owners. The person's site, started the way the
// Assistant starts one (no restore flag), must serve again afterwards; on the
// way every incarnation has a definite receipt, and none is launched twice.
test('a site started without a restore flag serves again after an orderly host restart, with a definite receipt for each incarnation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-site-restart-')), ownerRoot = join(root, 'owners')
  // As composition/desktop-host.ts: `node` names the host's own executable.
  const environment = {...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])),
    PATH: dirname(process.execPath) + delimiter + (process.env.PATH ?? '')}
  const clock = new SystemClock(), workspace = new Workspace(root)
  await mkdir(join(root, 'site'))
  await writeFile(join(root, 'site', 'serve.mjs'), `import {appendFileSync} from 'node:fs'
import {createServer} from 'node:http'
appendFileSync('starts', 'once\\n')
createServer((request, response) => response.end('Amber Sector')).listen(Number(process.argv[2]), '127.0.0.1')`)
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
  const port = (reservation.address() as {port: number}).port, url = `http://127.0.0.1:${port}/`
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  const opened: {close(): Promise<void>}[] = []
  t.after(async () => {for (const host of opened.reverse()) await host.close().catch(() => {}); await workspace.close(); await rm(root, {recursive: true, force: true})})
  const open = async (store: MemoryStore) => {
    const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, ownerRoot)
    let hosting!: Hosting
    const machine = await compose(store, machine => {
      hosting = new Hosting(machine, clock, [new ProcessServiceDriver(machine, clock, workspace, computer)])
      return hosting.bindings
    }, 2)
    await hosting.resource.open!()
    let closing: Promise<void> | undefined
    const host = {hosting, close: () => closing ??= (async () => {try {await hosting.close()} finally {await machine.close(); await computer.close()}})()}
    opened.push(host)
    return host
  }
  const serves = async () => {
    try {return await (await fetch(url, {signal: AbortSignal.timeout(2000)})).text()} catch {return undefined}
  }
  const store = new MemoryStore(), first = await open(store)
  const start = first.hosting.bindings.find(binding => binding.id === 'machine.service.start')!
  if (!('tool' in start)) throw new Error('Missing machine.service.start')
  const receipt = await start.tool.execute({name: 'Amber Sector', command: 'node', args: ['serve.mjs', String(port)], cwd: 'site', url},
    {id: 'assistant-site-call', signal: new AbortController().signal}) as {isError: boolean; content: Service & {ready: boolean}}
  assert.equal(receipt.isError, false, JSON.stringify(receipt.content))
  assert.equal(receipt.content.ready, true)
  assert.equal(await serves(), 'Amber Sector')
  const id = receipt.content.id

  // The application's Quit: Services stops the site and records that it stopped.
  await first.close()
  assert.equal(await serves(), undefined, 'An orderly host shutdown stops the site')
  const stopped = (await first.hosting.services.record(id))!
  assert.deepEqual({status: stopped.status, desired: stopped.desired, incarnation: stopped.incarnation ?? 0}, {status: 'stopped', desired: 'running', incarnation: 0})

  // The next release opens the same History and process owners.
  const second = await open(new MemoryStore(await Array.fromAsync(store.read())))
  const restored = (await second.hosting.services.record(id))!
  assert.equal(restored.status, 'running', JSON.stringify(restored))
  assert.equal(restored.incarnation, 1)
  assert.equal(await serves(), 'Amber Sector')
  assert.equal(await readFile(join(root, 'site', 'starts'), 'utf8'), 'once\nonce\n', 'One fresh incarnation, never a replay of the stopped one')
  assert.equal(restored.restore, true, 'Only an explicit restore:false marks a temporary check')
  const predecessor = JSON.parse(await readFile(join(ownerRoot, address(id).slice(7), 'journal.json'), 'utf8'))
  assert.deepEqual({finished: predecessor.finished, state: predecessor.observation.state}, {finished: true, state: 'exited'})
  await second.close()
  assert.equal((await second.hosting.services.record(id))!.status, 'stopped')
})

test('a website resumes accepted restore intent after local boot termination without overwriting its old process receipt', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-website-restoration-')), ownerRoot = join(root, 'owners')
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
  const clock = new SystemClock(), workspace = new Workspace(root)
  const store = new MemoryStore(), history = await History.open(store, () => 'website')
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, ownerRoot)
  const content = {export: async () => {throw new Error('This workspace website has no captured program')}}
  const first = new Services(new State(history), [new ProcessServiceDriver(content, clock, workspace, computer)])
  let next: Services | undefined, restoredHistory: History | undefined, replacement: LocalComputerResource | undefined
  t.after(async () => {
    await next?.close(); await replacement?.close(); await restoredHistory?.close()
    await first.close(); await computer.close(); await history.close(); await workspace.close()
    await rm(root, {recursive: true, force: true})
  })
  const configuration = {name: 'Cairn fixture', command: process.execPath, args: ['-e', `
    const fs = require('node:fs'), http = require('node:http')
    fs.appendFileSync('starts', 'once\\n')
    const server = http.createServer((req, res) => res.end('site and API remain private'))
    server.listen(0, '127.0.0.1', () => fs.writeFileSync('endpoint', String(server.address().port)))
  `], restore: true}
  const original = await first.start(configuration.name, 'process', configuration, true, 'original-website-call')
  const responds = async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        const port = await readFile(join(root, 'endpoint'), 'utf8')
        assert.equal(await (await fetch('http://127.0.0.1:' + port, {signal: AbortSignal.timeout(1000)})).text(), 'site and API remain private')
        return
      } catch (error) {if (attempt > 100) throw error; await clock.wait(20, t.signal)}
    }
  }
  await responds()
  const crashed = await Array.fromAsync(store.read()), directory = join(ownerRoot, address(original.id).slice(7))
  const identity = JSON.parse(await readFile(join(directory, 'owner.json'), 'utf8'))
  const journal = await readFile(join(directory, 'journal.json'), 'utf8')
  assert.ok(identity.boot, 'The actual local launch records its boot before dispatch')
  await first.close(); await computer.close(); await history.close()
  await rm(join(root, 'endpoint'))
  // This fixture supplies an old kernel identity; it never reboots the host.
  // The actual previous process is joined before reconstructing its crash image.
  identity.boot.boot = randomUUID()
  const previous = JSON.stringify(identity)
  await writeFile(join(directory, 'owner.json'), previous)
  await writeFile(join(directory, 'journal.json'), journal)
  restoredHistory = await History.open(new MemoryStore(crashed), () => 'unused')
  replacement = new LocalComputerResource('computer', environment, clock, undefined, undefined, ownerRoot)
  next = new Services(new State(restoredHistory), [new ProcessServiceDriver(content, clock, workspace, replacement)])
  await next.open(); await responds()
  assert.equal((await next.record(original.id))?.incarnation, 1)
  assert.equal((await next.record(original.id))?.status, 'running')
  assert.equal(await readFile(join(root, 'starts'), 'utf8'), 'once\nonce\n')
  assert.equal(await readFile(join(directory, 'owner.json'), 'utf8'), previous)
  assert.equal(await readFile(join(directory, 'journal.json'), 'utf8'), journal)
  const current = JSON.parse(await readFile(join(ownerRoot, address(original.id + '/incarnation/1').slice(7), 'owner.json'), 'utf8'))
  assert.notEqual(current.token, identity.token)
  assert.notEqual(current.boot.boot, identity.boot.boot)
  assert.equal(current.boot.host, identity.boot.host)
})
