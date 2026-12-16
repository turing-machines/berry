import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Processes} from '../adapters/computer/processes.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'

test('owned command duration survives a wall-clock change between admission and bootstrap', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-clock-'))
  const computers: LocalComputerResource[] = []
  t.after(async () => {for (const computer of computers) await computer.close(); await rm(directory, {recursive: true, force: true})})
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  for (const offset of [-9, 9]) {
    const clock = new SystemClock()
    const forward = offset < 0
    // The caller captures the old wall time; the original worker sees the new
    // one. Neither a forward nor a backward correction changes elapsed time.
    t.mock.method(clock, 'now', () => Date.now() + offset * 3600000)
    const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, join(directory, String(offset)))
    computers.push(computer)
    const child = await computer.own('clock-change', {command: process.execPath,
      args: ['-e', forward ? 'setTimeout(() => console.log("completed"), 50)' : 'setInterval(() => {}, 1000)'],
      cwd: directory, timeout: forward ? 15000 : 3000, bytes: 4096}, [], t.signal)
    t.signal.addEventListener('abort', () => {void child.stop()}, {once: true})
    await child.done
    const result = await child.read()
    if (forward) assert.equal(result.stdout.trim(), 'completed', 'A forward correction cannot expire a newly admitted command')
    assert.equal(result.timedOut, !forward, 'Clock corrections cannot shorten or extend the original duration')
    assert.equal(child.finished, true)
    assert.equal(child.cleanupFailure, undefined)
    await computer.close()
  }
})

test('a process owner import failure retains its cause and proves no command was dispatched', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-startup-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  // This fails only in the owner before it can accept launch inputs. The
  // caller uses real process ownership and reads the ordinary retained journal.
  const preload = 'data:text/javascript;base64,' + Buffer.from("if (process.argv[1]?.endsWith('owner-worker.ts')) throw new Error('controlled missing owner dependency')").toString('base64')
  const script = join(directory, 'caller.mjs')
  await writeFile(script, `
    import {LocalComputerResource} from ${JSON.stringify(new URL('../adapters/computer/resource.ts', import.meta.url).href)}
    import {SystemClock} from ${JSON.stringify(new URL('../adapters/clock/system.ts', import.meta.url).href)}
    import {errorText} from ${JSON.stringify(new URL('../utils/error.ts', import.meta.url).href)}
    const computer = new LocalComputerResource('startup-witness', {}, new SystemClock(), undefined, undefined, ${JSON.stringify(join(directory, 'owners'))})
    let failure
    try {await computer.own('original', {command: process.execPath, args: ['-e', 'throw new Error("subject must never run")'], cwd: ${JSON.stringify(directory)}, timeout: 10000, bytes: 4096})}
    catch (error) {failure = errorText(error)}
    const handle = await computer.attach('original')
    await handle.stop()
    await handle.done.catch(() => {})
    console.log(JSON.stringify({failure, finished: handle.finished, status: handle.status, cleanup: handle.cleanupFailure?.message}))
    await computer.close()
  `)
  const result = await promisify(execFile)(process.execPath, ['--import', preload, script], {timeout: 20000, signal: t.signal})
  const observed = JSON.parse(result.stdout)
  assert.match(observed.failure, /controlled missing owner dependency/)
  assert.equal(observed.finished, true)
  assert.equal(observed.status.state, 'exited')
  assert.equal(observed.cleanup, undefined)
  assert.match(observed.status.reason, /controlled missing owner dependency/)
})

for (const durable of [false, true]) test(`${durable ? 'durable' : 'direct'} process admission retains the original launch and environment while custody waits`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-launch-capture-'))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const computer = new LocalComputerResource('computer', environment, new SystemClock(), {
    version: 'controlled-custody', use: async (_name, _destination, source) => {
      entered.resolve(); await release.promise
      assert.deepEqual(source, {kind: 'call', call: 'original-call'})
      return {value: 'controlled-secret', version: 'original'}
    }},
  undefined, durable ? join(directory, 'owners') : undefined)
  t.after(async () => {release.resolve(); await computer.close(); await rm(directory, {recursive: true, force: true})})
  const launch = {command: process.execPath, args: ['-e', 'process.stdout.write("original:" + process.env.PUBLIC_LABEL)'],
    cwd: directory, timeout: 30000, bytes: 4096}
  const label = {name: 'PUBLIC_LABEL', value: 'original-value'}
  const added = [{name: 'HELD_CREDENTIAL', secret: 'credential'}, label]
  const source = {kind: 'call', call: 'original-call'} as const
  const opening = durable ? computer.own('original-operation', launch, added, undefined, undefined, source) : computer.start(launch, added, undefined, undefined, source)
  await entered.promise
  launch.args[1] = 'process.stdout.write("replacement:" + process.env.PUBLIC_LABEL)'
  label.value = 'replacement-value'
  Object.assign(source, {call: 'replacement-call'})
  release.resolve()
  const child = await opening
  try {
    await child.done
    const result = await child.read()
    assert.equal(result.exitCode, 0)
    assert.equal(result.stdout, 'original:original-value', 'Later caller edits cannot change the command or additions selected at admission')
  } finally {await child.stop(); await child.done}
})

test('an inherited output pipe preserves the command exit receipt and releases its process slot', {skip: process.platform === 'win32', timeout: 20000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-inherited-pipe-')), clock = new SystemClock()
  const computer = new LocalComputerResource('computer', {}, clock, undefined, undefined, join(directory, 'owners'))
  const workspace = new Workspace(directory), processes = new Processes(workspace, clock, computer)
  t.after(async () => {try {await processes.close()} finally {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})}})
  const invoke = (id: string, script: string) => processes.exec({command: process.execPath, args: ['-e', script]},
    {id, sessionId: 'inherited-pipe', signal: t.signal})
  const command = await invoke('first', `
    require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 7000)'],
      {detached: true, stdio: ['ignore', 'ignore', 'inherit']}).unref()
    console.log('retained')
    process.exitCode = 7
  `)
  assert.deepEqual(command.content, {stdout: 'retained\n', stderr: '', exitCode: 7, signal: null, timedOut: false, truncated: true})
  const next = await invoke('second', "console.log('ready')")
  assert.deepEqual(next.content, {stdout: 'ready\n', stderr: '', exitCode: 0, signal: null, timedOut: false, truncated: false})
})

for (const durable of [false, true]) test(`${durable ? 'durable' : 'direct'} command keeps its exit receipt when it finishes before stdin closes`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-finished-command-')), clock = new SystemClock()
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const computer = new class extends LocalComputerResource {
    override async start(...args: Parameters<LocalComputerResource['start']>) {
      const child = await super.start(...args)
      await child.done
      return child
    }
    override async own(...args: Parameters<LocalComputerResource['own']>) {
      const child = await super.own(...args)
      await child.done
      return child
    }
  }('computer', environment, clock, undefined, undefined, durable ? join(directory, 'owners') : undefined)
  const workspace = new Workspace(directory), processes = new Processes(workspace, clock, computer)
  t.after(async () => {await processes.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const signal = AbortSignal.timeout(15000)
  const result = await processes.exec({command: process.execPath, args: ['-e', 'console.log("accepted once"); process.exitCode = 7'],
    timeout: durable ? 60000 : 30000}, {id: 'original-command', signal})
  assert.equal(result.isError, false, 'Closing empty stdin preserves an accepted command, including a nonzero exit')
  const receipt = result.content as {stdout: string; exitCode: number; process_id?: string}
  assert.equal(receipt.stdout.trim(), 'accepted once')
  assert.equal(receipt.exitCode, 7)
  if (receipt.process_id) {
    const closed = await processes.write({process_id: receipt.process_id, end: true}, {id: 'close-again', signal})
    assert.equal(closed.isError, false)
    const refused = await processes.write({process_id: receipt.process_id, chars: 'must not be accepted', end: true}, {id: 'late-input', signal})
    assert.equal(refused.isError, true, 'Idempotent EOF cannot acknowledge undelivered bytes')
  }
})
