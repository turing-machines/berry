import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir, userInfo} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {watch} from 'node:fs'
import {HostBridge, HostError, hostFrames} from '../adapters/computer/host-bridge.ts'
import {Duplex} from 'node:stream'
import {HostComputer} from '../adapters/computer/host-computer.ts'
import {Refusal} from '../adapters/refusal.ts'
import type {HostInformation, openHost} from '../adapters/computer/host-location.ts'
import {ProcessAbsent, OwnerJournal, ownerRead, type OwnerIdentity} from '../adapters/computer/owner.ts'
import {ProcessOwners} from '../adapters/computer/process-owners.ts'
import {HostProcess, hostProcessError} from '../adapters/computer/host-process.ts'
import type {FileReader} from '../utils/file-reader.ts'
import type {ProcessHandle} from '../adapters/process/contract.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {Content} from '../runtime/memory/content.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {fileVersionFromDigest} from '../adapters/workspace/file-version.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Processes} from '../adapters/computer/processes.ts'
import {errorDiagnostic, errorText} from '../utils/error.ts'
import {Logger, type LogRecord} from '../utils/log.ts'
import {testLog} from './diagnostics.ts'

test('host removal refuses a malformed original route before acquiring an execution host', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-route-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  for (const endpoint of [{kind: ['wsl'], principal: 'controlled'}, {kind: 'wsl', principal: 'controlled'}]) {
    const scope = new Content({directory, endpoint}, hostFrames.request).ref.slice(7)
    const route = {endpoint, scope, directory: join(directory, 'owners')}, path = join(directory, scope + '.json')
    await writeFile(path, JSON.stringify(route), {mode: 0o600})
    await assert.rejects(HostComputer.erase(directory), /Invalid original host process route/)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), route, 'Refusal preserves the original cleanup evidence')
    await rm(path)
  }
})

test('host cleanup diagnostics drain after request retirement without admitting private payloads', async t => {
  const records: LogRecord[] = []
  const log = new Logger({sink: {write: record => records.push(record)},
    timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
  log.scope('browser').emit('info', 'browser.ended', {targetId: 'sha256:profile', processId: 123, durationMs: 17, exitCode: 0})
  const record = records.pop()!
  const transport = new Duplex({read() {}, write(_chunk, _encoding, done) {done()}, final(done) {
    this.push(JSON.stringify({log: {...record, attributes: {...record.attributes, cookie: 'private-cookie'}}}) + '\n')
    this.push(JSON.stringify({log: record}) + '\n')
    this.push(null); done()
  }})
  const bridge = new HostBridge(transport, log)
  t.after(() => bridge.close())
  const request = bridge.request({action: 'read'}, t.signal)
  const closed = bridge.close()
  await assert.rejects(request, /released/)
  await closed
  assert.equal(records.length, 1)
  assert.equal(records[0]!.name, record.name)
  assert.deepEqual(records[0]!.attributes, record.attributes)
  assert.equal(log.statistics.invalid, 0)
})

test('the host bridge admits complete replies coalesced beyond one frame allowance', async t => {
  const transport = new Duplex({read() {}, write(_chunk, _encoding, done) {done()}, final(done) {this.push(null); done()}})
  const bridge = new HostBridge(transport)
  t.after(() => bridge.close())
  const replies = Array.from({length: 3}, () => bridge.request<string>({action: 'read'}, t.signal))
  const value = 'x'.repeat(hostFrames.reply / 2)
  transport.push(Array.from({length: 3}, (_, index) => JSON.stringify({id: index + 1, value}) + '\n').join(''))
  assert.deepEqual(await Promise.all(replies), [value, value, value])
  assert.equal(bridge.failed, false)
  const oversized = bridge.request({action: 'read'}, t.signal)
  transport.push(JSON.stringify({id: 4, value: 'x'.repeat(hostFrames.reply)}) + '\n')
  await assert.rejects(oversized, error => {
    assert.match(errorText(error), /JSON line exceeds/)
    return true
  })
})

test('pending process observations cannot block later host control requests', async t => {
  const sent: {id: number; value: {action: string}}[] = []
  const transport = new Duplex({read() {}, write(chunk, _encoding, done) {sent.push(JSON.parse(String(chunk))); done()}, final(done) {this.push(null); done()}})
  const bridge = new HostBridge(transport)
  t.after(() => bridge.close())
  const waiting = Array.from({length: 32}, () => bridge.request({action: 'wait'}, t.signal))
  const stopped = bridge.request({action: 'stop'}, t.signal)
  assert.equal(sent.at(-1)!.value.action, 'stop', 'Control reaches the owner while all observations are pending')
  transport.push(JSON.stringify({id: sent.at(-1)!.id, value: 'stopped'}) + '\n')
  assert.equal(await stopped, 'stopped')
  transport.push(sent.slice(0, -1).map(({id}) => JSON.stringify({id, value: 'finished'}) + '\n').join(''))
  assert.deepEqual(await Promise.all(waiting), Array(32).fill('finished'))
})

test('a malformed host reply remains owned until protocol failure rejects its original request', async t => {
  for (const frame of ['{"id":1}\n', '{"id":1,"value":1e9999}\n']) {
    const transport = new Duplex({read() {}, write(_chunk, _encoding, done) {done()}, final(done) {this.push(null); done()}})
    const bridge = new HostBridge(transport)
    t.after(() => bridge.close())
    const reply = bridge.request({action: 'read'}, t.signal, 1000)
    transport.push(frame)
    await assert.rejects(reply, /Host helper protocol failed/)
    assert.equal(bridge.pending, 0)
  }
})

test('host cancellation reaches an in-flight file publication while slow transfers keep their caller budget', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-transfer-lifetime-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/host-file-transfer.ts', import.meta.url))],
    environment: {PATH: process.env.PATH!, HOME: directory, USERPROFILE: directory}})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  await bridge.request({action: 'configure', package: 'transfer', directory: join(directory, 'owners'), workspace: directory}, t.signal, 35000)
  const bytes = Buffer.from('Retained file'), source = join(directory, 'source')
  await writeFile(source, bytes)
  const expected = {bytes: bytes.length, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}
  for (const cancel of [true, false]) {
    const root = join(directory, cancel ? 'cancelled' : 'completed')
    await mkdir(root)
    const selected = await bridge.request<{root: string; version: string}>({action: 'workspace', path: root}, t.signal)
    let wake: (() => void) | undefined
    const watcher = watch(root, () => wake?.()), controller = new AbortController()
    const observed = AbortSignal.any([t.signal, AbortSignal.timeout(5000)]), abort = () => wake?.()
    observed.addEventListener('abort', abort, {once: true})
    const present = async (name: string) => {
      for (;;) {
        observed.throwIfAborted()
        const changed = new Promise<void>(resolve => {wake = resolve})
        if ((await readdir(root)).includes(name)) return
        await changed
      }
    }
    try {
      const publication = bridge.request({action: 'restore-file', workspace: selected.root, workspaceVersion: selected.version,
        source, path: 'document', expected}, AbortSignal.any([t.signal, controller.signal]), null)
      // Attach before waiting for readiness so every failure remains observed.
      const result = publication.then(value => ({value}), error => ({error}))
      await present('entered')
      if (cancel) {
        controller.abort()
        const outcome = await result
        assert.ok('error' in outcome)
        assert.match(errorText(outcome.error), /completion is unconfirmed/)
        await present('settled')
        assert.deepEqual((await readdir(root)).sort(), ['entered', 'settled'], 'Cancellation removes staging before releasing the helper')
      } else {
        const outcome = await result
        assert.ok('value' in outcome, 'A slow transfer must not acquire a shorter helper deadline')
        assert.deepEqual(await readFile(join(root, 'document')), bytes)
        assert.deepEqual((await readdir(root)).sort(), ['document', 'entered', 'settled'])
      }
      assert.equal(bridge.failed, false)
      assert.equal(await bridge.request({action: 'directory', path: root}, t.signal), root)
    } finally {controller.abort(); watcher.close(); observed.removeEventListener('abort', abort)}
  }
})

test('a host helper crash retains its native exit code without exposing raw diagnostics', async t => {
  const bridge = new HostBridge({command: process.execPath,
    args: ['-e', "process.stdin.once('data',()=>{process.stderr.write('private-helper-output');process.exit(23)})"], environment: {PATH: process.env.PATH!}})
  t.after(() => bridge.close())
  await assert.rejects(bridge.request({action: 'wait'}, t.signal), error => {
    const diagnostic = errorDiagnostic(error)
    assert.equal(diagnostic.code, 'ECONNRESET')
    assert.equal(diagnostic.cause?.code, 23)
    assert.match(errorText(error), /Host helper exited with code 23, signal null/)
    assert.ok(!errorText(error).includes('private-helper-output'))
    return true
  })
})

test('a confirmed host process failure rejects completion while preserving termination facts', async () => {
  const status = {state: 'exited', exitCode: null, signal: 'SIGTERM', timedOut: false, truncated: false, reason: 'Output observer failed (EIO)'}
  const handle = new HostProcess({retain: () => () => {}, request: async (input: {action: string}) => input.action === 'wait'
    ? {status, finished: true, cleanupFailure: null}
    : {observation: {...status, stdout: '', stderr: '', cursor: 0, more: false}, finished: true, cleanupFailure: null}} as unknown as HostBridge, 'failed')
  await assert.rejects(handle.done, /Output observer failed \(EIO\)/)
  assert.deepEqual(handle.status, status)
  assert.equal(handle.cleanupFailure, undefined)
  assert.partialDeepStrictEqual(await handle.read(), status)
})

for (const readTerminal of [false, true]) for (const fail of [false, true])
test(`host completion joins ${readTerminal ? 'output after an independent terminal read' : 'every terminal output page'} and ${fail ? 'rejects observer failure' : 'retains the final output'}`, {timeout: 10000}, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  t.after(() => release.resolve())
  const status = {state: 'exited', exitCode: 0, signal: null, timedOut: false, truncated: false}
  const cursors: number[] = [], output: string[] = [], failure = new Error('Output observer failed')
  const bridge = {retain: () => () => {}, request: async (input: {action: string; after: number}) => {
    if (input.action === 'read') return {observation: {...status, stdout: '', stderr: '', cursor: 2, more: false}, finished: true, cleanupFailure: null}
    assert.equal(input.action, 'observe')
    cursors.push(input.after)
    assert.ok(input.after === 0 || input.after === 1)
    const finished = !readTerminal || input.after === 1
    return {observation: {...status, state: finished ? 'exited' : 'running', exitCode: finished ? 0 : null,
      stdout: input.after === 0 ? 'First' : 'Last', stderr: '', cursor: input.after + 1, more: input.after === 0 && !readTerminal},
    finished, cleanupFailure: null}
  }} as unknown as HostBridge
  const handle = new HostProcess(bridge, 'output', undefined, undefined, async fragment => {
    output.push(fragment.text)
    if (fragment.text === (readTerminal ? 'First' : 'Last')) {entered.resolve(); await release.promise}
    if (fail && fragment.text === 'Last') throw failure
  })
  let settled = false
  const done = handle.done.then(() => {settled = true}, error => {settled = true; return error})
  await entered.promise
  if (readTerminal) assert.partialDeepStrictEqual(await handle.read(), status)
  await delay(0, undefined, {signal: t.signal})
  assert.equal(settled, false, 'Completion must join the admitted output callback')
  assert.equal(handle.finished, false)
  release.resolve()
  assert.equal(await done, fail ? failure : undefined)
  assert.equal(handle.finished, true)
  assert.deepEqual(output, ['First', 'Last'])
  assert.deepEqual(cursors, [0, 1], 'An independent terminal observation cannot skip unread output')
  assert.deepEqual(handle.status, status, 'A consumer failure cannot erase confirmed process termination')
  assert.equal(handle.cleanupFailure, undefined)
})

test('a terminal read settles a host process without waiting for a redundant status reply', {timeout: 10000}, async t => {
  const waiting = Promise.withResolvers<unknown>()
  const status = {state: 'exited', exitCode: 0, signal: null, timedOut: false, truncated: false}
  t.after(() => waiting.resolve({status, finished: true, cleanupFailure: null}))
  const handle = new HostProcess({retain: () => () => {}, request: async (input: {action: string}) => input.action === 'wait' ? waiting.promise
    : {observation: {...status, stdout: '', stderr: '', cursor: 0, more: false}, finished: true, cleanupFailure: null}} as unknown as HostBridge, 'read-completed')
  await handle.read()
  await handle.done
  assert.deepEqual(handle.status, status)
})

test('selected host Computer executes finite processes and owns their cancellation through its existing bridge', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-finite-'))
  const records: LogRecord[] = [], diagnostics = testLog()
  const log = new Logger({level: 'debug', sink: {write: record => {
    records.push(record)
    diagnostics.scope(record.scope).emit(record.severityText, record.name, record.attributes)
  }}, timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: process.env.PATH!, HOME: directory, USERPROFILE: directory}}, log)
  const computer = await HostComputer.open('finite', {kind: 'windows', principal: 'controlled'},
    join(directory, 'routes'), directory, t.signal, async (_endpoint, signal) => ({bridge, information: await bridge.request<HostInformation>({action: 'info'}, signal)}))
  t.after(async () => {await computer.close(); await rm(directory, {recursive: true, force: true})})
  await assert.rejects(computer.start({command: join(directory, 'missing-executable'), cwd: directory,
    timeout: 10000, bytes: 1024}, [], async () => assert.fail('No process output before spawn'), t.signal), error => {
    assert.ok(error instanceof Refusal)
    assert.match(error.message, /missing-executable/)
    return true
  })
  const handle = await computer.start({command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'],
    cwd: directory, timeout: 10000, bytes: 65536}, [], undefined, t.signal)
  await handle.write('Finite output', true, t.signal)
  await handle.done
  const running = await computer.start({command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
    cwd: directory, timeout: 10000, bytes: 65536}, [], undefined, t.signal)
  assert.ok(running.release)
  await assert.rejects(running.release(), /termination must be confirmed/)
  assert.equal(handle.status.state, 'exited', 'The original host publishes termination without a read')
  assert.equal(handle.status.exitCode, 0)
  assert.equal('stdout' in handle.status, false)
  assert.equal((await handle.read()).stdout, 'Finite output')
  await handle.stop()
  assert.equal((await handle.read()).stdout, 'Finite output', 'Stopping does not release the result')
  assert.ok(handle.release)
  await Promise.all([handle.release(), handle.release()])
  await assert.rejects(async () => handle.read(), /result has been released/)
  await running.stop()
  await running.done
  assert.equal(running.finished, true)
  await running.release()
  const results: ProcessHandle[] = []
  for (let index = 0; index < 9; index++) {
    const next: ProcessHandle = await computer.start({command: process.execPath, args: ['-e', `process.stdout.write('${index}')`],
      cwd: directory, timeout: 10000, bytes: 1024}, [], undefined, t.signal)
    await next.done
    results.push(next)
  }
  for (const [index, result] of results.entries()) {
    assert.equal((await result.read()).stdout, String(index), 'Unread results survive later commands without imposing another launch limit')
    await result.release?.()
  }
  const owned = await computer.own('durable', {command: process.execPath,
    args: ['-e', "process.stdin.resume();process.stdin.on('end',()=>{process.exitCode=7;process.stdout.write('Owned output')})"],
    cwd: directory, timeout: 10000, bytes: 65536}, [], t.signal)
  const borrowed = await computer.attach('durable')
  await borrowed.release?.()
  await assert.rejects(borrowed.stop(), /released/, 'A released observer cannot report a successful stop')
  const attached = await computer.attach('durable')
  await owned.write('', true, t.signal)
  await Promise.all([owned.done, attached.done])
  for (const handle of [owned, attached]) {
    assert.deepEqual(handle.status, {state: 'exited', exitCode: 7, signal: null, timedOut: false, truncated: false},
      'Every attachment observes the original completion, including its signal, timeout and failure reason')
    assert.equal((await handle.read()).stdout, 'Owned output')
  }
  const events = records.filter(record => record.scope === 'computer-owner' && record.attributes.targetId === new Content('durable', 1024).ref)
  for (const name of ['owner.bootstrap', 'owner.ready', 'owner.stdin-eof']) {
    const event = events.find(record => record.name === name && record.attributes.durationMs !== undefined)
    assert.ok(event, `Retain ${name} timing across the host bridge so a deadline can be located`)
    assert.ok(Number.isFinite(event.attributes.durationMs) && event.attributes.durationMs! >= 0)
  }
  const terminal = events.find(record => record.name === 'owner.observation')
  assert.ok(terminal)
  assert.equal(terminal.attributes.outcome, 'exited')
  assert.equal(terminal.attributes.exitCode, 7)
  assert.equal(terminal.attributes.complete, true)
  const encoded = JSON.stringify(records)
  for (const privateText of [directory, 'Owned output', 'Finite output', 'process.stdin.resume()']) assert.ok(!encoded.includes(privateText))
  assert.equal(log.statistics.invalid, 0)
})

for (const fail of [false, true]) test(`host Computer closure joins admitted output ${fail ? 'failure' : 'delivery'} before closing its bridge`, {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-output-close-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: process.env.PATH!, HOME: directory, USERPROFILE: directory}})
  const computer = await HostComputer.open('output', {kind: 'windows', principal: 'controlled'},
    join(directory, 'routes'), directory, t.signal, async (_endpoint, signal) => ({bridge, information: await bridge.request<HostInformation>({action: 'info'}, signal)}))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), failure = new Error('Output receipt refused')
  t.after(async () => {release.resolve(); await computer.close(); await rm(directory, {recursive: true, force: true})})
  const close = bridge.close.bind(bridge)
  let closing = false
  t.mock.method(bridge, 'close', async () => {closing = true; await close()})
  const handle = await computer.start({command: process.execPath, args: ['-e', "process.stdout.write('Held output')"],
    cwd: directory, timeout: 10000, bytes: 4096}, [], async fragment => {
    assert.equal(fragment.text, 'Held output')
    entered.resolve()
    await release.promise
    if (fail) throw failure
  }, t.signal)
  await entered.promise
  await handle.stop()
  assert.equal(handle.status.state, 'exited')
  const closed = computer.close()
  await delay(0, undefined, {signal: t.signal})
  assert.equal(closing, false, 'The transport must remain available until output delivery settles')
  release.resolve()
  if (fail) await assert.rejects(handle.done, error => error === failure)
  else await handle.done
  await closed
  assert.equal(closing, true)
  assert.equal(handle.cleanupFailure, undefined)
})

test('uncertain cleanup blocks new launches while original-owner recovery remains available', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-command-recovery-')), workspace = new Workspace(root)
  const bridges: HostBridge[] = []
  const open: typeof openHost = async (_endpoint, signal) => {
    const bridge = new HostBridge({command: process.execPath,
      args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
      environment: {PATH: process.env.PATH!, HOME: root, USERPROFILE: root}})
    bridges.push(bridge)
    return {bridge, information: await bridge.request<HostInformation>({action: 'info'}, signal)}
  }
  const computer = await HostComputer.open('recovery', {kind: 'windows', principal: 'controlled'},
    join(root, 'routes'), root, t.signal, open)
  const processes = new Processes(workspace, new SystemClock(), computer)
  t.after(async () => {
    try {await processes.close()}
    finally {
      try {await computer.close()}
      finally {await workspace.close(); await rm(root, {recursive: true, force: true})}
    }
  })
  let original: ProcessHandle | undefined, attached: ProcessHandle | undefined
  const own = computer.own.bind(computer), attach = computer.attach.bind(computer)
  t.mock.method(computer, 'own', async (...args: Parameters<typeof own>) => original = await own(...args))
  t.mock.method(computer, 'attach', async (...args: Parameters<typeof attach>) => attached = await attach(...args))
  const first = await processes.exec({command: process.execPath,
    args: ['-e', "const fs=require('fs');fs.appendFileSync('starts','x');const bytes=fs.readFileSync(0);fs.writeFileSync('input',bytes);process.stdout.end(bytes,()=>process.exit(7))"],
    yield_time_ms: 0, timeout: 45000}, {id: 'original-command', signal: t.signal})
  assert.equal(first.isError, false)
  const receipt = first.content as {process_id: string; state: string}
  await bridges[0]!.close()
  assert.ok(original)
  const lost = original
  await assert.rejects(lost.done, /unconfirmed/)
  assert.equal(processes.observe('original-command')?.state, 'unknown')
  const blocked = await processes.exec({command: process.execPath, args: ['-e', "require('fs').writeFileSync('unexpected','yes')"]},
    {id: 'blocked-command', signal: t.signal})
  assert.equal(blocked.isError, true)
  await assert.rejects(readFile(join(root, 'unexpected')), {code: 'ENOENT'})
  // Exercise both JSON transports at maximum escaping expansion after reconnecting.
  const chars = '\x01'.repeat(1024 * 1024)
  const tooLarge = await processes.write({process_id: receipt.process_id, chars: chars + '!', end: true},
    {id: 'refused-input', signal: t.signal})
  assert.equal(tooLarge.isError, true)
  assert.match(String(tooLarge.content), /No input was sent/)
  const resumed = await processes.write({process_id: receipt.process_id, chars, end: true, yield_time_ms: 0},
    {id: 'recovery-input', signal: t.signal})
  assert.equal(resumed.isError, false)
  assert.ok(attached)
  await attached.done
  assert.equal(processes.observe('original-command')?.exitCode, 7)
  assert.equal(await readFile(join(root, 'starts'), 'utf8'), 'x', 'Recovery attaches; it never repeats the original launch')
  assert.equal(await readFile(join(root, 'input'), 'utf8'), chars)
  const completed = await processes.write({process_id: receipt.process_id, after: 0, yield_time_ms: 0},
    {id: 'completed-output', signal: t.signal})
  assert.partialDeepStrictEqual(completed, {isError: false, content: {state: 'exited', exitCode: 7, stdout: chars, truncated: false}})
  assert.equal(receipt.state, 'running', 'An accepted earlier observation stays unchanged')
  await assert.rejects(lost.done, /unconfirmed/, 'The original failed wait remains evidence')
  const next = await processes.exec({command: process.execPath, args: ['-e', "process.stdout.write('Next')"]},
    {id: 'next-command', signal: t.signal})
  assert.partialDeepStrictEqual(next, {isError: false, content: {stdout: 'Next', exitCode: 0}})
  await processes.close()
  const retained = await computer.own('resource-owned', {command: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'], cwd: root, timeout: 45000, bytes: 65536}, [], t.signal)
  await bridges.at(-1)!.close()
  await assert.rejects(retained.done, /unconfirmed/)
  await computer.close()
  assert.equal(retained.cleanupFailure, undefined, 'Closing the resource reconciles its uncertain original owners')
  assert.notEqual(retained.status.state, 'unknown')
  await assert.rejects(retained.done, /unconfirmed/, 'Cleanup does not rewrite the earlier failed observation')
})

test('host and sandbox transports retain an absent process as an absence, never an uncertain cleanup', () => {
  assert.ok(hostProcessError(new HostError('Nothing launched', 'process-absent')) instanceof ProcessAbsent)
  const unavailable = new HostError('Unconfirmed')
  assert.equal(hostProcessError(unavailable), unavailable)
})

test('host status keeps terminal evidence despite late reads and leaves a lost owner uncertain', async () => {
  const waiting = Promise.withResolvers<any>(), reading = Promise.withResolvers<any>()
  const status = {state: 'exited', exitCode: 7, signal: null, timedOut: false, truncated: false}
  let requests = 0
  const bridge = {retain: () => () => {}, request: async (input: {action: string}) => {
    requests++
    return input.action === 'wait' ? waiting.promise : reading.promise
  }} as unknown as HostBridge
  const handle = new HostProcess(bridge, 'original')
  const stale = handle.read()
  waiting.resolve({status, finished: true, cleanupFailure: null})
  await handle.done
  reading.resolve({observation: {...status, state: 'running', exitCode: null, reason: 'Earlier uncertainty', stdout: 'Earlier bytes', stderr: '', cursor: 1, more: false},
    finished: false, cleanupFailure: null})
  const observed = await stale
  assert.partialDeepStrictEqual(observed, {...status, stdout: 'Earlier bytes', cursor: 1})
  assert.equal(observed.reason, undefined, 'A stale optional reason cannot survive confirmed success')
  assert.deepEqual(handle.status, status, 'An in-flight read cannot regress confirmed termination')
  assert.equal(requests, 2, 'Reading current status adds no transport request')
  let recovered = false
  const lost = new HostProcess({retain: () => () => {}, request: async () => {
    if (!recovered) throw new Error('Bridge closed')
    return {observation: {...status, stdout: '', stderr: '', cursor: 0, more: false}, finished: true, cleanupFailure: null}
  }} as unknown as HostBridge, 'lost')
  await assert.rejects(lost.done, /unconfirmed/)
  assert.equal(lost.status.state, 'unknown')
  assert.equal(lost.status.exitCode, null)
  assert.match(lost.status.reason!, /Bridge closed/)
  recovered = true
  await lost.read()
  assert.deepEqual(lost.status, status, 'A later original-owner receipt resolves uncertain termination')
  assert.equal(lost.cleanupFailure, undefined)
  await assert.rejects(lost.done, /unconfirmed/, 'The original failed wait remains failed')
})

test('confirmed process termination survives lost stop and result-release acknowledgements', async () => {
  const waiting = Promise.withResolvers<any>(), stopping = Promise.withResolvers<void>()
  const status = {state: 'exited', exitCode: 0, signal: null, timedOut: false, truncated: false}
  const requests: string[] = []
  const handle = new HostProcess({retain: () => () => {}, request: async (input: {action: string}) => {
    requests.push(input.action)
    return input.action === 'wait' ? waiting.promise : stopping.promise
  }} as unknown as HostBridge, 'original')
  const stopped = handle.stop()
  waiting.resolve({status, finished: true, cleanupFailure: null})
  await handle.done
  stopping.reject(new Error('Bridge closed after exit'))
  await stopped
  await handle.stop()
  assert.deepEqual(handle.status, status)
  assert.equal(handle.cleanupFailure, undefined)
  assert.deepEqual(requests, ['wait', 'stop'])
  const completedRequests: string[] = []
  let retained = false
  const completed = new HostProcess({retain: () => {retained = true; return () => {retained = false}}, request: async (input: {action: string}) => {
    completedRequests.push(input.action)
    if (input.action === 'release') throw new Error('Bridge closed after output was read')
    return {status, finished: true, cleanupFailure: null}
  }} as unknown as HostBridge, 'completed')
  await completed.done
  await completed.stop()
  assert.deepEqual(completed.status, status)
  assert.deepEqual(completedRequests, ['wait'])
  assert.equal(retained, true)
  await completed.release?.()
  await completed.release?.()
  assert.equal(retained, false, 'Lost disposal acknowledgement does not pin an idle connection')
  assert.deepEqual(completed.status, status)
  assert.equal(completed.cleanupFailure, undefined)
  assert.deepEqual(completedRequests, ['wait', 'release'])
})

test('a host read crossing completion returns terminal facts with the earlier output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-host-terminal-read-')), owners = join(root, 'owners')
  const directory = join(owners, new Content('original', 1024).ref.slice(7)), token = 'a'.repeat(64)
  await mkdir(directory, {recursive: true, mode: 0o700})
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const running = {state: 'running', exitCode: null, signal: null, timedOut: false, truncated: false,
    stdout: 'Earlier bytes', stderr: '', cursor: 1, more: false}
  let finished = false, version = ''
  const server = createServer((request, response) => {void (async () => {
    assert.equal(request.headers.authorization, 'Bearer ' + token)
    const input = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString())
    response.setHeader('x-berry-owner', token)
    if (input.action === 'read') {
      entered.resolve()
      await release.promise
      response.end(JSON.stringify({value: running}))
    } else {
      assert.equal(input.action, 'status')
      response.end(JSON.stringify({value: {token, version, finished, offset: 0,
        observation: {...running, state: finished ? 'exited' : 'running', exitCode: finished ? 7 : null}}}))
    }
  })().catch(error => response.destroy(error))})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: process.env.PATH!, HOME: root, USERPROFILE: root}})
  t.after(async () => {
    release.resolve()
    await bridge.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, {recursive: true, force: true})
  })
  const request = <T>(value: Parameters<HostBridge['request']>[0]) => bridge.request<T>(value, t.signal, 35000)
  version = (await request<{version: string}>({action: 'configure', package: 'terminal-read', directory: owners, workspace: root})).version
  await writeFile(join(directory, 'owner.json'), JSON.stringify({role: 'command', token, version,
    context: {cwd: root, deadline: null}, port: (server.address() as {port: number}).port}))
  await request({action: 'attach', call: 'original'})
  const reading = request({action: 'read', call: 'original', after: 0})
  await entered.promise
  finished = true
  assert.partialDeepStrictEqual(await request({action: 'wait', call: 'original', milliseconds: 25000}),
    {finished: true, status: {state: 'exited', exitCode: 7}})
  release.resolve()
  assert.partialDeepStrictEqual(await reading, {finished: true,
    observation: {state: 'exited', exitCode: 7, stdout: 'Earlier bytes', cursor: 1}})
})

test('retiring multiple completed owners survives handle cache eviction and never launches another process', {timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-retirement-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))], environment: {PATH: process.env.PATH!}})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const request = <T>(value: Parameters<HostBridge['request']>[0]) => bridge.request<T>(value, t.signal, 35000)
  await request({action: 'configure', package: 'retirement', directory: join(directory, 'owners'), workspace: directory})
  for (const call of ['native', 'mcp']) {
    await request({action: 'own', call, launch: {command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: directory, timeout: 30000, bytes: 65536}, environment: []})
    await request({action: 'stop', call})
  }
  const owners = await readdir(join(directory, 'owners'))
  // The second attach evicts the first completed handle before its stop.
  await request({action: 'attach', call: 'native'})
  await request({action: 'attach', call: 'mcp'})
  const retired = await Promise.all(['native', 'mcp'].map(call => request({action: 'stop', call})))
  for (const status of retired) assert.partialDeepStrictEqual(status, {finished: true, cleanupFailure: null, status: {state: 'exited'}})
  assert.deepEqual(await readdir(join(directory, 'owners')), owners)
})

test('host discovery serves observations without acquiring execution dependencies', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-observation-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/host-observation.mjs', import.meta.url))],
    environment: Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
      && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME'].includes(name.toUpperCase()))) as Record<string, string>})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const info = await bridge.request<{platform: string}>({action: 'info'}, t.signal)
  assert.equal(info.platform, process.platform)
  const scan = await bridge.request<{candidates: unknown[]}>({action: 'scan', workspace: directory, profiles: []}, t.signal)
  assert.deepEqual(scan.candidates, [])
  await assert.rejects(bridge.request({action: 'configure', package: 'explicit', workspace: directory,
    directory: join(directory, 'owners')}, t.signal), /Execution graph was requested/)
})

test('host project workspaces retain their scope, file versions and verified transfer without widening the default root', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-projects-')), workspace = join(directory, 'workspace'), project = join(directory, 'project')
  await Promise.all([mkdir(workspace), mkdir(project)])
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))], environment: {PATH: process.env.PATH!}})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', package: 'projects', directory: join(directory, 'owners'), workspace}, signal())
  const base = await bridge.request<{root: string; version: string}>({action: 'workspace', path: '.'}, signal())
  const baseScope = {workspace: base.root, workspaceVersion: base.version}
  const source = join(workspace, 'attachment.txt'), text = 'Original attachment 🍓'
  await bridge.request({...baseScope, action: 'write-text', path: source, content: text}, signal())
  const selected = await bridge.request<{root: string; version: string}>({action: 'workspace', path: project}, signal())
  const scope = {workspace: selected.root, workspaceVersion: selected.version}
  const lifetime = new AbortController()
  t.after(() => lifetime.abort())
  const changes = bridge.stream({...scope, action: 'changes', recursive: true}, AbortSignal.any([lifetime.signal, t.signal]))[Symbol.asyncIterator]()
  assert.deepEqual((await changes.next()).value, ['.'])
  await assert.rejects(bridge.request({...baseScope, action: 'write-text', path: join(project, 'escape.txt'), content: 'No'}, signal()),
    error => error instanceof HostError && error.kind === 'refusal' && /leaves the workspace/.test(error.message))
  assert.equal((await bridge.request<{root: string}>({action: 'workspace', path: directory}, signal())).root, directory)
  const expected = {bytes: Buffer.byteLength(text), sha256: 'sha256:' + createHash('sha256').update(text).digest('hex')}
  await bridge.request({...scope, action: 'restore-file', source, path: '.berry-attachments/original.txt', expected}, signal())
  await assert.rejects(bridge.request({...scope, action: 'restore-file', source: join(directory, 'missing'),
    path: '.berry-attachments/original.txt', expected}, signal()), /absent destination/)
  const read = await bridge.request<{content: string; version: string}>({...scope, action: 'read-text', path: '.berry-attachments/original.txt', line: 1}, signal())
  assert.equal(read.content, text)
  const listing = await bridge.request<{entries: {name: string}[]}>({...scope, action: 'list', path: '.berry-attachments', limit: 1000}, signal())
  assert.deepEqual(listing.entries.map(entry => entry.name), ['original.txt'])
  const metadata = await bridge.request<{size: number; etag: string}>({...scope, action: 'file', path: '.berry-attachments/original.txt'}, signal())
  const part = await bridge.request<{raw: string}>({...scope, action: 'file', path: '.berry-attachments/original.txt', offset: 0, length: metadata.size, etag: metadata.etag}, signal())
  assert.equal(Buffer.from(part.raw, 'base64').toString(), text)
  assert.equal(metadata.size, Buffer.byteLength(text))
  const next = await changes.next()
  assert.ok(Array.isArray(next.value) && next.value.some(path => typeof path === 'string' && path.startsWith('.berry-attachments')))
  lifetime.abort()
  await assert.rejects(changes.next(), /abort/i)
  assert.equal(bridge.pending, 0, 'Stopping one observation releases its request without closing the Computer')
  assert.equal(await bridge.request({...scope, action: 'directory', path: '.'}, signal()), project)
  await assert.rejects(bridge.request({...scope, action: 'write-text', path: '.berry-attachments/original.txt', content: 'Overwrite'}, signal()), /absent destination/)
  await assert.rejects(bridge.request({...scope, workspaceVersion: 'changed', action: 'read-text', path: '.', line: 1}, signal()))
  await assert.rejects(bridge.request({...scope, action: 'restore-file', source, path: 'wrong.txt', expected: {...expected, sha256: 'sha256:' + '0'.repeat(64)}}, signal()))
  const edited = Buffer.from([0, 255, 0, 128, 42]), changed = {bytes: edited.length, sha256: 'sha256:' + createHash('sha256').update(edited).digest('hex')}
  await writeFile(source, edited)
  const replacement = {...scope, action: 'restore-file', source, path: '.berry-attachments/original.txt', expected: changed}
  await assert.rejects(bridge.request({...replacement, version: fileVersionFromDigest(changed.sha256)}, signal()), /Version conflict/)
  assert.equal(await readFile(join(project, replacement.path), 'utf8'), text)
  await bridge.request({...replacement, version: read.version}, signal())
  assert.deepEqual(await readFile(join(project, replacement.path)), edited)
  await assert.rejects(bridge.request({...replacement, version: read.version}, signal()), /Version conflict/)
  await assert.rejects(bridge.request({...replacement, version: 123}, signal()), /Invalid workspace file transfer/)
  assert.deepEqual(await readFile(join(project, replacement.path)), edited)
})

test('selected host workspace publication carries the expected file version through staging', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-publication-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: process.env.PATH!, HOME: directory, USERPROFILE: directory}})
  const computer = await HostComputer.open('publication', {kind: 'windows', principal: 'controlled'},
    join(directory, 'routes'), directory, t.signal, async (_endpoint, signal) => ({bridge, information: await bridge.request<HostInformation>({action: 'info'}, signal)}))
  t.after(async () => {await computer.close(); await bridge.close(); await rm(directory, {recursive: true, force: true})})
  // This witness uses a real helper in this OS. Only inter-OS path spelling is
  // substituted; destination validation, transport and publication are real.
  t.mock.method(computer, 'hostFile', async (path: string) => path)
  const workspace = await computer.workspace(directory, t.signal)
  const previous = await workspace.writeText('document', 'Original', undefined, t.signal)
  const bytes = Buffer.from([0, 255, 128, 42]), expected = {bytes: bytes.length,
    sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}
  const write = (version?: string) => workspace.restoreFile('document', (async function* () {yield bytes})(), expected, t.signal, version)
  await assert.rejects(write(), /absent destination/)
  await assert.rejects(write(fileVersionFromDigest(expected.sha256)), /Version conflict/)
  assert.equal(await readFile(join(directory, 'document'), 'utf8'), 'Original')
  assert.deepEqual(await write(previous.version), {path: 'document', bytes: bytes.length, version: fileVersionFromDigest(expected.sha256)})
  await assert.rejects(write(previous.version), /Version conflict/)
  await assert.rejects(workspace.writeText('document', 'Stale', previous.version, t.signal), /Version conflict/)
  await assert.rejects(workspace.readText('missing', 1, undefined, 4096, t.signal), /Path does not exist/)
  assert.deepEqual(await readFile(join(directory, 'document')), bytes)
  const taxes = await computer.workspace('.', t.signal, 'taxes'), family = await computer.workspace('.', t.signal, 'family')
  await taxes.writeText('document', 'Tax bytes', undefined, t.signal)
  await family.writeText('document', 'Family bytes', undefined, t.signal)
  assert.notEqual(taxes.root, family.root)
  assert.equal((await taxes.readText('document', 1, undefined, 4096, t.signal)).content, 'Tax bytes')
  assert.equal((await family.readText('document', 1, undefined, 4096, t.signal)).content, 'Family bytes')
  await assert.rejects(computer.workspace(family.root, t.signal, 'taxes'), /leaves the workspace/)
  assert.deepEqual(await readFile(join(directory, 'document')), bytes, 'Scoped host access preserves unassigned files')
})

test('host file capture follows consumer demand, refuses mutation and releases cancellation without closing the Computer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-capture-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: process.env.PATH!, HOME: directory, USERPROFILE: directory}})
  const computer = await HostComputer.open('capture', {kind: 'windows', principal: 'controlled'},
    join(directory, 'routes'), directory, t.signal, async (_endpoint, signal) => ({bridge, information: await bridge.request<HostInformation>({action: 'info'}, signal)}))
  const readers: FileReader[] = []
  t.after(async () => {for (const reader of readers) await reader.close(); await computer.close(); await rm(directory, {recursive: true, force: true})})
  const workspace = await computer.workspace('.', t.signal)
  const open = async (path: string, signal = t.signal) => {
    const reader = await workspace.file(path, signal)
    readers.push(reader)
    return reader
  }
  const bytes = Buffer.alloc(40 * 1048576 + 17, 0xa7)
  bytes[0] = 0; bytes[bytes.length - 1] = 0xff
  await writeFile(join(directory, 'large'), bytes)
  const source = await open('large')
  assert.equal(source.size, bytes.length)
  const observed = createHash('sha256')
  let size = 0
  for await (const chunk of source.read(0, source.size, t.signal)) {
    observed.update(chunk); size += chunk.length
    await delay(2, undefined, {signal: t.signal})
  }
  assert.equal(size, bytes.length)
  assert.equal(observed.digest('hex'), createHash('sha256').update(bytes).digest('hex'))
  await assert.rejects(Array.fromAsync(source.read(0, source.size + 1, t.signal)), /Invalid file range/)
  // A reader stalled while a reply is in flight keeps its helper: a loaded
  // Mac once paused this process past the helper's former two-second deadline.
  let resumed = 0, stalled = false
  for await (const chunk of source.read(0, source.size, t.signal)) {
    resumed += chunk.length
    if (!stalled && resumed >= 2 * 1048576) {stalled = true; setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500), 1)}
  }
  assert.equal(resumed, bytes.length)

  const changed = source.read(0, source.size, t.signal)[Symbol.asyncIterator]()
  assert.equal((await changed.next()).done, false)
  // Paused demand must retain the original representation identity. A new
  // range cannot quietly substitute the bytes now found at the same path.
  await delay(100, undefined, {signal: t.signal})
  await writeFile(join(directory, 'large'), Buffer.alloc(bytes.length, 42))
  await assert.rejects(async () => {while (!(await changed.next()).done) {}}, /File changed/)

  await writeFile(join(directory, 'last'), 'before')
  const last = await open('last'), final = last.read(0, last.size, t.signal)[Symbol.asyncIterator]()
  assert.deepEqual(await final.next(), {done: false, value: Buffer.from('before')})
  // Some filesystems retain both timestamps for successive writes in one tick.
  // Change size so the representation fence observes this mutation reliably.
  await writeFile(join(directory, 'last'), 'after')
  await assert.rejects(final.next(), /File changed/, 'Completing capture checks the representation again after the final block')

  const controller = new AbortController()
  const cancellable = await open('large', AbortSignal.any([t.signal, controller.signal]))
  const interrupted = cancellable.read(0, cancellable.size, t.signal)[Symbol.asyncIterator]()
  assert.equal((await interrupted.next()).done, false)
  controller.abort()
  await assert.rejects(interrupted.next(), /abort/i)
  assert.equal(bridge.pending, 0)
  assert.equal(await workspace.directory('.'), directory)
  await writeFile(join(directory, 'empty'), '')
  const empty = await open('empty')
  assert.deepEqual(await Array.fromAsync(empty.read(0, 0, t.signal)), [])
  await writeFile(join(directory, 'empty'), 'changed')
  await assert.rejects(Array.fromAsync(empty.read(0, 0, t.signal)), /File changed/)
  await empty.close()
  await assert.rejects(Array.fromAsync(empty.read(0, 0, t.signal)), /abort/i)
})

// Codex in WSL could not find npm: nvm adds itself in the interactive startup
// file, which the helper's clean environment never ran.
test('host processes see the search path the account assembles in its login shell, as its own terminal does',
  {skip: !userInfo().shell?.endsWith('bash') && 'The account shell is not bash'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-path-')), workspace = join(directory, 'workspace'), home = join(directory, 'home')
  await Promise.all([mkdir(workspace), mkdir(home)])
  await writeFile(join(home, '.profile'), 'if [ -n "$BASH_VERSION" ] && [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi\n')
  await writeFile(join(home, '.bashrc'), 'case $- in *i*) ;; *) return;; esac\necho "Welcome"\nexport PATH="$HOME/tools:$PATH"\n')
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: '/usr/bin:/bin', HOME: home}})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', package: 'account-path', directory: join(directory, 'owners'), workspace}, signal())
  await bridge.request({action: 'own', call: 'path', launch: {command: process.execPath, args: ['-e', 'process.stdout.write(process.env.PATH)'],
    cwd: workspace, timeout: 10000, bytes: 65536, orderedOutput: true, inheritEnvironment: ['PATH']}, environment: []}, signal())
  let output = ''
  for (let cursor = 0, i = 0; i < 50; i++) {
    const {observation} = await bridge.request<{observation: {cursor: number; output: string; state: string; more: boolean}}>({action: 'observe', call: 'path', after: cursor, milliseconds: 100}, signal())
    output += observation.output; cursor = observation.cursor
    if (observation.state === 'exited' && !observation.more) break
  }
  assert.ok(output.split(':').includes(join(home, 'tools')), output)
  assert.ok(!output.includes('Welcome'), 'Startup output is not the path')
  await bridge.request({action: 'stop', call: 'path'}, signal())
  await ProcessOwners.erase(join(directory, 'owners'))
})

test('an idle host helper joins shutdown without paying the operation deadline', {timeout: 10000}, async t => {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))], environment})
  t.after(() => bridge.close())
  await bridge.request({action: 'info'}, AbortSignal.timeout(5000))
  const started = performance.now()
  await bridge.close()
  assert.ok(performance.now() - started < 750, 'Idle release must finish before the one-second forced-exit deadline')
})

test('host callbacks retain workspace CAS and ordered process output through the native bridge and owner journal',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-host-callbacks-')),workspace=join(directory,'workspace'),owners=join(directory,'owners')
  await mkdir(workspace)
  const environment=Object.fromEntries(Object.entries(process.env).filter(([name,value])=>value!==undefined
    && ['PATH','SYSTEMROOT','TEMP','TMP','USERPROFILE','HOME','USERNAME','APPDATA','LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string,string>
  const bridges:HostBridge[]=[]
  const open=()=>{const bridge=new HostBridge({command:process.execPath,args:[fileURLToPath(new URL('../adapters/computer/host-worker.ts',import.meta.url))],environment});bridges.push(bridge);return bridge}
  t.after(async()=>{await Promise.allSettled(bridges.map(bridge=>bridge.close()));await rm(directory,{recursive:true,force:true})})
  const signal=()=>AbortSignal.timeout(10000),configure={action:'configure',package:'foreign-computer',directory:owners,workspace}
  const bridge=open(),path=join(workspace,'note.txt')
  // A cold Windows runner can spend more than ten seconds loading the worker's
  // process graph; configuration has the helper's own operation allowance.
  await bridge.request(configure,AbortSignal.timeout(35000),35000)
  await assert.rejects(bridge.request({action: 'attach', call: 'never-started'}, signal()),
    error => error instanceof HostError && error.kind === 'process-absent', 'No owner directory means no process was launched')
  await assert.rejects(bridge.request({action:'write-text',path,content:'Unselected'},signal()), /Selected workspace/)
  await assert.rejects(readFile(path), {code:'ENOENT'})
  await assert.rejects(bridge.request({action:'read-text',path,line:1},signal()), /Selected workspace/)
  const selected=await bridge.request<{root:string;version:string}>({action:'workspace',path:'.'},signal())
  const scope={workspace:selected.root,workspaceVersion:selected.version}
  const saved=await bridge.request<{version:string}>({...scope,action:'write-text',path,content:'First\r\nSecond 🍓\r\nThird\r\n'},signal())
  assert.deepEqual(await bridge.request({...scope,action:'read-text',path,line:2,limit:1},signal()),{content:'Second 🍓\r\n',version:saved.version})
  await assert.rejects(bridge.request({...scope, action: 'write-text', path, content: 'Unsafe replacement'}, signal()), /absent destination/)
  await assert.rejects(bridge.request({...scope, action: 'write-text', path: join(directory, 'outside.txt'), content: 'Escaped'}, signal()), /leaves the workspace/)
  await bridge.request({...scope,action:'write-text',path,content:'Accepted',version:saved.version},signal())
  await assert.rejects(bridge.request({...scope, action: 'write-text', path, content: 'Stale', version: saved.version}, signal()), /Version conflict/)
  assert.equal(await readFile(path,'utf8'),'Accepted')
  // Launching a process has the product's process-owner allowance (RemoteSandbox
  // own/start/attach): a cold runner can take seconds to create the first child.
  // Each part is written only once the previous one was observed, so the order
  // across the process's two pipes is the order it wrote them. Timers 50 ms
  // apart raced on a busy Windows runner ('one🍓two', CI run 39155679016).
  await bridge.request({action:'own',call:'ordered',launch:{command:process.execPath,
    args:['-e',"const fs=require('fs'),seen=name=>new Promise(resolve=>{const poll=setInterval(()=>{if(fs.existsSync(name)){clearInterval(poll);resolve()}},10)});"
      + "(async()=>{process.stdout.write('one');await seen('seen-one');process.stderr.write('two');await seen('seen-two');process.stdout.write('🍓')})()"],
    cwd:workspace,timeout:10000,bytes:65536,orderedOutput:true},environment:[]},AbortSignal.timeout(35000),35000)
  // Its owner starts it and its own timeout ends it. The wait follows that
  // lifetime, not a count of polls: on a cold runner the owner and node can
  // take seconds to start before the first byte.
  let output='',cursor=0,state='starting',more=true
  for(const until=Date.now()+30000;Date.now()<until && (!['exited','unknown'].includes(state) || more);){
    const {observation}=await bridge.request<{observation:{cursor:number;output:string;state:string;more:boolean}}>({action:'observe',call:'ordered',after:cursor,milliseconds:1000},signal())
    output+=observation.output;cursor=observation.cursor;state=observation.state;more=observation.more
    if(output==='one') await writeFile(join(workspace,'seen-one'),'')
    if(output==='onetwo') await writeFile(join(workspace,'seen-two'),'')
  }
  assert.equal(output,'onetwo🍓',`The ordered output of a process observed as ${state}`)
  await bridge.request({action:'stop',call:'ordered'},signal())
  // Retiring an idle native connection attaches to its original process even
  // when this bridge already holds it. Its confirmed exit stays authoritative.
  for (let attempt = 0; attempt < 2; attempt++) {
    await bridge.request({action: 'attach', call: 'ordered'}, signal())
    assert.partialDeepStrictEqual(await bridge.request({action: 'stop', call: 'ordered'}, signal()),
      {finished: true, cleanupFailure: null, status: {state: 'exited'}})
  }
  await bridge.close()
  const restored=open();await restored.request(configure,AbortSignal.timeout(35000),35000);await restored.request({action:'attach',call:'ordered'},AbortSignal.timeout(35000),35000)
  const last=await restored.request<{observation:{output:string}}>({action:'read',call:'ordered',after:cursor},signal())
  assert.equal(last.observation.output,'','A retained terminal cursor must not repeat the last output page: '+JSON.stringify(last))
  await ProcessOwners.erase(owners)
})

test('host transport loss releases finite processes and ports while preserving durable work without replay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-')), workspace = join(directory, 'workspace'), owners = join(directory, 'owners'), marker = join(workspace, 'starts')
  await mkdir(workspace)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridges: HostBridge[] = []
  const open = () => {const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))], environment}); bridges.push(bridge); return bridge}
  t.after(async () => {await Promise.allSettled(bridges.map(bridge => bridge.close())); await ProcessOwners.erase(owners); await rm(directory, {recursive: true, force: true})})
  const signal = t.signal, configure = {action: 'configure', package: 'foreign-computer', directory: owners, workspace}
  const first = open()
  const configuration = await first.request(configure, signal, null)
  const script = 'require("node:fs").appendFileSync(process.argv[1],"one\\n"); process.stdout.write("ready\\n"); setInterval(()=>{},1000)'
  // Transport loss is the tested stop boundary. A separate process timer must
  // not kill the subject before reattachment; cleanup owns its terminal stop.
  await first.request({action: 'own', call: 'original', launch: {command: process.execPath, args: ['-e', script, marker], cwd: workspace, timeout: null, bytes: 65536}, environment: []}, signal, null)
  for (;;) {
    const result = await first.request<{observation: {stdout: string}}>({action: 'observe', call: 'original', after: 0, milliseconds: 100}, signal, null)
    if (result.observation.stdout.includes('ready')) break
  }
  assert.equal(await readFile(marker, 'utf8'), 'one\n')
  await first.request({action: 'start', call: 'finite', launch: {command: process.execPath,
    args: ['-e', 'require("node:http").createServer().listen(0,"127.0.0.1",function(){process.stdout.write(JSON.stringify({pid:process.pid,port:this.address().port})+"\\n")})'],
    cwd: workspace, timeout: null, bytes: 1024}, environment: []}, signal, null)
  let finite!: {pid: number; port: number}, orphan: number | undefined
  t.after(() => {if (orphan !== undefined) try {process.kill(orphan, 'SIGKILL')} catch {}})
  for (;;) {
    const result = await first.request<{observation: {stdout: string}}>({action: 'observe', call: 'finite', after: 0, milliseconds: 100}, signal, null)
    if (result.observation.stdout.includes('\n')) {finite = JSON.parse(result.observation.stdout); orphan = finite.pid; break}
  }
  await first.close()
  assert.throws(() => process.kill(finite.pid, 0), {code: 'ESRCH'}, 'The helper must join the finite process before exiting')
  orphan = undefined
  const reused = createServer()
  t.after(() => new Promise<void>(resolve => reused.close(() => resolve())))
  await new Promise<void>((resolve, reject) => {reused.once('error', reject); reused.listen(finite.port, '127.0.0.1', resolve)})
  const entry = (await readdir(owners, {withFileTypes: true})).find(item => item.isDirectory())?.name
  const root = join(owners, entry!), identity = await ownerRead<OwnerIdentity>(join(root, 'owner.json'))
  const journal = await OwnerJournal.open(root, identity)
  try {assert.equal(journal.state.finished, false,
    'Losing a transport alone must preserve the original live process; explicit Reset now stops it')}
  finally {journal.close()}
  const restored = open()
  assert.deepEqual(await restored.request(configure, signal, null), configuration)
  await restored.request({action: 'attach', call: 'original'}, signal, null)
  await restored.request({action: 'stop', call: 'original'}, signal, null)
  assert.equal(await readFile(marker, 'utf8'), 'one\n', 'Neither attach nor loss can start another process')
  await ProcessOwners.erase(owners)
})

test('the host Computer reconnects concurrent callers to its original scope and reattaches a live process without launching it again', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-reconnect-')), workspace = join(directory, 'workspace'), home = join(directory, 'home')
  await Promise.all([mkdir(workspace), mkdir(home)])
  const bridges: HostBridge[] = []
  let profile = home, inquiries = 0
  const connect: typeof openHost = async (_endpoint, signal) => {
    const bridge = new HostBridge({command: process.execPath,
      args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))],
      environment: {PATH: process.env.PATH!, HOME: profile, USERPROFILE: profile, ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}})
    bridges.push(bridge)
    const request = bridge.request.bind(bridge)
    t.mock.method(bridge, 'request', <T>(...args: Parameters<HostBridge['request']>): Promise<T> => {
      if (args[0] && typeof args[0] === 'object' && 'action' in args[0] && args[0].action === 'info') inquiries++
      return request<T>(...args)
    })
    return {bridge, information: await bridge.request<HostInformation>({action: 'info'}, signal)}
  }
  const computer = await HostComputer.open('reconnecting', {kind: 'windows', principal: 'controlled'}, join(directory, 'routes'),
    workspace, t.signal, connect)
  t.after(async () => {await computer.close(); await Promise.all(bridges.map(bridge => bridge.close())); await rm(directory, {recursive: true, force: true})})
  assert.equal((await computer.workspace(home, t.signal)).root, home, 'The user can select an existing native folder without another approval')
  await assert.rejects(computer.workspace(join(workspace, 'missing'), t.signal), /Path does not exist/)
  const marker = join(workspace, 'starts')
  const child = await computer.own('original', {command: process.execPath,
    args: ['-e', 'require("node:fs").appendFileSync(process.argv[1],"one\\n"); process.stdout.write("ready"); setInterval(()=>{},1000)', marker],
    cwd: workspace, timeout: 30000, bytes: 65536})
  for (let i = 0; i < 100 && !(await child.observe(0, 100, t.signal)).stdout.includes('ready'); i++) {}
  assert.equal(await readFile(marker, 'utf8'), 'one\n')
  await bridges[0]!.close()
  await assert.rejects(child.done, /unconfirmed/)
  const [path, selected, observation] = await Promise.all([computer.directory(workspace), computer.workspace(workspace, t.signal), child.read(0)])
  assert.equal(bridges.length, 2, 'Concurrent callers share one new connection')
  assert.equal(path, workspace); assert.equal(selected.root, workspace)
  assert.equal(observation.stdout, 'ready')
  await child.stop()
  assert.equal(child.cleanupFailure, undefined)
  assert.notEqual(child.status.state, 'unknown')
  await assert.rejects(child.done, /unconfirmed/)
  assert.equal(await readFile(marker, 'utf8'), 'one\n')
  await bridges[1]!.close()
  profile = join(directory, 'different-profile'); await mkdir(profile)
  await assert.rejects(computer.directory(workspace), /original execution host or Computer configuration changed/)
  assert.equal(bridges[2]!.failed, true, 'A different host profile is released before any command can run')
  await computer.close()
  await assert.rejects(computer.directory(workspace), /closed|closing/)
  assert.equal(bridges.length, 3, 'A closed resource cannot acquire another connection')
  assert.equal(inquiries, bridges.length, 'Each connection supplies its admitted host information without another request')
})

test('completed host turns remain observable through their owner while original duplicate calls refuse', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-capacity-')), workspace = join(directory, 'workspace'), owners = join(directory, 'owners')
  await mkdir(workspace)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../adapters/computer/host-worker.ts', import.meta.url))], environment})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', package: 'foreign-computer', directory: owners, workspace}, signal())
  for (let i = 0; i < 2; i++) {
    const request = {action: 'own', call: 'turn-' + i, launch: {command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: workspace, timeout: 10000, bytes: 65536}, environment: []}
    await bridge.request(request, signal())
    await assert.rejects(bridge.request(request, signal()), /no launch was repeated/)
    await bridge.request({action: 'stop', call: request.call}, signal())
  }
  const observed = await bridge.request<{finished: boolean}>({action: 'read', call: 'turn-0', after: 0}, signal())
  assert.equal(observed.finished, true)
  await ProcessOwners.erase(owners)
})
