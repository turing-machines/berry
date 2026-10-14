import {LocalComputerResource} from '../components/computer/resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { Processes } from '../components/computer/processes.ts'
import { processTools } from '../components/computer/tools.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Json } from '../machine/memory/value.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {contentToolName} from '../native/content.ts'
import { setup } from './helpers.ts'
import {realpathSync} from 'node:fs'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import {Process} from '../components/computer/process.ts'

type Observation = { session_id: string; stdout: string; stderr: string; cursor: number; more: boolean;
  state: string; exitCode: number | null; signal: string | null; timedOut: boolean; truncated: boolean; deadline: number }
const clock = new SystemClock(), signal = new AbortController().signal
const environment = { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }

test('a self-exiting process with excessive output joins its original child without a cleanup refusal', {timeout: 10000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-exiting-output-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const child = new Process({command: process.execPath,
    args: ['-e', "process.stdout.write('x'.repeat(1048576), () => process.exit(0))"],
    cwd: root, timeout: 5000, bytes: 4096}, environment, clock)
  t.after(async () => {await child.stop(); await child.done})
  await child.ready
  await child.done
  assert.equal(child.cleanupFailure, undefined)
  assert.equal(child.finished, true)
  assert.equal(child.read().stdout, 'x'.repeat(4096))
  assert.equal(child.read().truncated, true)
})

test('Windows refuses a process without cleanup authority before creating its side effect', {skip:process.platform!=='win32'}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'berry-cleanup-admission-')), marker=join(root,'unexpected.txt')
  t.after(()=>rm(root,{recursive:true,force:true}))
  assert.throws(()=>new Process({command:process.execPath,args:['-e',"require('node:fs').writeFileSync('unexpected.txt','effect')"],
    cwd:root,timeout:5000,bytes:1024},{},clock),/requires SystemRoot before launch/)
  await clock.wait(200)
  await assert.rejects(readFile(marker),{code:'ENOENT'})
  const accepted=new Process({command:process.execPath,args:['-e','process.stdin.resume()'],cwd:root,timeout:5000,bytes:1024},environment,clock)
  t.after(async()=>{await accepted.stop();await accepted.done})
  await accepted.ready;await accepted.stop();await accepted.done
  assert.equal(accepted.cleanupFailure,undefined)
})

test('large requested waits yield within host policy without rejecting input or changing the process deadline', async t => {
  const root = await mkdtemp(join(tmpdir(),'berry-wait-cap-')), workspace = new Workspace(root)
  const observed: number[] = []
  const clock = new class extends SystemClock {
    override wait(ms: number, signal?: AbortSignal) {
      observed.push(ms)
      return super.wait(ms === Processes.maxWait ? 1 : ms,signal)
    }
  }()
  const processes = new Processes(workspace, clock, new LocalComputerResource('computer', environment, clock)), tools = processTools('computer', processes)
  t.after(async()=>{await processes.close();await workspace.close();await rm(root,{recursive:true,force:true})})
  const invoke = (name:string,args:Json)=>tools.find(tool=>tool.definition.name===name)!.execute(args,{id:name,signal})
  const first = await invoke("computer.exec",{command:process.execPath,args:['-e',"process.stdin.resume()"],yield_time_ms:120000,timeout:120000})
  assert.equal(first.isError,false)
  const started = first.content as Observation
  const next = await invoke("computer.write_stdin",{session_id:started.session_id,after:started.cursor,yield_time_ms:60000})
  assert.equal(next.isError,false)
  assert.equal((next.content as Observation).deadline,started.deadline)
  assert.equal(observed.filter(ms=>ms===Processes.maxWait).length,2)
  assert.equal(observed.filter(ms=>ms===120000).length,1,'Only the original process lifetime uses the long timeout')
  assert.ok(!observed.includes(60000))
  const end = await invoke("computer.write_stdin",{session_id:started.session_id,end:true,yield_time_ms:60000})
  assert.equal(end.isError,false)
})

test('an empty cwd uses the workspace root through the shared directory resolver', async t => {
  const f = await fixture(t)
  const result = await f.call("computer.exec", {command: process.execPath, args: ['-e', 'process.stdout.write(process.cwd())'], cwd: ''})
  assert.equal(result.isError, false)
  assert.equal((result.content as Observation).stdout, f.workspace.root)
})

test('a refused command string explains argv without running a shell or rejecting spaced executable paths', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t)
  for (const mode of [{}, { yield_time_ms: 0 }]) {
    const result = await f.call("computer.exec", { command: `${process.execPath} -e 'require("node:fs").writeFileSync("unexpected", "effect")'`, ...mode })
    assert.equal(result.isError, true)
    assert.match(String(result.content), /ENOENT/)
    assert.match(String(result.content), /command.*one executable.*args/)
    await assert.rejects(readFile(join(f.root, 'unexpected')), { code: 'ENOENT' })
  }
  const executable = join(f.root, 'node with spaces')
  await symlink(process.execPath, executable)
  const result = await f.call("computer.exec", { command: executable, args: ['-e', 'process.stdout.write("exact argument")'] })
  assert.equal(result.isError, false)
  assert.equal((result.content as Observation).stdout, 'exact argument')
})

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-computer-')), workspace = new Workspace(root)
  const processes = new Processes(workspace, clock, new LocalComputerResource('computer', environment, clock)), tools = processTools('computer', processes)
  t.after(async () => { await processes.close(); await workspace.close(); await rm(root, { recursive: true, force: true }) })
  let calls = 0
  const call = (name: string, args: Json, abort = signal) => tools.find(tool => tool.definition.name === name)!
    .execute(args, { id: `computer-${++calls}`, signal: abort })
  const start = async (code: string, fields: Record<string, Json> = {}, abort = signal) => {
    const result = await call("computer.exec", { command: process.execPath, args: ['-e', code], yield_time_ms: 0, timeout: 5000, ...fields }, abort)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return result.content as Observation
  }
  const observe = async (id: string, fields: Record<string, Json> = {}, abort = signal) => {
    const result = await call("computer.write_stdin", { session_id: id, yield_time_ms: 100, ...fields }, abort)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return result.content as Observation
  }
  const drain = async (initial: Observation, until: (value: Observation) => boolean) => {
    let result = initial, stdout = result.stdout, stderr = result.stderr
    const deadline = Date.now() + 7000
    while (!until(result) || result.more) {
      assert.ok(Date.now() < deadline, 'Process witness reached its deadline')
      result = await observe(result.session_id, { after: result.cursor })
      stdout += result.stdout; stderr += result.stderr
    }
    return { ...result, stdout, stderr }
  }
  return { root, workspace, processes, tools, call, start, observe, drain }
}

test('yielded sessions preserve exact stdin, EOF, output cursors and a fixed lifetime after the launching call ends', async t => {
  const f = await fixture(t), launch = new AbortController()
  const first = await f.start(`process.stdout.write('ready'); process.stdin.setEncoding('utf8');
    let input = ''; process.stdin.on('data', data => { input += data; process.stdout.write(data) });
    process.stdin.on('end', () => { require('node:fs').writeFileSync('input.txt', input); process.stderr.write('finished'); process.exitCode = 7 })`, {}, launch.signal)
  launch.abort()
  const ready = await f.drain(first, page => page.stdout.includes('ready'))
  const again = await f.observe(first.session_id, { after: 0, yield_time_ms: 0 })
  assert.equal(again.stdout, ready.stdout)
  assert.equal(again.deadline, first.deadline)
  const sent = await f.observe(first.session_id, { chars: '🌍 exact', after: ready.cursor })
  const closed = await f.observe(first.session_id, { end: true, after: sent.cursor })
  const done = await f.drain(closed, page => page.state === 'exited')
  assert.equal(done.exitCode, 7)
  assert.equal(done.timedOut, false)
  assert.equal(done.deadline, first.deadline)
  assert.equal(await readFile(join(f.root, 'input.txt'), 'utf8'), '🌍 exact')
  assert.equal((await f.call("computer.write_stdin", { session_id: first.session_id, chars: 'late' })).isError, true)
})

test('output pages preserve Unicode and can be replayed without consuming a hidden cursor', async t => {
  const f = await fixture(t), expected = '🌍'.repeat(22000)
  const first = await f.start(`process.stdout.write('🌍'.repeat(22000)); process.stderr.write('diagnostic')`)
  const done = await f.drain(first, page => page.state === 'exited')
  assert.equal(done.stdout, expected)
  assert.equal(done.stderr, 'diagnostic')
  assert.equal(done.truncated, false)
  const replay = await f.drain(await f.observe(first.session_id, { after: 0 }), page => page.state === 'exited')
  assert.equal(replay.stdout, expected)
  assert.equal(replay.cursor, done.cursor)
})

test('a cancelled observation leaves the session alive; explicit termination stops it', async t => {
  const f = await fixture(t)
  const first = await f.start(`process.stdout.write('ready'); process.stdin.on('data', data => process.stdout.write(data)); setInterval(() => {}, 1000)`)
  const ready = await f.drain(first, page => page.stdout.includes('ready'))
  const abort = new AbortController()
  const waiting = f.observe(first.session_id, { after: ready.cursor, yield_time_ms: 30000 }, abort.signal)
  const cancelled = assert.rejects(waiting, /abort/i)
  abort.abort()
  await cancelled
  const echoed = await f.drain(await f.observe(first.session_id, { chars: 'still alive', after: ready.cursor }), page => page.stdout.includes('still alive'))
  assert.equal(echoed.state, 'running')
  const ended = await f.observe(first.session_id, { terminate: true, after: echoed.cursor })
  assert.equal(ended.state, 'exited')
  assert.equal(ended.timedOut, false)
})

test('invalid cursors and conflicting operations reject input before effects', async t => {
  const f = await fixture(t)
  const first = await f.start(`let text = ''; process.stdin.on('data', data => { text += data });
    process.stdin.on('end', () => { require('node:fs').writeFileSync('observed.txt', text) })`)
  for (const fields of [{ after: 999, chars: 'wrong' }, { terminate: true, chars: 'wrong' }]) {
    assert.equal((await f.call("computer.write_stdin", { session_id: first.session_id, ...fields })).isError, true)
  }
  await f.drain(await f.observe(first.session_id, { chars: 'accepted', end: true }), page => page.state === 'exited')
  assert.equal(await readFile(join(f.root, 'observed.txt'), 'utf8'), 'accepted')
})

test('repeated schema refusals reach MiniMax context and only corrected stdin can dispatch', async t => {
  const f = await fixture(t)
  const started = await f.start(`let value='';process.stdin.on('data',data=>value+=data);
    process.stdin.on('end',()=>require('node:fs').writeFileSync('accepted.txt',value));`)
  const stdin = f.tools.find(tool => tool.definition.name === "computer.write_stdin")!
  let requests = 0
  const send: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init!.body))
    assert.equal(body.model, 'minimax/minimax-m3')
    const name = contentToolName(targetOf(binding))
    const schema = body.tools.find((item: any) => item.function.name === name).function.parameters
    assert.deepEqual(schema.properties.yield_time_ms, stdin.definition.input!.properties!.yield_time_ms)
    const refusals = body.messages.filter((message: any) => message.role === 'tool'
      && message.content.includes('rejected before dispatch'))
    assert.equal(refusals.length, Math.min(requests, 2), 'Earlier refusals remain in later provider requests')
    for (const [index, message] of refusals.entries()) {
      assert.equal(message.tool_call_id, 'provider-' + index)
      assert.match(message.content, /yield_time_ms: expected >= 0/)
      assert.match(message.content, /not the process lifetime/)
      assert.ok(message.content.includes('received ' + [-1, -2][index]))
    }
    const index = requests++
    const message = index < 3 ? {role:'assistant', content:null, tool_calls:[{id:'provider-' + index, type:'function',
      function:{name, arguments:JSON.stringify({session_id:started.session_id,
        chars:index < 2 ? 'must not write' : 'accepted', end:true, yield_time_ms:[-1,-2,0][index]})}}]}
      : {role:'assistant', content:'done'}
    return Response.json({choices:[{finish_reason:index < 3 ? 'tool_calls' : 'stop', message}]})
  }
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter:'fixture-key'}, send, ['openrouter-minimax-m3'])
  const binding: Binding = {id:"computer.write_stdin", version:f.processes.version, tool:stdin}
  const [routine] = composeRoutines([parseRoutine(`---
name: witness
description: Correct arguments after a refusal
model: {select: {operation: generation, interaction: request}}
tools: [computer.write_stdin]
---
Write once to the supplied process.
`)], catalog, [binding], [...catalog.bindings.map(binding => binding.id), binding.id]).routines
  const {control} = await setup([...catalog.bindings, binding, routine!.binding])
  t.after(() => control.close())
  const id = await control.start('witness', 'Run the check', routine!.permissions, {calls:20,steps:20,concurrency:1,deadline:10000})
  assert.equal((await control.run(id)).status, 'completed')
  const writes = control.view(id).calls.filter(call => call.target?.definition.name === "computer.write_stdin")
  assert.deepEqual(writes.map(call => call.dispatched), [false,false,true])
  assert.deepEqual(writes.map(call => call.outcome?.status), ['failed','failed','completed'])
  await f.drain(await f.observe(started.session_id), page => page.state === 'exited')
  assert.equal(await readFile(join(f.root, 'accepted.txt'), 'utf8'), 'accepted')
  assert.equal(requests, 4)
})

test('session timeout, output overflow and host capacity have finite observable outcomes', async t => {
  const f = await fixture(t)
  const timeout = await f.drain(await f.start(`setInterval(() => {}, 1000)`, { timeout: 150 }), page => page.state === 'exited')
  assert.equal(timeout.timedOut, true)
  const overflow = await f.drain(await f.start(`process.stdout.write('x'.repeat(1100000)); setInterval(() => {}, 1000)`), page => page.state === 'exited')
  assert.equal(overflow.truncated, true)
  assert.equal(overflow.stdout.length, 1048576)
  for (let count = 0; count < 8; count++) await f.start(`setInterval(() => {}, 1000)`)
  const refused = await f.call("computer.exec", { command: process.execPath, args: ['-e', 'throw Error("must not launch")'], yield_time_ms: 0 })
  assert.equal(refused.isError, true)
  assert.match(String(refused.content), /capacity/)
  await f.processes.close()
})

test('accepted process observations survive recovery while host handles are never reconstructed or commands replayed', async t => {
  const f = await fixture(t)
  const main: Binding = { id: 'launch', version: '1', definition: { name: 'launch', description: 'Launch a computer session', output: { type: 'object' } },
    step: ({ state, results }) => state === null ? { state: true, consume: [], calls: [{ target: "computer.exec", args: {
      command: process.execPath, args: ['-e', `require('node:fs').appendFileSync('effects', 'x'); process.stdout.write('recorded'); setInterval(() => {}, 1000)`],
      yield_time_ms: 1000, timeout: 5000,
    } }] } : { state, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome } }
  const bindings = f.tools.map(tool => ({ id: tool.definition.name, version: f.processes.version, tool }))
  const first = await setup([main, ...bindings])
  const id = await first.control.start('launch', undefined, ["computer.exec"], { calls: 1, steps: 4, concurrency: 1, deadline: 10000 })
  const outcome = await first.control.run(id)
  assert.equal(outcome.status, 'completed')
  const session = outcome.content as Observation
  assert.equal(session.stdout, 'recorded')
  await first.control.close()
  await f.processes.close()
  const fresh = new Processes(f.workspace, clock, new LocalComputerResource('computer', environment, clock)), tools = processTools('computer', fresh)
  t.after(() => fresh.close())
  const restored = await setup([main, ...tools.map(tool => ({ id: tool.definition.name, version: fresh.version, tool }))],
    new MemoryStore(await Array.fromAsync(first.store.read())))
  t.after(() => restored.control.close())
  assert.deepEqual(await restored.control.run(id), outcome)
  const lost = await tools[1]!.execute({ session_id: session.session_id }, { id: 'read-after-restart', signal })
  assert.equal(lost.isError, true)
  assert.match(String(lost.content), /Unknown process session/)
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'x')
})

test('long process lifetimes automatically yield a bounded observation without changing noninteractive stdin', async t => {
  const f = await fixture(t)
  const result = await f.call("computer.exec", {command: process.execPath,
    args: ['-e', 'process.stdin.resume(); process.stdin.on("end", () => {console.log("stdin closed"); setInterval(() => {}, 1000)})'], timeout: 60000})
  assert.equal(result.isError, false)
  const page = result.content as Observation
  assert.equal(typeof page.session_id, 'string')
  assert.equal(page.state, 'running')
  const ready = await f.drain(page, value => value.stdout.includes('stdin closed'))
  assert.equal(ready.deadline, page.deadline)
  const end = await f.observe(page.session_id, {terminate: true, after: ready.cursor})
  assert.equal(end.state, 'exited')
  assert.equal(end.timedOut, false)
})

// An observer had to copy the packaged runtime's absolute path, with its
// 64-character content hash, into every command and once dropped ten characters
// of it. The host's runtime is named `node` whenever the configured PATH
// resolves that name to this very executable; a PATH that hides or shadows it
// keeps the absolute path, which is then the only true name.
test('the host runtime is named node when the configured PATH resolves it to this executable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-runtime-name-')), workspace = new Workspace(root)
  t.after(() => rm(root, {recursive: true, force: true}))
  const own = dirname(realpathSync(process.execPath)), base = process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {}
  const named = new Processes(workspace, clock, new LocalComputerResource('computer', {...base, PATH: own}, clock))
  assert.equal(named.runtime, 'node')
  const [exec] = processTools('computer', named)
  assert.match(exec!.definition.description, /Node runtime: "node"\./)
  const result = await exec!.execute({command: 'node', args: ['-p', 'process.execPath']}, {id: 'runtime-name', signal})
  assert.equal(realpathSync((result.content as Observation).stdout.trim()), realpathSync(process.execPath), 'The short name runs this executable')
  // Hidden: no node on the configured PATH. Shadowed: another file named node comes first.
  assert.equal(new Processes(workspace, clock, new LocalComputerResource('computer', {...base, PATH: root}, clock)).runtime, process.execPath)
  const shadow = join(root, 'shadow')
  await mkdir(shadow)
  await writeFile(join(shadow, process.platform === 'win32' ? 'node.exe' : 'node'), '')
  assert.equal(new Processes(workspace, clock, new LocalComputerResource('computer', {...base, PATH: shadow + delimiter + own}, clock)).runtime, process.execPath)
  await named.close()
})
