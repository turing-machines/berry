import {chromium} from 'playwright-core'
import {PreparedFile} from '../runtime/memory/file.ts'
import {Processes} from '../adapters/computer/processes.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {connect} from 'node:net'
import {createServer as createHttpServer} from 'node:http'
import {mkdtemp, mkdir, readFile, realpath, rm, symlink} from 'node:fs/promises'
import {readFileSync, readdirSync} from 'node:fs'
import {tmpdir, homedir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {RemoteSandbox} from '../adapters/computer/sandbox.ts'
import {SandboxConnection} from '../adapters/sandbox/connection.ts'
import {sandboxHost} from './fixtures/sandbox-host.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'

const clock = new SystemClock()


test('concurrent sandbox browser uses share one tunnel and withdrawal closes that exact listener', {timeout: 60000}, async t => {
  const arrived = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>()
  const scope = randomUUID(), host = await sandboxHost(t, scope, [], {arrived: arrived.resolve, ready: ready.promise})
  t.after(() => ready.resolve())
  const owner = new SandboxConnection('browser', {socket: host.socket, scope}, host.home)
  t.after(() => owner.close())
  const endpoints = await Promise.all([owner.browser(), owner.browser(), owner.browser()])
  const endpoint = new URL(endpoints[0]!)
  const pending = connect({host: endpoint.hostname, port: Number(endpoint.port), signal: t.signal})
  t.after(() => pending.destroy())
  const disconnected = new Promise<void>((resolve, reject) => {pending.once('close', () => resolve()); pending.once('error', reject)})
  await arrived.promise
  const remote = host.connections.at(-1)!
  const released = new Promise<void>(resolve => remote.once('close', () => resolve()))
  const closing = owner.close()
  assert.equal(owner.closed, true, 'Withdrawal fences new acquisition before cleanup completes')
  await assert.rejects(owner.browser(), /closed/)
  await Promise.all([closing, owner.close(), disconnected, released])
  assert.equal(new Set(endpoints).size, 1, 'Concurrent acquisition cannot publish separately owned tunnel listeners')
  assert.equal(host.workers.length, 1)
  await assert.rejects(new Promise<void>((resolve, reject) => {
    const socket = connect({host: endpoint.hostname, port: Number(endpoint.port), signal: t.signal})
    socket.once('error', reject)
    socket.once('connect', () => {socket.destroy(); resolve()})
  }), {code: 'ECONNREFUSED'})
})

test('native content jobs use the selected sandbox Computer for both process execution and retained files', {timeout: 60000}, async t => {
  const scopeId = randomUUID(), host = await sandboxHost(t, scopeId)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-content-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace,
    new RemoteSandbox('computer', {socket: host.socket, scope: scopeId}, directory))
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const retain = async (source: AsyncIterable<Uint8Array>, filename: string) => {
    const saved = await PreparedFile.capture(source, {filename, mediaType: 'text/plain'}, 65536, t.signal)
    return saved.open(() => t.signal.throwIfAborted())
  }
  const input = await retain((async function* () {yield Buffer.from('Retained sandbox operand')})(), 'source.txt')
  const files = await computer.workspace('.', t.signal)
  await files.restoreFile('source.txt', input.read(0, input.size, t.signal), input, t.signal)
  const child = await computer.start({command: process.execPath, args: ['-e', `require('fs').writeFileSync('out.json',
    JSON.stringify({home:require('os').homedir(),source:require('fs').readFileSync('source.txt','utf8')}))`],
    cwd: files.root, timeout: 10000, bytes: 4096}, [], undefined, t.signal)
  try {
    await child.done
    assert.equal(child.status.exitCode, 0)
    const file = await files.file('out.json', t.signal)
    const output = await retain(file.read(0, file.size, t.signal), 'out.json')
    const bytes = Buffer.concat(await Array.fromAsync(output.read(0, output.size, t.signal)))
    assert.deepEqual(JSON.parse(bytes.toString()), {home: host.home, source: 'Retained sandbox operand'})
    assert.notEqual(host.home, homedir())
    assert.equal(host.workers.length, 1)
  } finally {await child.stop(); await child.release?.()}
})

test('a hosted runtime runs every program in its sandbox, connects only on first use and keeps credentials out of output', async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-runtime-')), workspace = new Workspace(directory)
  const secrets = {version: 'fixture-secrets', use: async (name: string) => ({value: name === 'TOKEN' ? 'fixture-sandbox-credential' : '', version: '1'})}
  const computer = new LocalComputerResource('computer', {}, clock, secrets, undefined, undefined, workspace, new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  const commands = new Processes(workspace, clock, computer)
  t.after(async () => {await commands.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(computer.durable, true); assert.equal(computer.sandboxed, true); assert.equal(computer.platform, 'linux')
  await assert.rejects(computer.workspace('..', t.signal), /Path leaves the workspace/)
  await (await computer.workspace('.', t.signal)).writeText('note.txt', 'Files stay with the runtime\n', undefined, AbortSignal.timeout(5000))
  assert.equal(host.workers.length, 0, 'File access and construction start no sandbox')

  const fragments: string[] = []
  const finite = await commands.exec({command: process.execPath, args: ['-e',
    "process.stdout.write(require('os').homedir()+'\\n'+require('fs').readFileSync('note.txt','utf8'));process.stdout.write(process.env.TOKEN)"],
    environment: [{name: 'TOKEN', secret: 'TOKEN'}]},
  {id: 'finite-call', signal: AbortSignal.timeout(20000), port: {emit: async (event: {content: unknown}) => {fragments.push(JSON.stringify(event.content))}}} as never)
  assert.equal(finite.isError, false)
  const result = finite.content as {stdout: string; exitCode: number}
  assert.equal(result.exitCode, 0)
  const [home, note, rest] = result.stdout.split('\n')
  assert.equal(home, host.home, 'The program ran in the sandbox, not in this process tree')
  assert.notEqual(home, homedir())
  assert.equal(note, 'Files stay with the runtime')
  assert.equal(rest, '[secret withheld]', 'The sandbox receives the value and withholds it from output')
  assert.ok(!fragments.join('').includes('fixture-sandbox-credential'))
  assert.equal(host.workers.length, 1)
  const missing = await commands.exec({command: join(directory, 'missing-executable')}, {id: 'missing-call', signal: t.signal})
  assert.equal(missing.isError, true)
  assert.match(missing.content, /missing-executable/)
  assert.match(missing.content, /ENOENT|not found/)
  const batch = await Promise.all(Array.from({length: 9}, (_, index) => commands.exec({command: process.execPath,
    args: ['-e', `process.stdout.write('${index}')`]}, {id: 'finite-batch-' + index, signal: t.signal})))
  assert.deepEqual(batch.map(value => value.isError), Array(9).fill(false))
  assert.deepEqual(batch.map(value => (value.content as {stdout: string}).stdout), Array.from({length: 9}, (_, index) => String(index)))

  const yielded = await commands.exec({command: process.execPath, args: ['-e',
    "process.stdout.write('READY\\n');process.stdin.on('data',x=>{process.stdout.write('ECHO:'+x);process.exit(0)})"], timeout: 20000, yield_time_ms: 200},
  {id: 'session-call', signal: AbortSignal.timeout(20000)})
  assert.equal(yielded.isError, false)
  const receipt = yielded.content as {process_id: string; cursor: number}
  assert.equal((commands.live > 0), true, 'A live command keeps its runtime awake')
  const written = await commands.write({process_id: receipt.process_id, after: receipt.cursor, chars: 'hello\n', yield_time_ms: 2000},
    {id: 'input-call', signal: AbortSignal.timeout(10000)})
  assert.match((written.content as {stdout: string}).stdout, /ECHO:hello/)
  for (const deadline = Date.now() + 5000; (commands.live > 0) && Date.now() < deadline;) await clock.wait(20)
  assert.equal((commands.live > 0), false)
  assert.equal(host.workers.length, 1, 'One sandbox serves the runtime')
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
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  const commands = new Processes(workspace, clock, computer)
  t.after(async () => {await commands.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const ran = await commands.exec({command: process.execPath, args: ['-e', 'process.stdout.write(String(process.getuid()))']},
    {id: 'unnamed-account', signal: AbortSignal.timeout(20000)})
  assert.equal(ran.isError, false)
  assert.equal((ran.content as {stdout: string}).stdout, String(uid))
  const owned = await computer.own('unnamed-account-service', {command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({uid:process.getuid(),home:require("node:os").homedir()}))'],
    cwd: directory, timeout: 20000, bytes: 4096})
  await owned.done
  const result = await owned.read()
  assert.equal(result.exitCode, 0)
  assert.deepEqual(JSON.parse(result.stdout), {uid, home: host.home}, 'The durable owner retains the same unnamed OS account and explicit home')
})

test('a lost sandbox ends its processes as unconfirmed and the next use starts a new one', async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-loss-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, new RemoteSandbox('computer', {socket: host.socket, scope}, directory))
  const commands = new Processes(workspace, clock, computer)
  t.after(async () => {await commands.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const running = await computer.own('long', {command: process.execPath, args: ['-e', 'setTimeout(()=>{},20000)'], cwd: directory, timeout: 30000, bytes: 65536})
  host.connections[0]!.destroy()
  await assert.rejects(running.done, /unconfirmed/)
  const next = await commands.exec({command: process.execPath, args: ['-e', "process.stdout.write('again')"]}, {id: 'after-loss', signal: AbortSignal.timeout(20000)})
  assert.equal((next.content as {stdout: string}).stdout, 'again')
  assert.equal(host.workers.length, 2)
})

test('a sandbox host refuses a runtime it does not hold, before any program starts', async t => {
  const host = await sandboxHost(t, randomUUID())
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-refused-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, new RemoteSandbox('computer', {socket: host.socket, scope: randomUUID()}, directory))
  const commands = new Processes(workspace, clock, computer)
  t.after(async () => {await commands.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const refused = await commands.exec({command: process.execPath, args: ['-e', "require('fs').writeFileSync('ran','yes')"]}, {id: 'refused', signal: AbortSignal.timeout(10000)})
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /not placed on this host/)
  await assert.rejects(readFile(join(directory, 'ran')))
  assert.equal(host.workers.length, 0)
})

test('a hosted runtime\'s browser runs in its sandbox, keeps its profile there and ends with the connection', {timeout: 90000}, async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-browser-'))
  const page = createHttpServer((_request, response) => {response.setHeader('content-type', 'text/html'); response.end('<title>Sandbox page</title><h1>Seen from the sandbox</h1>')})
  await new Promise<void>(resolve => page.listen(0, '127.0.0.1', resolve))
  const open = () => new SandboxConnection('browser', {socket: host.socket, scope}, directory)
  const pkg = open(), url = `http://127.0.0.1:${(page.address() as {port: number}).port}/`
  t.after(async () => {await pkg.close(); page.closeAllConnections(); await new Promise<void>(resolve => page.close(() => resolve())); await rm(directory, {recursive: true, force: true})})
  const navigate = async (connection: SandboxConnection) => {
    const browser = await chromium.connectOverCDP(await connection.browser())
    const tab = await browser.contexts()[0]!.newPage()
    await tab.goto(url)
    assert.equal(await tab.getByRole('heading').textContent(), 'Seen from the sandbox')
  }
  // A previous sandbox, with another host name, ended without releasing the profile.
  const profile = join(host.home, '.config', 'berry', 'browser')
  await mkdir(profile, {recursive: true})
  await symlink('ended-sandbox-35', join(profile, 'SingletonLock'))
  await symlink('13959436167516256705', join(profile, 'SingletonCookie'))
  await symlink('/tmp/org.chromium.Chromium.ended/SingletonSocket', join(profile, 'SingletonSocket'))
  assert.equal(host.workers.length, 0, 'Opening the connection is lazy')
  await navigate(pkg)
  assert.equal(host.workers.length, 1, 'One sandbox connection carries the browser')
  await readFile(join(host.home, '.config', 'berry', 'browser', 'Local State'))
  // Every process of this browser names its profile. Linux's process table,
  // where hosted sandboxes run, is read the moment the connection's worker
  // exits. A stopped browser cannot end by itself, as a slow one on a busy
  // host does not in time: only its owner's stop of the whole group ends it.
  const argument = '--user-data-dir=' + await realpath(profile), linux = process.platform === 'linux'
  const command = (id: string) => {try {return readFileSync(`/proc/${id}/cmdline`, 'utf8').split('\0')} catch {return []}}
  const running = () => !linux ? [] : readdirSync('/proc').filter(id => /^\d+$/.test(id) && command(id).includes(argument))
  if (linux) {
    const browser = running().find(id => !command(id).some(value => value.startsWith('--type=')))
    assert.ok(browser, 'The browser runs in this sandbox')
    process.kill(Number(browser), 'SIGSTOP')
  }
  const outlived = new Promise<string[]>(resolve => host.workers[0]!.once('exit', () => resolve(running())))
  await pkg.close()
  assert.ok(host.workers.every(worker => worker.exitCode !== null || worker.signalCode !== null), 'Release joins the sandbox helper instead of merely sending EOF')
  const left = await outlived
  for (const id of left) try {process.kill(Number(id), 'SIGKILL')} catch {}
  assert.deepEqual(left, [], 'The sandbox browser ends before its connection does')
  // Its group's stop left the profile locked in this host's name; the next
  // connection's browser opens the same profile.
  const next = open()
  t.after(() => next.close())
  await navigate(next)
  assert.equal(host.workers.length, 2)
  await next.close()
})

test('finite results retain their sandbox connection while durable results can be read after idle release', async t => {
  const scope = randomUUID(), host = await sandboxHost(t, scope)
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-idle-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, undefined, workspace, new RemoteSandbox('computer', {socket: host.socket, scope}, directory, 300))
  const commands = new Processes(workspace, clock, computer)
  t.after(async () => {await commands.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const finite = await computer.start({command: process.execPath, args: ['-e', "process.stdout.write('Finite result')"],
    cwd: directory, timeout: 20000, bytes: 4096})
  await finite.done
  await clock.wait(600)
  assert.equal(host.workers[0]!.exitCode, null, 'An unread finite result keeps its original connection beyond the idle period')
  assert.equal((await finite.read()).stdout, 'Finite result')
  await finite.release?.()
  const running = await commands.exec({command: process.execPath, args: ['-e', "process.stdin.once('data',()=>{process.stdout.write('FINISHED');process.exit(0)})"], timeout: 20000, yield_time_ms: 100},
    {id: 'durable-session', signal: AbortSignal.timeout(20000)})
  const receipt = running.content as {process_id: string}
  // A running process keeps its connection: the idle period passes while it runs.
  await clock.wait(600)
  assert.equal(host.workers.filter(worker => worker.exitCode === null && worker.signalCode === null).length, 1)
  // Release only after checking the running connection. A short child timer
  // could expire before this assertion when the test process was delayed.
  const finished = await commands.write({process_id: receipt.process_id, chars: 'finish\n', yield_time_ms: 0},
    {id: 'finish-session', signal: AbortSignal.timeout(10000)})
  assert.equal(finished.isError, false, JSON.stringify(finished.content))
  for (const deadline = Date.now() + 10000; (commands.live > 0) && Date.now() < deadline;) await clock.wait(20)
  for (const deadline = Date.now() + 10000; host.workers.some(worker => worker.exitCode === null && worker.signalCode === null) && Date.now() < deadline;) await clock.wait(20)
  assert.ok(host.workers.every(worker => worker.exitCode !== null || worker.signalCode !== null), 'The idle connection is released')
  const read = await commands.write({process_id: receipt.process_id, after: 0, yield_time_ms: 100}, {id: 'read-after-rest', signal: AbortSignal.timeout(10000)})
  assert.equal(read.isError, false, JSON.stringify(read.content))
  assert.match((read.content as {stdout: string}).stdout, /FINISHED/, 'The durable owner\'s retained output is read through a new connection')
  assert.equal(host.workers.length, 2)
})
