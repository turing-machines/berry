import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Services} from '../machine/services.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {address} from '../machine/memory/value.ts'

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
