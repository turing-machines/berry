import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {SystemClock} from '../adapters/clock/system.ts'
import {localCommands} from '../adapters/computer/command.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {receiptUnavailable} from '../runtime/control/outcome.ts'
import type {Executor} from '../runtime/control/executor.ts'
import {History} from '../runtime/history/history.ts'
import {HistoryExpired} from '../runtime/history/history-expired.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {assembleControl} from '../runtime/runtime.ts'

test('a finite command runs in the selected local workspace and recovers its original exit without a second launch', {timeout: 30000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-finite-command-'))
  const files = join(root, 'files'), owners = join(root, 'processes')
  await mkdir(files)
  await mkdir(join(files, 'selected'))
  await symlink(root, join(files, 'outside'), 'junction')
  const workspace = new Workspace(files), entries = localCommands(workspace, owners).facilities, binding = entries[0]![1]
  const runtime = assembleControl({id: 'local', identify: randomUUID, bindings: [binding], clock: new SystemClock(),
    limits: {sessions: 8, calls: 16, dispatches: 2, receipts: 32, cleanupMs: 5000, valueBytes: 8 * 1024 * 1024, io: {messages: 8, bytes: 65536}}})
  t.after(async () => {try {await runtime.close()} finally {await rm(root, {recursive: true, force: true})}})
  const run = async (input: Record<string, string | string[] | number>, permissions = [binding.id]) => {
    const admitted = await runtime.start(binding.id, input, {permissions, deadline: Date.now() + 15000, id: randomUUID()})
    return admitted.attachment!.done
  }
  const recorder = 'const fs=require("node:fs"); fs.appendFileSync("ran.txt","x"); process.stdout.write(fs.readFileSync(0,"utf8")); process.stderr.write("diagnostic"); process.exitCode=3'
  // A complete one-MiB observation includes both streams and multibyte input.
  const input = {command: process.execPath, args: ['-e', recorder], stdin: '🌍'.repeat(262141) + 'xy', cwd: 'selected', timeout: 120000}
  const session = await run(input), call = session.thread.call
  const original = {attempt: 1, sessionId: session.id, threadId: session.thread.id,
    content: {open: async () => assert.fail('Finite command lookup must read the original process receipt')}}
  assert.equal(call.outcome?.status, 'completed', JSON.stringify(call.outcome))
  assert.deepEqual(call.outcome?.value, {stdout: input.stdin, stderr: 'diagnostic', exitCode: 3, signal: null, timedOut: false, truncated: false})
  const reopened = localCommands(new Workspace(files), owners).facilities[0]![1].executor
  assert.deepEqual(await reopened.lookup!(call.id, input, t.signal, original), call.outcome)
  const oversized = await run({...input, stdin: input.stdin + '🌍🌍xyz'})
  assert.equal(oversized.thread.call.outcome?.status, 'failed')
  assert.match(String(oversized.thread.call.outcome?.value), /1048576 UTF-8 bytes/)
  assert.equal(await readFile(join(files, 'selected/ran.txt'), 'utf8'), 'x')
  for (const cwd of ['../', 'outside']) assert.equal((await run({...input, cwd})).thread.call.outcome?.status, 'failed')
  await assert.rejects(run(input, []))
  assert.deepEqual(await reopened.lookup!('missing', input, t.signal, original), receiptUnavailable)
  const missing = {command: 'berry-missing-executable'}
  const refusedSession = await run(missing), refused = refusedSession.thread.call
  assert.equal(refused.outcome?.status, 'failed')
  assert.match(String(refused.outcome.value), /berry-missing-executable/)
  assert.deepEqual(await reopened.lookup!(refused.id, missing, t.signal, original), receiptUnavailable)
  assert.deepEqual(await reopened.lookup!(refused.id, missing, t.signal, {...original, sessionId: refusedSession.id,
    threadId: refusedSession.thread.id}), refused.outcome)
  const noisy = 'process.stdout.write("x".repeat(1024 * 1024 + 1), () => setTimeout(() => { process.exitCode = 7 }, 100))'
  const noisyInput = {command: process.execPath, args: ['-e', noisy]}
  const completed = await run(noisyInput), receipt = completed.thread.call.outcome
  assert.equal(receipt?.status, 'completed')
  assert.deepEqual(receipt.value, {stdout: 'x'.repeat(1024 * 1024), stderr: '', exitCode: 7, signal: null, timedOut: false, truncated: true})
  assert.deepEqual(await reopened.lookup!(completed.thread.call.id, noisyInput, t.signal,
    {...original, sessionId: completed.id, threadId: completed.thread.id}), receipt)
  const timed = (await run({command: process.execPath, args: ['-e', 'process.stderr.write("x".repeat(1024 * 1024 + 1)); setInterval(()=>{},60000)'], timeout: 1500})).thread.call
  const status = timed.outcome?.value as {timedOut: boolean; truncated: boolean}
  assert.equal(status.timedOut, true)
  assert.equal(status.truncated, true)
})


test('a chat resumes after a workspace change and releases only its admitted process', {timeout: 30000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-delete-process-'))
  const owners = join(root, 'owners')
  const workspace = join(root, 'workspace'), nextWorkspace = join(root, 'next')
  await Promise.all([mkdir(workspace), mkdir(nextWorkspace)])
  const original = localCommands(new Workspace(workspace), owners)
  const next = localCommands(new Workspace(nextWorkspace), owners)
  const command = original.facilities[0]![1]
  let childId = ''
  const chat: Executor = {async execute(ctx) {
    if (ctx.resumption?.operation === 'io.read') {
      if (ctx.resumption.message.done) return {status: 'completed', value: null}
      assert.deepEqual(ctx.operation.list(), [])
      assert.throws(() => ctx.operation.list([command.id]), /unavailable/)
      await ctx.io.write(ctx.resumption.message.value)
      return {continuation: ctx.continuation!, wait: {operation: 'io.read'}}
    }
    const child = await ctx.call(command.id, {command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], yield_time_ms: 10})
    childId = child.id
    const outcome = await child.wait()
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
    return {continuation: {position: 'waiting', state: null}, wait: {operation: 'io.read'}}
  }}
  const store = await SQLiteStore.open(join(root, 'runtime.sqlite'), {entries: 64, valueBytes: 2097152, pending: 16, timeoutMs: 5000})
  const config = {id: 'local', custody: 'supervisor', history: new History('local', store, store.limits), identify: randomUUID, clock: new SystemClock(),
    limits: {sessions: 4, calls: 8, dispatches: 4, receipts: 16, cleanupMs: 5000, valueBytes: 262144, io: {messages: 4, bytes: 4096}}}
  let runtime: ReturnType<typeof assembleControl>
  t.after(async () => {
    await runtime?.close()
    await Promise.all([original.computer.close(), next.computer.close()])
    await store.close()
    await rm(root, {recursive: true, force: true})
  })
  const entry = {id: 'chat', body: null, imports: {[command.id]: command.id}, executor: chat,
    packageOrigin: {name: 'chat', root: 'sha256:' + 'a'.repeat(64)}}
  runtime = assembleControl({...config, bindings: [command, entry]})
  const grant = {scope: 'operator', permissions: ['chat', command.id], deadline: Date.now() + 30000}
  const {sessionId} = await runtime.start('chat', null, {...grant, persist: true, id: 'saved-chat'})
  assert.equal((await runtime.waitSession(grant.scope, sessionId, undefined, t.signal, 'settled')).status, 'waiting-for-input')
  await runtime.resident(sessionId).detach()
  await runtime.close()
  assert.equal(await original.computer.processes.resident(childId, sessionId), true)
  const replacement = next.facilities[0]![1]
  assert.notDeepEqual(replacement.body, command.body)
  runtime = assembleControl({...config, bindings: [replacement, entry]})
  const client = runtime.connect({...grant, entries: [], deleteSessions: true})
  try {
    await runtime.recoverOwned(t.signal)
    const request = {value: 'continue', requestId: 'message'}
    const accepted = await client.writeSessionInput(sessionId, request, t.signal)
    const session = await runtime.attach(sessionId)
    assert.deepEqual(await session.read(t.signal), {done: false, value: request.value})
    assert.equal(session.readCall(childId).outcome?.status, 'completed')
    assert.equal((await runtime.waitSession(grant.scope, sessionId, undefined, t.signal, 'settled')).status, 'waiting-for-input')
    await runtime.suspend(sessionId)
    assert.deepEqual(await client.writeSessionInput(sessionId, request, t.signal), accepted)
    assert.equal(runtime.active, 0)
    const [owner] = (await readdir(owners, {withFileTypes: true})).filter(entry => entry.isDirectory())
    const identity = join(owners, owner!.name, 'owner.json')
    const receipt = await readFile(identity, 'utf8')
    await writeFile(identity, JSON.stringify({...JSON.parse(receipt), version: 'different-owner'}))
    try {await assert.rejects(client.deleteSession(sessionId), /release is unconfirmed/i)}
    finally {await writeFile(identity, receipt)}
    await client.deleteSession(sessionId)
    await client.deleteSession(sessionId)
    await assert.rejects(runtime.read(sessionId), HistoryExpired)
    await t.waitFor(async () => assert.equal(await original.computer.processes.resident(childId, sessionId), false))
  } finally {client.dispose()}
})
