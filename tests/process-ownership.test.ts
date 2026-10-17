import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {ownerRead, ownerWrite, OwnerUnavailable} from '../components/computer/owner.ts'
import {DockerSandboxResource} from '../components/sandbox/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {terminalView} from '../components/computer/terminal.ts'
import {address} from '../machine/memory/value.ts'
import {Processes} from '../components/computer/processes.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'

const clock = new SystemClock()
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean) {
  const deadline = Date.now() + 10000
  for (;;) {const value = await read(); if (accept(value)) return value; assert.ok(Date.now() < deadline, 'Observation deadline reached'); await clock.wait(50)}
}

test('a PTY has one VT state for human and program input, terminal resizing and late views', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-terminal-'))
  const computer = new LocalComputerResource('computer', environment, clock)
  // A PTY carries bytes; one data event can combine or split separate writes.
  // Frame the fixture's logical messages without assuming OS chunk boundaries.
  const program = `if (!process.stdin.isTTY) throw Error('A real PTY is required'); process.stdin.setRawMode(true); process.stdout.write('\\x1b[2J\\x1b[3;5HREADY'); let pending = ''; process.stdin.on('data', x => { pending += x.toString(); let end; while ((end = pending.indexOf('\\n')) >= 0) { process.stdout.write('[' + pending.slice(0, end) + ']'); pending = pending.slice(end + 1); } }); setTimeout(()=>process.exit(0),15000)`
  const process = await computer.start({command: globalThis.process.execPath, args: ['-e', program], cwd: directory, timeout: 16000, bytes: 1048576, terminal: {cols: 80, rows: 24}})
  let elapsed = 0
  const site = await terminalView(process, {now: () => clock.now() + elapsed, wait: (ms, signal) => clock.wait(ms, signal)})
  t.after(async () => {await site.close(); await process.stop(); await process.done; await rm(directory, {recursive: true, force: true})})
  await until(() => process.read(), page => page.screen!.lines[2] === '    READY')
  const send = (input: unknown) => fetch(site.url + 'api/resource', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(input)})
  assert.equal((await send({chars: 'human\n'})).status, 409, 'Observation grants no input')
  const held = await (await send({operation: 'claim', client: 'view-a'})).json()
  assert.equal((await send({operation: 'claim', client: 'view-b'})).status, 409, 'Two observers cannot both become writers')
  const input = {operation: 'write', token: held.token, sequence: 1, chars: 'human\n'}
  assert.equal((await send(input)).status, 200)
  assert.equal((await send(input)).status, 409, 'Losing a write acknowledgement cannot repeat its bytes')
  await process.write('agent\n', false, AbortSignal.timeout(1000))
  const observed = await until(() => process.read(), page => page.screen!.lines.join('\n').includes('[human][agent]'))
  assert.equal((await send({operation: 'resize', token: held.token, sequence: 2, cols: 100, rows: 30})).status, 200)
  const late = await (await fetch(site.url + 'api/resource')).json() as any
  assert.equal(late.screen.cols, 100); assert.equal(late.screen.rows, 30)
  assert.match(late.screen.ansi, /READY\[human\]\[agent\]/)
  assert.ok(late.cursor > observed.cursor)
  assert.equal((await send({operation: 'resize', token: held.token, sequence: 3, cols: 1000, rows: 30})).status, 409)
  elapsed = 10001
  assert.equal((await send({operation: 'renew', token: held.token})).status, 409, 'An expired view cannot renew itself')
  const next = await (await send({operation: 'claim', client: 'view-b'})).json()
  assert.notEqual(next.token, held.token)
  assert.equal((await send({...input, sequence: 3})).status, 409, 'Late input from the previous writer is fenced')
  assert.equal((await send({operation: 'resize', token: next.token, sequence: 1, cols: 120, rows: 40})).status, 200)
  assert.equal((await send({operation: 'release', token: next.token})).status, 200)
  assert.equal((await send({operation: 'write', token: next.token, sequence: 2, chars: 'released\n'})).status, 409)
  await assert.rejects(process.write('', true, AbortSignal.timeout(1000)), /no pipe EOF/)
  assert.equal((await fetch(new URL('/api/resource', site.url))).status, 404)
  await site.close()
  assert.equal(process.finished, false, 'Detaching observers does not stop independent work')
  await process.write('after-close\n', false, AbortSignal.timeout(1000))
  const retained = await until(() => process.read(), page => page.screen!.lines.join('\n').includes('[after-close]'))
  assert.equal(retained.screen!.lines.join('\n').match(/\[human\]/g)?.length, 1)
})

test('SIGKILL of the backend preserves the original process, filtered journal, IO and launch identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-process-owner-')), custody = new SecretVault(join(directory, 'custody'))
  await custody.set('WITNESS', 'fixture-retained-secret', ['process'])
  const owners = join(directory, 'owners'), id = 'crash-witness'
  const launch = {command: process.execPath, args: ['-e', `require('fs').appendFileSync('starts','once\\n'); process.stdout.write('READY ' + process.env.KEY + '\\n'); process.stdin.on('data', x => {process.stdout.write(x); if(x.toString().includes('FINISH')) process.exit(0)}); setTimeout(()=>process.exit(2),20000)`], cwd: directory, timeout: 21000, bytes: 1048576}
  const imports = {computer: pathToFileURL(resolve('components/computer/resource.ts')).href, clock: pathToFileURL(resolve('adapters/clock/system.ts')).href, vault: pathToFileURL(resolve('tests/fixtures/secrets.ts')).href}
  const backendPath = join(directory, 'backend.mjs')
  await writeFile(backendPath, `import {LocalComputerResource} from ${JSON.stringify(imports.computer)}; import {SystemClock} from ${JSON.stringify(imports.clock)}; import {SecretVault} from ${JSON.stringify(imports.vault)};
const c = new LocalComputerResource('computer', ${JSON.stringify(environment)},new SystemClock(),new SecretVault(${JSON.stringify(custody.directory)}),undefined,${JSON.stringify(owners)});
await c.own(${JSON.stringify(id)},${JSON.stringify(launch)},[{name:'KEY',secret:'WITNESS'}]); process.send({ready:true}); setInterval(()=>{},1000)`)
  const backend = fork(backendPath, [], {execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc']})
  let handle: Awaited<ReturnType<LocalComputerResource['attach']>> | undefined
  t.after(async () => {if (backend.exitCode === null && backend.signalCode === null) backend.kill(); await handle?.stop(); await handle?.done; await rm(directory, {recursive: true, force: true})})
  await once(backend, 'message', {signal: AbortSignal.timeout(10000)})
  backend.kill('SIGKILL'); await once(backend, 'exit')
  const replacement = new LocalComputerResource('computer', environment, clock, custody, undefined, owners)
  handle = await replacement.attach(id)
  await until(() => handle!.read(), page => /READY \[secret withheld\]/.test(page.stdout))
  await assert.rejects(new LocalComputerResource('replacement-installation', environment, clock, custody, undefined, owners).attach(id), /binding changed/)
  assert.equal(await readFile(join(directory, 'starts'), 'utf8'), 'once\n')
  await handle.write('AFTER_RESTART\n', false, AbortSignal.timeout(5000))
  await until(() => handle!.read(), page => page.stdout.includes('AFTER_RESTART'))
  await handle.write('FINISH\n', false, AbortSignal.timeout(5000)); await handle.done
  // Software installed since, or another launch, changes the search path; the
  // binding and its retained process stay the same.
  assert.equal(new LocalComputerResource('computer', {...environment, PATH: '/installed:' + environment.PATH}, clock, custody, undefined, owners).version, replacement.version)
  const record = join(owners, address(id).slice(7), 'journal.json')
  const retained = await readFile(record, 'utf8')
  assert.equal(retained.includes('fixture-retained-secret'), false)
  assert.match(retained, /AFTER_RESTART/)
  await clock.wait(2300)
  const ended = await replacement.attach(id)
  assert.equal((await ended.read()).state, 'exited')
  assert.equal((await ended.read()).exitCode, 0)
  await ended.done
  assert.equal(await readFile(join(directory, 'starts'), 'utf8'), 'once\n')
})

test("yielded command sessions recover their exact deadline and output cursor through ordinary computer.write_stdin", async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-session-recovery-'))
  await mkdir(join(directory, 'workspace'))
  const workspace = new Workspace(join(directory, 'workspace'))
  const computer = () => new LocalComputerResource('computer', environment, clock, undefined, undefined, join(directory, 'owners'))
  const first = new Processes(workspace, clock, computer()), reopened = new Processes(workspace, clock, computer())
  t.after(async () => {await reopened.close(); await first.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const launched = await first.exec({command: process.execPath, args: ['-e', `process.stdout.write('READY\\n');process.stdin.on('data',x=>{process.stdout.write(x);process.exit(0)})`], timeout: 10000, yield_time_ms: 100},
    {id: 'original-session-call', signal: AbortSignal.timeout(15000)})
  assert.equal(launched.isError, false)
  const receipt = launched.content as any
  const written = await reopened.write({session_id: receipt.session_id, after: receipt.cursor, chars: 'AFTER_RECOVERY\n', yield_time_ms: 1000}, {id: 'new-input-call', signal: AbortSignal.timeout(10000)})
  assert.equal(written.isError, false)
  assert.equal((written.content as any).deadline, receipt.deadline)
  const ended = await until(async () => (await reopened.write({session_id: receipt.session_id, after: 0, yield_time_ms: 100}, {id: 'read-only', signal: AbortSignal.timeout(5000)})).content as any,
    value => value.state === 'exited')
  assert.equal(ended.stdout, 'READY\nAFTER_RECOVERY\n')
  assert.equal(ended.exitCode, 0)
})

test('an unavailable owner retains uncertainty and refuses input or a replacement launch', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-unavailable-')), owners = join(directory, 'owners')
  const computer = () => new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const id = 'unavailable', original = computer()
  const launch = {command: process.execPath, args: ['-e', `process.stdout.write('ORIGINAL\\n');setTimeout(()=>process.exit(0),15000)`], cwd: directory, timeout: 16000, bytes: 65536}
  const processHandle = await original.own(id, launch)
  t.after(async () => {await processHandle.stop(); await processHandle.done; await rm(directory, {recursive: true, force: true})})
  const root = join(owners, address(id).slice(7))
  await until(async () => JSON.parse(await readFile(join(root, 'journal.json'), 'utf8')), value => value.observation.stdout.includes('ORIGINAL'))
  const identity = JSON.parse(await readFile(join(root, 'owner.json'), 'utf8'))
  await writeFile(join(root, 'owner.json'), JSON.stringify({...identity, port: 1}))
  const replacement = computer(), uncertain = await replacement.attach(id)
  assert.equal((await uncertain.read()).state, 'unknown')
  assert.match((await uncertain.read()).stdout, /ORIGINAL/)
  await assert.rejects(uncertain.done, /unavailable/)
  await assert.rejects(uncertain.write('again', false, AbortSignal.timeout(1000)), /no longer writable/)
  await assert.rejects(replacement.own(id, launch), /termination is unconfirmed/)
  assert.equal((await processHandle.read()).state, 'running')
})

test('unattached command owners retain the eight-process admission bound across backend replacement', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-inherited-commands-')), owners = join(directory, 'owners')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  for (let index = 0; index < 8; index++) {
    const root = join(owners, address('command:' + index).slice(7))
    await mkdir(root, {recursive: true, mode: 0o700})
    const identity = {token: String(index).padStart(64, '0'), version: computer.version, context: {cwd: directory, deadline: Date.now() + 10000}}
    await writeFile(join(root, 'owner.json'), JSON.stringify(identity))
    await writeFile(join(root, 'journal.json'), JSON.stringify({token: identity.token, version: identity.version, finished: false, offset: 0, pages: [],
      observation: {stdout: '', stderr: '', cursor: 0, more: false, state: 'running', exitCode: null, signal: null, timedOut: false, truncated: false}}))
  }
  const launch = {command: process.execPath, args: ['-e', 'process.stdout.write("ADMITTED")'], cwd: directory, timeout: 5000, bytes: 65536}
  await assert.rejects(computer.own('command:extra', launch), /Eight command owners/)
  const ended = join(owners, address('command:0').slice(7), 'journal.json')
  const retained = JSON.parse(await readFile(ended, 'utf8'))
  await writeFile(ended, JSON.stringify({...retained, finished: true, observation: {...retained.observation, state: 'exited'}}))
  const admitted = await computer.own('command:extra', launch)
  await admitted.done
  assert.equal((await admitted.read()).stdout, 'ADMITTED')
})

// A live desktop trial ended a healthy service as "unknown": the owner's
// journal replace was refused with EPERM while another process held the file,
// which Windows does even for a reader, and the stranded `journal.json.next`
// held the update. The replace waits for such a handle within a bound; any
// other failure is not retried.
test('concurrent atomic journal publication retains complete reads without false owner loss', async t => {
  const directory=await mkdtemp(join(tmpdir(),'berry-owner-read-')),path=join(directory,'journal.json')
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const record=(revision:number)=>({revision,check:'owner-revision-'+revision})
  await ownerWrite(path,record(0))
  await Promise.all([
    (async()=>{for(let revision=1;revision<=250;revision++)await ownerWrite(path,record(revision))})(),
    ...Array.from({length:4},async()=>{
      let previous=0
      for(let index=0;index<400;index++){
        const value=await ownerRead<{revision:number;check:string}>(path)
        assert.ok(value.revision>=previous && value.revision<=250)
        assert.deepEqual(value,record(value.revision));previous=value.revision
      }
    }),
  ])
  assert.deepEqual(await ownerRead(path),record(250))
  await writeFile(path,'{"incomplete":')
  await assert.rejects(ownerRead(path),SyntaxError)
  await assert.rejects(ownerRead(directory),/Invalid process owner record/)
  if(process.platform!=='win32'){
    const link=join(directory,'journal-link.json');await symlink(path,link)
    await assert.rejects(ownerRead(link),/Invalid process owner record/)
  }
})

test('a journal replace waits out a held file within its bound and reports other failures at once', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-write-')), path = join(directory, 'journal.json')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const denied = (code: string) => Object.assign(new Error(code), {code})
  let attempts = 0
  const waits: number[] = []
  const pause = async (milliseconds: number) => {waits.push(milliseconds)}
  await ownerWrite(path, {revision: 1}, async (from, to) => {if (++attempts <= 3) throw denied('EPERM'); await rename(from, to)}, pause)
  assert.deepEqual(waits, [5, 10, 20])
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {revision: 1})
  attempts = 0; waits.length = 0
  await assert.rejects(ownerWrite(path, {revision: 2}, async () => {attempts++; throw denied('EBUSY')}, pause), /EBUSY/)
  assert.deepEqual({attempts, waited: waits.reduce((sum, value) => sum + value, 0)}, {attempts: 9, waited: 1275})
  attempts = 0
  await assert.rejects(ownerWrite(path, {revision: 3}, async () => {attempts++; throw denied('ENOSPC')}, async () => assert.fail('Another failure is not waited on')), /ENOSPC/)
  assert.equal(attempts, 1)
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {revision: 1}, 'A refused replace leaves the previous journal')
})

// A service's IO connection acknowledges output while its start receipt reads
// the same process. The read used the backend's copy of the cursor, which lags
// an acknowledgement in flight, and the owner refused it; start receipts then
// came back without `ready`. A read without a cursor is at the owner's own.
test('an owned process is read at its current cursor while its output is being acknowledged', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-cursor-')), owners = join(directory, 'owners')
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const handle = await computer.own('cursor-witness', {command: process.execPath, args: ['-e', `let n = 0; setInterval(() => process.stdout.write('line ' + (n++) + '\\n'), 10)`], cwd: directory, timeout: 20000, bytes: 65536})
  t.after(async () => {await handle.stop().catch(() => {}); await handle.done.catch(() => {}); await rm(directory, {recursive: true, force: true})})
  await handle.ready
  let cursor = handle.cursor, acknowledged = 0
  const signal = AbortSignal.timeout(15000)
  while (acknowledged < 20) {
    const page = await handle.observe(cursor, 1000, signal)
    if (page.cursor === cursor) continue
    // The acknowledgement and the independent read are in flight together.
    const [, current] = await Promise.all([handle.discard(page.cursor), handle.read()])
    assert.equal(current.state, 'running')
    cursor = page.cursor; acknowledged++
  }
})

// A builder read a command's output up to a cursor while it ran and was
// refused at that cursor once the command had exited: the retained journal
// was cut by size alone. A cursor a reader was given stays a page boundary.
test('a cursor given while a command ran stays readable after it exited', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-cuts-')), owners = join(directory, 'owners')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const program = `process.stdout.write('first\\n'); setTimeout(() => {process.stdout.write('second\\n'); setTimeout(() => process.stdout.write('third\\n'), 200)}, 600)`
  const handle = await computer.own('cut-witness', {command: process.execPath, args: ['-e', program], cwd: directory, timeout: 10000, bytes: 65536})
  await handle.ready
  const early = await until(() => handle.read(), page => page.stdout.includes('first'))
  assert.equal(early.stdout.includes('third'), false, 'The observation was taken while the command ran')
  await handle.done
  let cursor = early.cursor, text = early.stdout
  for (;;) {
    const page = await handle.read(cursor)
    assert.equal(page.state, 'exited')
    text += page.stdout
    if (!page.more) {cursor = page.cursor; break}
    cursor = page.cursor
  }
  assert.equal(text, 'first\nsecond\nthird\n', 'Reading on from the given cursor returns exactly the rest')
  assert.deepEqual({stdout: (await handle.read(cursor)).stdout, more: (await handle.read(cursor)).more}, {stdout: '', more: false})
  await assert.rejects(Promise.resolve().then(() => handle.read(cursor + 1000)), new RegExp(`no page at cursor ${cursor + 1000}\\. Its pages start at [0-9, ]+ and its output ends at ${cursor}`))
})


test('persistent owner retains uncertain sandbox allocation before a process handle exists', {skip: process.platform === 'win32'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-sandbox-')), owners = join(directory, 'owners')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(join(directory, 'docker'), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'info') console.log(JSON.stringify({OSType: 'linux', MemoryLimit: true, PidsLimit: true, CpuCfsQuota: true}));
else if (args[0] === 'image') console.log(JSON.stringify({Os: 'linux', Id: 'sha256:' + 'a'.repeat(64)}));
else if (args[0] === 'create') console.log('controlled missing creation identity');
else process.exitCode = 1;
`, {mode: 0o700})
  const sandbox = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64), processes: 1},
    {workspace: directory, environment: {PATH: directory, DOCKER_HOST: 'unix:///controlled-only-no-daemon.sock'}})
  const computer = new LocalComputerResource('computer', environment, clock, undefined, sandbox, owners)
  t.after(() => computer.close())
  await assert.rejects(computer.own('uncertain-sandbox', {command: 'node', cwd: directory, timeout: 5000, bytes: 1024}), OwnerUnavailable)
  const journal = await until(() => computer.inspect('uncertain-sandbox'), value => value?.finished === true)
  assert.match(journal!.cleanupFailure!, /no acknowledged container identity/)
  assert.equal(journal!.observation.state, 'unknown')
  assert.throws(() => sandbox.reserve(), /capacity/)
  const same = await computer.attach('uncertain-sandbox')
  assert.equal((await same.read()).state, 'unknown')
  await assert.rejects(same.done, /unconfirmed|unavailable|acknowledged/)
  await assert.rejects(same.stop(), /unconfirmed|unavailable|acknowledged/)
  assert.throws(() => sandbox.reserve(), /capacity/)
})
