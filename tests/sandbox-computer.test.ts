import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn, spawnSync, type ChildProcess} from 'node:child_process'
import {createServer, connect, type Socket} from 'node:net'
import {createServer as createHttpServer} from 'node:http'
import {readContent} from '../machine/ports/content.ts'
import type {Json} from '../machine/memory/value.ts'
import {mkdtemp, mkdir, readFile, rm, symlink} from 'node:fs/promises'
import {tmpdir, homedir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {RemoteSandbox} from '../components/computer/sandbox.ts'
import {sandboxContract} from '../adapters/sandbox/connection.ts'
import {LocalComputerComponent} from '../components/computer/component.ts'
import {DockerContainerComponent} from '../components/container/component.ts'
import {PlaywrightBrowserComponent} from '../components/browser/component.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {ComponentRecord} from '../machine/components.ts'
import type {ComponentHost} from '../components/host.ts'

const clock = new SystemClock()

// The host's side of the contract without a container engine: one worker per
// admitted connection, with its own home, alive exactly as long as the stream.
async function sandboxHost(t: {after(fn: () => Promise<void>): void}, admitted: string, account: readonly string[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'berry-sandbox-host-')), socket = join(root, 'sandbox.sock'), home = join(root, 'home')
  await mkdir(home)
  const workers: ChildProcess[] = [], connections: Socket[] = []
  const server = createServer(connection => {
    connections.push(connection)
    connection.once('data', chunk => {
      const header = JSON.parse(chunk.toString('utf8'))
      if (header.contract !== sandboxContract || header.scope !== admitted) {
        connection.end(JSON.stringify({contract: sandboxContract, error: 'This machine is not placed on this host'}) + '\n'); return
      }
      if (header.port !== undefined) {
        const port = connect(header.port, '127.0.0.1', () => {
          connection.write(JSON.stringify({contract: sandboxContract, ready: true}) + '\n')
          connection.pipe(port); port.pipe(connection)
        })
        port.once('close', () => connection.destroy()); connection.once('close', () => port.destroy())
        return
      }
      const command = [...account, process.execPath, fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))]
      const worker = spawn(command[0]!, command.slice(1),
        {env: {PATH: process.env.PATH!, HOME: home, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')},
          stdio: ['pipe', 'pipe', 'ignore']})
      workers.push(worker)
      connection.write(JSON.stringify({contract: sandboxContract, ready: true}) + '\n')
      connection.pipe(worker.stdin); worker.stdout.pipe(connection)
      connection.once('close', () => worker.stdin.end())
      worker.once('close', () => connection.destroy())
    })
  })
  await new Promise<void>(resolve => server.listen(socket, resolve))
  t.after(async () => {
    for (const connection of connections) connection.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await Promise.all(workers.map(worker => worker.exitCode === null && worker.signalCode === null ? new Promise(resolve => worker.once('close', resolve)) : undefined))
    await rm(root, {recursive: true, force: true})
  })
  return {socket, home, workers, connections}
}

test('a hosted machine runs every program in its sandbox, connects only on first use and keeps credentials out of output', async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-machine-')), workspace = new Workspace(directory)
  const secrets = {version: 'fixture-secrets', use: async (name: string) => ({value: name === 'TOKEN' ? 'fixture-sandbox-credential' : '', version: '1'})}
  const computer = new LocalComputerResource('computer', {}, clock, secrets, undefined, undefined, workspace, [], new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(computer.durable, true); assert.equal(computer.sandboxed, true); assert.equal(computer.platform, 'linux')
  await computer.writeText('note.txt', 'Files stay with the machine\n', undefined, AbortSignal.timeout(5000))
  assert.equal(host.workers.length, 0, 'File access and construction start no sandbox')

  const fragments: string[] = []
  const finite = await computer.commands!.exec({command: process.execPath, args: ['-e',
    "process.stdout.write(require('os').homedir()+'\\n'+require('fs').readFileSync('note.txt','utf8'));process.stdout.write(process.env.TOKEN)"],
    environment: [{name: 'TOKEN', secret: 'TOKEN'}]},
  {id: 'finite-call', signal: AbortSignal.timeout(20000), port: {emit: async (event: {content: unknown}) => {fragments.push(JSON.stringify(event.content))}}} as never)
  assert.equal(finite.isError, false)
  const result = finite.content as {stdout: string; exitCode: number}
  assert.equal(result.exitCode, 0)
  const [home, note, rest] = result.stdout.split('\n')
  assert.equal(home, host.home, 'The program ran in the sandbox, not in this process tree')
  assert.notEqual(home, homedir())
  assert.equal(note, 'Files stay with the machine')
  assert.equal(rest, '[secret withheld]', 'The sandbox receives the value and withholds it from output')
  assert.ok(!fragments.join('').includes('fixture-sandbox-credential'))
  assert.equal(host.workers.length, 1)

  const yielded = await computer.commands!.exec({command: process.execPath, args: ['-e',
    "process.stdout.write('READY\\n');process.stdin.on('data',x=>{process.stdout.write('ECHO:'+x);process.exit(0)})"], timeout: 20000, yield_time_ms: 200},
  {id: 'session-call', signal: AbortSignal.timeout(20000)})
  assert.equal(yielded.isError, false)
  const receipt = yielded.content as {session_id: string; cursor: number}
  assert.equal(computer.resident, true, 'A live command keeps its machine awake')
  const written = await computer.commands!.write({session_id: receipt.session_id, after: receipt.cursor, chars: 'hello\n', yield_time_ms: 2000},
    {id: 'input-call', signal: AbortSignal.timeout(10000)})
  assert.match((written.content as {stdout: string}).stdout, /ECHO:hello/)
  for (const deadline = Date.now() + 5000; computer.resident && Date.now() < deadline;) await clock.wait(20)
  assert.equal(computer.resident, false)
  assert.equal(host.workers.length, 1, 'One sandbox serves the machine')
})

// A hosted sandbox runs as its storage owner's uid, which the image's account
// database does not name. A user namespace reproduces that account here.
test('a sandbox worker runs programs as an account the system does not name', {timeout: 60000}, async t => {
  const uid = 4242
  const named = spawnSync('getent', ['passwd', String(uid)]).status === 0
  const probe = spawnSync('unshare', ['--user', `--map-user=${uid}`, `--map-group=${uid}`, process.execPath, '-e', "require('os').userInfo()"], {encoding: 'utf8'})
  if (process.platform !== 'linux' || named || !/uv_os_get_passwd/.test(probe.stderr)) {t.skip('Needs an unprivileged user namespace for an unnamed uid'); return}
  const scope = randomUUID(), host = await sandboxHost(t, scope, ['unshare', '--user', `--map-user=${uid}`, `--map-group=${uid}`])
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-account-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, [], new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const ran = await computer.commands!.exec({command: process.execPath, args: ['-e', 'process.stdout.write(String(process.getuid()))']},
    {id: 'unnamed-account', signal: AbortSignal.timeout(20000)})
  assert.equal(ran.isError, false)
  assert.equal((ran.content as {stdout: string}).stdout, String(uid))
})

test('a lost sandbox ends its processes as unconfirmed and the next use starts a new one', async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-loss-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, [], new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const running = await computer.own('long', {command: process.execPath, args: ['-e', 'setTimeout(()=>{},20000)'], cwd: directory, timeout: 30000, bytes: 65536})
  host.connections[0]!.destroy()
  await assert.rejects(running.done, /unconfirmed/)
  const next = await computer.commands!.exec({command: process.execPath, args: ['-e', "process.stdout.write('again')"]}, {id: 'after-loss', signal: AbortSignal.timeout(20000)})
  assert.equal((next.content as {stdout: string}).stdout, 'again')
  assert.equal(host.workers.length, 2)
})

test('a sandbox host refuses a machine it does not hold, before any program starts', async t => {
  const host = await sandboxHost(t, randomUUID())
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-refused-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, [], new RemoteSandbox('computer', {socket: host.socket, scope: randomUUID()}, directory))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const refused = await computer.commands!.exec({command: process.execPath, args: ['-e', "require('fs').writeFileSync('ran','yes')"]}, {id: 'refused', signal: AbortSignal.timeout(10000)})
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /not placed on this host/)
  await assert.rejects(readFile(join(directory, 'ran')))
  assert.equal(host.workers.length, 0)
})

test('a hosted machine offers no native facility outside its sandbox', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-components-'))
  try {
    const host: ComponentHost = {clock, environment: {}, state: join(workspace, 'state.sqlite'), workspace: new Workspace(workspace),
      sandboxEndpoint: {socket: join(workspace, 'sandbox.sock'), scope: randomUUID()}}
    const record = (id: string, configuration = {}) => ({id, version: 1, selection: {package: {id}, configuration}}) as unknown as ComponentRecord
    assert.throws(() => (new DockerContainerComponent(host, record('docker-services'))).start(), /cannot bypass/)
    assert.throws(() => new PlaywrightBrowserComponent(host, record('playwright-browser', {cdpEndpoint: 'ws://127.0.0.1:9/devtools/browser/x'})),
      /browser is the one in its sandbox/)
    const computer = new LocalComputerComponent(host, record('computer'))
    const started = await computer.start({get: () => ({})} as never)
    const resource = started.resources![0] as LocalComputerResource
    assert.equal(resource.sandboxed, true)
    assert.match(resource.description, /isolated Linux sandbox/)
    await computer.close()
    await (host.workspace as Workspace).close()
  } finally {await rm(workspace, {recursive: true, force: true})}
})

test('a hosted machine\'s browser runs in its sandbox, keeps its profile there and ends with the connection', {timeout: 90000}, async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-browser-'))
  const page = createHttpServer((_request, response) => {response.setHeader('content-type', 'text/html'); response.end('<title>Sandbox page</title><h1>Seen from the sandbox</h1>')})
  await new Promise<void>(resolve => page.listen(0, '127.0.0.1', resolve))
  const workspace = new Workspace(directory)
  const component = new PlaywrightBrowserComponent({clock, environment: {}, state: join(directory, 'state.sqlite'), workspace,
    sandboxEndpoint: {socket: host.socket, scope}}, {id: 'browser', version: 1, selection: {package: {id: 'browser'}, configuration: {}}} as unknown as ComponentRecord)
  t.after(async () => {await component.close(); await workspace.close(); page.closeAllConnections(); await new Promise<void>(resolve => page.close(() => resolve())); await rm(directory, {recursive: true, force: true})})
  // A previous sandbox, with another host name, ended without releasing the profile.
  const profile = join(host.home, '.config', 'berry', 'browser')
  await mkdir(profile, {recursive: true})
  await symlink('ended-sandbox-35', join(profile, 'SingletonLock'))
  await symlink('13959436167516256705', join(profile, 'SingletonCookie'))
  await symlink('/tmp/org.chromium.Chromium.ended/SingletonSocket', join(profile, 'SingletonSocket'))
  await component.start()
  assert.equal(host.workers.length, 0, 'Starting the browser component starts no browser')
  const navigate = component.resource!.tools.find(tool => tool.definition.name === 'browser.navigate')!
  const result = await navigate.execute({url: `http://127.0.0.1:${(page.address() as {port: number}).port}/`} as Json, {id: 'navigate', signal: AbortSignal.timeout(60000)})
  assert.equal(result.isError, false, JSON.stringify(result.content))
  assert.match(readContent(result.content)!.parts.filter(part => 'text' in part).map(part => part.text).join('\n'), /Seen from the sandbox/)
  assert.equal(host.workers.length, 1, 'One sandbox connection carries the browser')
  await readFile(join(host.home, '.config', 'berry', 'browser', 'Local State'))
  await component.close()
  for (const deadline = Date.now() + 10000; host.workers.some(worker => worker.exitCode === null && worker.signalCode === null) && Date.now() < deadline;) await clock.wait(20)
  assert.ok(host.workers.every(worker => worker.exitCode !== null || worker.signalCode !== null), 'The sandbox browser ends with its connection')
})

test('an idle sandbox connection is released while the machine stays awake, and a finished session is read again', async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-idle-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, [], new RemoteSandbox('computer', {socket: host.socket, scope}, directory, 300))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const running = await computer.commands!.exec({command: process.execPath, args: ['-e', "setTimeout(()=>{process.stdout.write('FINISHED');process.exit(0)},800)"], timeout: 20000, yield_time_ms: 100},
    {id: 'durable-session', signal: AbortSignal.timeout(20000)})
  const receipt = running.content as {session_id: string}
  // A running process keeps its connection: the idle period passes while it runs.
  await clock.wait(600)
  assert.equal(host.workers.filter(worker => worker.exitCode === null && worker.signalCode === null).length, 1)
  for (const deadline = Date.now() + 10000; computer.resident && Date.now() < deadline;) await clock.wait(20)
  for (const deadline = Date.now() + 10000; host.workers.some(worker => worker.exitCode === null && worker.signalCode === null) && Date.now() < deadline;) await clock.wait(20)
  assert.ok(host.workers.every(worker => worker.exitCode !== null || worker.signalCode !== null), 'The idle connection is released')
  const read = await computer.commands!.write({session_id: receipt.session_id, after: 0, yield_time_ms: 100}, {id: 'read-after-rest', signal: AbortSignal.timeout(10000)})
  assert.equal(read.isError, false, JSON.stringify(read.content))
  assert.match((read.content as {stdout: string}).stdout, /FINISHED/, 'The durable owner\'s retained output is read through a new connection')
  assert.equal(host.workers.length, 2)
})
