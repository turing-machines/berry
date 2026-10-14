import {LocalComputerResource} from '../components/computer/resource.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Processes } from '../components/computer/processes.ts'
import { processTools, commandPort } from '../components/computer/tools.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Port } from '../machine/ports/port.ts'
import type { Json } from '../machine/memory/value.ts'
import type { Binding } from '../machine/control/step.ts'
import { setup, program } from './helpers.ts'

const clock = new SystemClock()
const signal = new AbortController().signal
function port(emit: (message: Parameters<Port['emit']>[0]) => number | Promise<number>): Port {
  return { emit: async message => emit(message), emitBatch: messages => Promise.all(messages.map(emit)), receive: async () => { throw new Error('No input') } }
}
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-exec-'))
  const processes = new Processes(new Workspace(root), clock, new LocalComputerResource('computer', { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, clock))
  const exec = processTools('computer', processes)[0]!
  t.after(async () => { await processes.close(); await rm(root, { recursive: true, force: true }) })
  const run = (code: string, options: { signal?: AbortSignal; port?: Port; timeout?: number } = {}) => exec.execute({
    command: process.execPath, args: ['-e', code], ...(options.timeout ? { timeout: options.timeout } : {}),
  }, { id: 'exec-test', signal: options.signal ?? signal, ...(options.port ? { port: options.port } : {}) })
  return { root, exec, processes, run }
}
async function waitFor(check: () => boolean | Promise<boolean>, timeout = 3000): Promise<void> {
  const deadline = Date.now() + timeout
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error('Witness timed out')
    await clock.wait(10)
  }
}
async function stopped(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0)
    // Linux may retain an orphan zombie until its init reaps it. It cannot execute.
    if (process.platform === 'linux') return /\) Z /.test(await readFile(`/proc/${pid}/stat`, 'utf8'))
    return false
  } catch (error) {
    if (['ESRCH', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return true
    throw error
  }
}

test('exec shares workspace, closes stdin, preserves UTF-8 fragments and reports nonzero exit', async t => {
  const f = await fixture(t)
  const messages: Json[] = []
  const result = await f.run(`const b = Buffer.from('🌍'); process.stdout.write(b.subarray(0, 2));
    setTimeout(() => { process.stdout.write(b.subarray(2)); process.stderr.write('diagnostic'); }, 15);
    process.stdin.resume(); process.stdin.on('end', () => { process.exitCode = 7; });`, {
    port: port(message => { messages.push(message.content); return messages.length }),
  })
  assert.equal(result.isError, false)
  assert.deepEqual(result.content, { stdout: '🌍', stderr: 'diagnostic', exitCode: 7, signal: null, timedOut: false, truncated: false })
  assert.equal(messages.filter(value => (value as { stream: string }).stream === 'stdout').map(value => (value as { text: string }).text).join(''), '🌍')
  const env = await f.run(`process.stdout.write(JSON.stringify({ cwd: process.cwd(), keys: Object.keys(process.env).sort() }))`)
  const parsed = JSON.parse((env.content as { stdout: string }).stdout)
  assert.equal(parsed.cwd, f.root)
  // CoreFoundation may add its encoding selection after exec on macOS.
  assert.deepEqual(parsed.keys.filter((key: string) => process.platform !== 'darwin' || key !== '__CF_USER_TEXT_ENCODING'), ['LANG', 'PATH'])
  const absent = await f.exec.execute({ command: '/nonexistent/berry-executable' }, { id: 'missing', signal })
  assert.equal(absent.isError, true)
})

test('output overflow and timeout terminate commands within finite bounds', async t => {
  const f = await fixture(t)
  const overflow = await f.run(`process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000)`)
  assert.equal((overflow.content as { truncated: boolean }).truncated, true)
  assert.equal(Buffer.byteLength((overflow.content as { stdout: string }).stdout), 65_536)
  const began = Date.now()
  const timeout = await f.run(`process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`, { timeout: 500 })
  assert.equal((timeout.content as { timedOut: boolean }).timedOut, true)
  assert.equal((timeout.content as { signal: string }).signal, 'SIGKILL')
  assert.ok(Date.now() - began < 2500)
})

test('spawn refusals retain OS diagnostics in both command modes and release capacity', async t => {
  const f = await fixture(t)
  const blocked = join(f.root, 'not-executable')
  await writeFile(blocked, 'not an executable', { mode: 0o600 })
  for (const yielded of [false, true]) {
    const cases = [[join(f.root, 'missing'), 'ENOENT'], ...(process.platform === 'win32' ? [] : [[blocked, 'EACCES']])]
    for (const [command, code] of cases) {
      for (let attempt = 0; attempt < 9; attempt++) {
        const result = await f.exec.execute({ command: command!, ...(yielded ? { yield_time_ms: 0 } : {}) }, { id: 'spawn', signal })
        assert.equal(result.isError, true)
        assert.match(String(result.content), new RegExp(code!))
        assert.ok(String(result.content).includes(command!))
      }
    }
  }
  const result = await f.exec.execute({ command: process.execPath, args: ['-e', 'console.log(process.cwd())'], cwd: f.root }, { id: 'healthy', signal })
  assert.equal(result.isError, false)
  assert.equal((result.content as { stdout: string }).stdout.trim(), f.root)
})

test('cancellation and host close join process-group cleanup including descendants', async t => {
  const f = await fixture(t)
  for (const hostClose of [false, true]) {
    const abort = new AbortController()
    const pids: number[] = []
    const running = f.run(`const { spawn } = require('node:child_process');
      process.on('SIGTERM', () => {});
      spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'inherit', 'inherit'] });
      console.log(process.pid); setInterval(() => {}, 1000);`, {
      signal: abort.signal, port: port(message => {
        pids.push(...(message.content as { text: string }).text.trim().split(/\s+/).map(Number))
        return 1
      }),
    })
    const rejected = assert.rejects(running, /abort/i)
    await waitFor(() => pids.length === 2)
    if (hostClose) await f.processes.close()
    else abort.abort()
    await rejected
    for (const pid of pids) await waitFor(() => stopped(pid))
  }
  await assert.rejects(f.run(''), /closed/)
})

test('leader exit terminates a descendant retaining output pipes', async t => {
  const f = await fixture(t)
  let pid = 0
  const result = await f.run(`const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.once('data', data => { process.stdout.write(data); process.exit(0); });`, {
    port: port(message => { pid = Number((message.content as { text: string }).text.trim()); return 1 }),
  })
  assert.equal((result.content as { exitCode: number }).exitCode, 0)
  assert.ok(pid > 0)
  await waitFor(() => stopped(pid))
})

test('port publication failure stops the process and rejects success', async t => {
  const f = await fixture(t)
  let pid = 0
  await assert.rejects(f.run(`console.log(process.pid); setInterval(() => {}, 1000)`, {
    port: port(message => { pid = Number((message.content as { text: string }).text.trim()); throw new Error('Injected port persistence failure') }),
  }), /Injected port/)
  assert.ok(pid > 0)
  await waitFor(() => stopped(pid))
})

test('unconfirmed cleanup refuses later commands before effects and retains its diagnostic', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-cleanup-')), workspace = new Workspace(root)
  const processes = new Processes(workspace, clock, new LocalComputerResource('computer', { PATH: '/usr/bin:/bin' }, clock)), exec = processTools('computer', processes)[0]!
  let escaped = 0
  t.after(async () => {
    if (escaped) { try { process.kill(escaped, 'SIGKILL') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error } }
    await assert.rejects(processes.close(), /Process cleanup could not be confirmed/)
    await workspace.close()
    await rm(root, { recursive: true, force: true })
  })
  // Deliberately leave the supported process group while retaining its pipe.
  const code = `const child = require('node:child_process').spawn(process.execPath,
    ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'],
    { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }); child.unref();`
  await assert.rejects(exec.execute({ command: process.execPath, args: ['-e', code] }, {
    id: 'uncertain', signal, port: port(message => { escaped = Number((message.content as { text: string }).text.trim()); return 1 }),
  }), /Process closure not observed/)
  assert.ok(escaped > 0)
  const refused = await exec.execute({ command: process.execPath, args: ['-e', `require('node:fs').writeFileSync('must-not-exist', 'effect')`] }, { id: 'refused', signal })
  assert.equal(refused.isError, true)
  assert.match(String(refused.content), /Process cleanup could not be confirmed: Process closure not observed/)
  await assert.rejects(readFile(join(root, 'must-not-exist')), { code: 'ENOENT' })
})

test('recorded exec progress survives recovery without repeating a possibly executed command', async t => {
  const f = await fixture(t)
  const binding: Binding = { id: "computer.exec", version: f.processes.version, tool: f.exec, port: commandPort }
  const main = program(({ state, results }) => state === null ? { state: 'waiting', consume: [], calls: [{ target: "computer.exec", args: {
    command: process.execPath, args: ['-e', `require('node:fs').appendFileSync('effects', 'x'); console.log('accepted'); setInterval(() => {}, 1000)`],
  } }] } : { state: 'done', consume: results.map(result => result.id), calls: [],
    result: { status: 'completed', content: results.map(result => result.outcome.status) } })
  const first = await setup([main, binding])
  const id = await first.control.start('main', undefined, ["computer.exec"], { calls: 1, steps: 3, concurrency: 1, deadline: 10000 })
  await first.control.pump()
  const call = first.control.view(id).calls[0]!.id
  await waitFor(async () => (await first.control.read(call)).records.length > 0)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  await f.processes.close()
  const observed = await readFile(join(f.root, 'effects'), 'utf8')
  const freshProcesses = new Processes(new Workspace(f.root), clock, new LocalComputerResource('computer', { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, clock))
  const fresh = processTools('computer', freshProcesses)[0]!
  t.after(async () => await freshProcesses.close())
  let dispatches = 0
  const recovered = await setup([main, { ...binding, tool: { definition: fresh.definition, execute(args, call) {
    dispatches++
    return fresh.execute(args, call)
  } } }], new MemoryStore(records))
  t.after(async () => await recovered.control.close())
  assert.deepEqual(await recovered.control.run(id), { status: 'completed', content: ['unknown'] })
  assert.equal((await recovered.control.read(call)).records.length, 1)
  assert.equal(dispatches, 0)
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), observed)
  assert.equal(observed, 'x')
})
