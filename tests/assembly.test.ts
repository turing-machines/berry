import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { stringify } from 'yaml'
import { buildAssembly, openAssembly, checkAssembly, startAssembly } from '../composition/assembly.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { WordCount } from '../evals/fixtures/word-count.ts'
import { definition, report } from './fixtures/text-report.ts'
import { compose } from '../composition/compose.ts'
import type { Binding } from '../machine/control/step.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Machine } from '../machine/machine.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'

const noNetwork: typeof fetch = async () => { throw new Error('Unexpected network request') }
const code = new JavaScript()
const installedBase = {code, close: () => code.close(), bindings: [
  {id: 'word-count', version: '1', tool: new WordCount()},
  {id: 'text-report', version: '1', definition, step: report},
] as readonly Binding[]}
const directories: string[] = []
after(async () => {
  await installedBase.close()
  for (const directory of directories) rmSync(directory, {recursive: true, force: true})
})

const base = { capabilities: ['text-report', 'word-count'], entry: 'text-report', permissions: ['word-count'],
  limits: { calls: 4, steps: 8, concurrency: 2, timeout: 60_000 } }
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-assembly-'))
  // Per-test machine close hooks must finish their WAL checkpoints before the
  // file-level owner reclaims these unique temporary directories.
  directories.push(directory)
  const path = join(directory, 'machine.yaml'), state = join(directory, 'state.sqlite')
  const write = (data: unknown) => writeFileSync(path, stringify(data))
  const open = async (installed = installedBase.bindings, keys = {}, storage: string | MemoryStore = new MemoryStore()) => {
    const result = await openAssembly(storage, await buildAssembly(path), {bind: () => installed,
      activeProviders: () => [new OpenRouterComponent(), new AnthropicComponent()]}, keys, noNetwork, installedBase.code)
    t.after(() => result.machine.close())
    return result
  }
  const load = async (installed = installedBase.bindings) => {
    const {machine, assembly} = await open(installed)
    await machine.close()
    return assembly
  }
  return { directory, path, state, write, load, open }
}
async function records(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return db.prepare('SELECT record FROM commits ORDER BY sequence').all().map(row => row.record) }
  finally { db.close() }
}

test('two declarations use the same machine with different entries, permissions and resource limits', async t => {
  const f = fixture(t)
  f.write(base)
  const first = await f.load()
  const machine = await compose(f.state, first.bindings, first.limits.concurrency)
  checkAssembly(machine, first)
  const id = await machine.start(first.entry!.target, 'One two three', first.entry!.permissions,
    { calls: first.limits.calls, steps: first.limits.steps, concurrency: first.limits.concurrency, deadline: Date.now() + first.limits.timeout })
  assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Words: 3' })
  const identity = machine.id
  await machine.close()

  const echo: Binding = { id: 'echo', version: '1', definition: { name: 'echo', description: 'Return the supplied input' },
    step: ({ input }) => ({ state: null, consume: [], calls: [], result: { status: 'completed', content: input ?? 'No input' } }) }
  f.write({ capabilities: ['echo'], entry: 'echo', permissions: [], limits: { calls: 0, steps: 1, concurrency: 1, timeout: 5000 } })
  const second = await f.load([...installedBase.bindings, echo])
  const reopened = await compose(f.state, second.bindings, second.limits.concurrency)
  t.after(async () => await reopened.close())
  checkAssembly(reopened, second)
  assert.equal(reopened.id, identity)
  assert.deepEqual(await reopened.outcome(reopened.inspect(id).outcome!), { status: 'completed', content: 'Words: 3' })
  const next = await reopened.start(second.entry!.target, 'Separate application', second.entry!.permissions,
    { calls: second.limits.calls, steps: second.limits.steps, concurrency: second.limits.concurrency, deadline: Date.now() + second.limits.timeout })
  assert.deepEqual(await reopened.run(next), { status: 'completed', content: 'Separate application' })
  assert.equal(reopened.inspect(next).limits.calls, 0)
  assert.equal(reopened.inspect(next).limits.steps, 1)
  assert.notEqual(next, id)
})

test('assembly reopen retains bound content and resource readers without granting unrelated host Tools',async t=>{
  const f=fixture(t)
  writeFileSync(join(f.directory,'main.md'),'---\nname: main\ndescription: Read owned content when needed.\nlanguage: javascript\ntools: [load, read_resource]\n---\nexport default function(input) { return input }')
  writeFileSync(join(f.directory,'data.json'),'{}')
  writeFileSync(join(f.directory, 'package.yaml'), stringify({kind: 'agent', name:'test/main',version:'1', title:'Test agent',description:'Controlled application fixture',entry:'main', resources:[{uri:'file:///data.json',mimeType:'application/json',path:'data.json'}]}))
  f.write({capabilities:['word-count'],packages: {"test/main": {version: "1", source: './package.yaml'}},entry:"test/main",permissions:[],limits:base.limits})
  const {machine: first, assembly} = await f.open(installedBase.bindings, {}, f.state)
  for(const name of ['load','read_resource']){
    const reader=first.targets.find(target=>target.definition.name===name)!
    assert.ok(reader)
    assert.ok(assembly.entry!.permissions.includes(reader.id))
    assert.ok(!assembly.permissions.includes(reader.id), 'Host grants do not duplicate prepared internal capabilities')
  }
  assert.ok(!assembly.permissions.includes('word-count'))
  const id=await first.start(assembly.entry!.target,'Retained work',assembly.entry!.permissions,
    {calls:4,steps:8,concurrency:1,deadline:Date.now()+30000})
  await first.close()
  const {machine: second, assembly: restored} = await f.open(installedBase.bindings, {}, f.state)
  checkAssembly(second,restored)
  assert.deepEqual(await second.run(id),{status:'completed',content:'Retained work'})
})

test('assembly restart preserves accepted dynamic grants without requiring captured Tool dependencies', async t => {
  const f = fixture(t)
  writeFileSync(join(f.directory, 'main.md'), '---\nname: main\ndescription: Return supplied input.\nlanguage: javascript\n---\nexport default function(input) { return input }')
  writeFileSync(join(f.directory, 'package.yaml'), stringify({kind: 'agent', name: 'test/dynamic', version: '1',
    title: 'Dynamic grants', description: 'Retained grants remain independent of dependencies.', entry: 'main'}))
  f.write({capabilities: ['word-count'], packages: {'test/dynamic': {version: '1', source: './package.yaml'}},
    entry: 'test/dynamic', permissions: ['word-count'], limits: base.limits})
  const {machine: first, assembly} = await f.open(installedBase.bindings, {}, f.state)
  const prepared = first.installations.find(item => item.root === first.selections[0]!.preparation)!
  assert.ok(prepared.installation.permissions.includes('word-count'))
  assert.ok(!prepared.installation.bindings.some(target => target.id === 'word-count'))
  assert.ok(assembly.entry!.permissions.includes('word-count'))
  const id = await first.start(assembly.entry!.target, 'Retained dynamic authority', assembly.entry!.permissions,
    {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 30000}, undefined, assembly.entry!.origin)
  await first.close()
  const {machine: second, assembly: restored} = await f.open(installedBase.bindings, {}, f.state)
  const revision = second.revision
  checkAssembly(second, restored)
  assert.equal(second.revision, revision, 'Startup validation does not rewrite accepted authority')
  assert.deepEqual(second.inspect(id).permissions, assembly.entry!.permissions)
  assert.deepEqual(await second.run(id), {status: 'completed', content: 'Retained dynamic authority'})
})

test('invalid assembly declarations fail before creating a history file', async t => {
  const f = fixture(t)
  const cases = [
    { ...base, capabilities: ['not-installed'] },
    { ...base, capabilities: ['word-count', 'word-count'] },
    { ...base, entry: 'word-count' },
    { ...base, entry: 'missing' },
    { ...base, permissions: ['unavailable'] },
    { ...base, permissions: ['word-count', 'word-count'] },
    { ...base, limits: { ...base.limits, timeout: 0 } },
    { ...base, limits: { ...base.limits, concurrency: 1.5 } },
    { ...base, limits: { ...base.limits, calls: -1 } },
    { ...base, limits: { ...base.limits, extra: 1 } },
    { ...base, import: './arbitrary-code.ts' },
    { ...base, ports: { injected: true } },
    { ...base, startup: false },
    { ...base, startup: true },
    { ...base, models: { catalog: 'unused', connections: [] } },
  ]
  for (const [index, data] of cases.entries()) await t.test(`invalid declaration ${index + 1}`, async () => {
    f.write(data)
    await assert.rejects(() => f.load())
    assert.equal(existsSync(f.state), false)
  })
  writeFileSync(f.path, stringify(base) + 'entry: text-report\n')
  await assert.rejects(() => f.load(), /Map keys must be unique/)
  writeFileSync(f.path, stringify(base).replace('permissions:\n  - word-count', 'permissions: &grant [word-count]') + 'routines: *grant\n')
  await assert.rejects(() => f.load(), /alias/i)
})

test('startup reuses recorded unfinished work without renewing limits and creates a new execution after termination', async t => {
  const f = fixture(t)
  const startup: Binding = { id: 'startup', version: '1', definition: { name: 'startup', description: 'Idle startup' },
    port: { input: true, output: false, limits: { messages: 2, bytes: 1024, pending: 1 } },
    step: () => ({ state: 'waiting', consume: [], calls: [], wait: true }) }
  f.write({ capabilities: ['startup'], entry: 'startup', startup: true, permissions: [], limits: base.limits })
  const assembly = await f.load([startup])
  const machine = await compose(f.state, assembly.bindings, 2)
  const now = Date.now(), id = (await startAssembly(machine, assembly, now))!
  const original = machine.inspect(id), revision = machine.revision
  assert.equal(await startAssembly(machine, { ...assembly, limits: { ...assembly.limits, timeout: 10, calls: 1 } }, now + 1), id)
  assert.equal(machine.revision, revision)
  assert.deepEqual(machine.inspect(id), original)
  await machine.close()
  const reopened = await compose(f.state, assembly.bindings, 2)
  t.after(async () => await reopened.close())
  assert.equal(await startAssembly(reopened, assembly, now + 2), id)
  await reopened.cancel(id)
  const next = (await startAssembly(reopened, assembly, now + 3))!
  assert.notEqual(next, id)
  assert.equal(reopened.inspect(id).outcome?.status, 'cancelled')
  assert.equal(reopened.inspect(next).limits.deadline, now + 3 + assembly.limits.timeout)
  const expired = (await startAssembly(reopened, assembly, now + 4 + assembly.limits.timeout))!
  assert.notEqual(expired, next)
  assert.equal(reopened.inspect(next).limits.deadline, now + 3 + assembly.limits.timeout)
})

test('assembly paths remain relative; model preference retains ports without expanding application grants', async t => {
  const f = fixture(t)
  writeFileSync(join(f.directory, 'report.md'), readFileSync('bundles/text/report.md', 'utf8'))
  writeFileSync(join(f.directory, 'package.yaml'), "kind: agent\nname: test/language-report\nversion: \"1\"\ntitle: Test agent\ndescription: Controlled application fixture\nentry: language-report\n")
  const data = { models: { preference: ['openrouter-haiku-stream'] }, capabilities: ['word-count'],
    packages: {"test/language-report": {version: "1", source: './package.yaml'}}, entry: "test/language-report", permissions: ['word-count', 'openrouter-haiku-stream'], limits: base.limits }
  f.write(data)
  const {assembly, machine} = await f.open(installedBase.bindings, {openrouter: 'fixture', anthropic: 'unselected'})
  assert.ok(machine.targets.some(target => target.definition.name === 'language-report'))
  const generation = assembly.bindings.find(binding => binding.id === 'openrouter-haiku-stream')!
  assert.deepEqual(generation.port, { input: false, output: true, limits: { messages: 8192, bytes: 8388608, pending: 1 } })
  assert.deepEqual(assembly.entry!.permissions, ['openrouter-haiku-stream','word-count'].sort())
  await assert.rejects(() => f.load(), /unavailable/)
  f.write({ ...data, capabilities: ['word-count', 'text-report'], entry: 'text-report',
    permissions: [...data.permissions, 'text-report'] })
  const {assembly: mixed, machine: mixedMachine} = await f.open(installedBase.bindings, {openrouter: 'fixture'})
  assert.equal(mixed.entry!.target, 'text-report')
  assert.ok(mixed.entry!.permissions.includes('text-report'))
  assert.ok(mixedMachine.targets.some(target => target.definition.name === 'language-report'))
  f.write({ ...data, models: { preference: ['missing', 'missing'] } })
  await assert.rejects(() => f.load(), /Invalid assembly model preference|unique nonempty names/)
  f.write({ ...data, permissions: ['openrouter-haiku-stream'] })
  await assert.rejects(() => f.open(installedBase.bindings, {openrouter: 'fixture'}), /not granted/)
  f.write({ ...data, entry: 'missing' })
  await assert.rejects(() => f.open(installedBase.bindings, {openrouter: 'fixture'}), /entry/)
  writeFileSync(join(f.directory, 'duplicate.md'), readFileSync('bundles/text/report.md'))
  f.write(data)
  await assert.rejects(() => f.open(installedBase.bindings, {openrouter: 'fixture'}), /Duplicate routine/)
  rmSync(join(f.directory, 'duplicate.md'))
  f.write({ ...data, models: { preference: ['openrouter-jev'] }, permissions: ['word-count', 'openrouter-jev'] })
  await assert.rejects(() => f.open(installedBase.bindings, {openrouter: 'fixture'}), /outside the supplied permissions/)
  assert.equal(existsSync(f.state), false)
})

test('changed active targets and revoked grants refuse continuation without rewriting history', async t => {
  const f = fixture(t)
  f.write(base)
  const assembly = await f.load()
  const machine = await compose(f.state, assembly.bindings, assembly.limits.concurrency)
  const id = await machine.start(assembly.entry!.target, 'Preserved argument', assembly.entry!.permissions,
    { calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 60_000 })
  const original = machine.inspect(id)
  await machine.close()
  const before = await records(f.state)
  const changed = await f.load(installedBase.bindings.map(binding => binding.id === 'text-report' ? { ...binding, version: '2' } : binding))
  const incompatible = await compose(f.state, changed.bindings, changed.limits.concurrency)
  assert.throws(() => checkAssembly(incompatible, changed), /Active binding.*changed/)
  await incompatible.close()
  assert.deepEqual(await records(f.state), before)

  f.write({ ...base, permissions: [] })
  const revoked = await f.load()
  const denied = await compose(f.state, revoked.bindings, revoked.limits.concurrency)
  assert.throws(() => checkAssembly(denied, revoked), /permission is no longer granted/)
  await denied.close()
  assert.deepEqual(await records(f.state), before)

  f.write({ ...base, limits: { calls: 1, steps: 1, concurrency: 1, timeout: 1 } })
  const restored = await f.load()
  const continued = await compose(f.state, restored.bindings, restored.limits.concurrency)
  t.after(async () => await continued.close())
  checkAssembly(continued, restored)
  assert.deepEqual(continued.inspect(id), original)
  assert.deepEqual(await continued.run(id), { status: 'completed', content: 'Words: 2' })
  assert.deepEqual(continued.inspect(id).limits, original.limits)
})

test('startup refuses an assembly that does not match the configured machine before admitting content', async t => {
  const f = fixture(t)
  f.write(base)
  const original = await f.load()
  const machine = await compose(f.state, original.bindings, original.limits.concurrency)
  t.after(async () => await machine.close())
  const changed = await f.load(installedBase.bindings.map(binding => binding.id === 'text-report' ? { ...binding, version: '2' } : binding))
  const revision = machine.revision
  await assert.rejects(async () => await startAssembly(machine, changed, Date.now()), /Assembly binding.*changed/)
  assert.equal(machine.revision, revision)
  assert.equal(machine.executions.length, 0)
})

test('startup follows its own continuation when another instance of the same export is newer', async t => {
  const f = fixture(t)
  const chat: Binding = { id: 'chat', version: '1', definition: { name: 'chat', description: 'Independent conversation' },
    port: { input: true, output: true, limits: { messages: 8, bytes: 8192, pending: 4 } },
    step: () => ({ state: null, consume: [], calls: [], wait: true }), resume: ({ state }) => state }
  f.write({ capabilities: ['chat'], entry: 'chat', startup: true, permissions: [], limits: base.limits })
  const assembly = await f.load([chat]), machine = await compose(f.state, assembly.bindings, 1)
  t.after(() => machine.close())
  const initial = (await startAssembly(machine, assembly, Date.now()))!
  await machine.cancel(initial)
  const limits = { calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 60000 }
  const retained = await machine.resume(initial, limits)
  const other = await machine.start('chat', undefined, [], limits, 'instance:another')
  await machine.cancel(other)
  const newer = await machine.resume(other, limits)
  Object.defineProperty(machine, 'executions', { get() { throw new Error('Startup must use indexed queries') } })
  assert.equal(await startAssembly(machine, assembly, Date.now()), retained)
  assert.notEqual(retained, newer)
})

test('desktop host Step replacement retires startup work without renewing it', async t => {
  const f = fixture(t)
  const chat: Binding = { id: 'chat', version: '1', definition: { name: 'chat', description: 'Conversation' },
    port: { input: true, output: true, limits: { messages: 8, bytes: 8192, pending: 4 } },
    step: () => ({ state: 'retained', consume: [], calls: [], wait: true }), resume: ({ state }) => state }
  f.write({ capabilities: ['chat'], entry: 'chat', startup: true, permissions: [], limits: base.limits })
  const original = await f.load([chat])
  const first = await compose(f.state, original.bindings, 1)
  const id = (await startAssembly(first, original, Date.now()))!
  const drive = first.run(id)
  await first.cancel(id)
  await drive
  // Continue once to leave an active, waiting tip under the previous binding.
  const active = await first.resume(id, { calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 60000 })
  await first.close()
  const updated = await f.load([{ ...chat, version: '2' }])
  const machine = await compose(f.state, updated.bindings, 1)
  t.after(async () => await machine.close())
  await assert.rejects(async () => await startAssembly(machine, updated, Date.now()), /Active binding/)
  const count = machine.executions.length
  assert.equal(await startAssembly(machine, updated, Date.now(), true), active)
  assert.equal(machine.executions.length, count)
  assert.equal(machine.inspect(active).outcome?.status, 'cancelled')
  assert.equal(machine.inspect(active).target.version, '1')
  const next = await machine.resume(active, { calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 60000 }, [])
  assert.equal(machine.inspect(next).target.version, '2')
  assert.equal((await machine.value(machine.inspect(next).state!)), 'retained')
  assert.equal(machine.inspect(next).calls.length, 0)
  assert.equal(machine.inspect(next).waitingInput, true)
})

test('preflight compares outstanding Tool targets and their ports before recovery or dispatch', async t => {
  const f = fixture(t)
  f.write(base)
  let invoked = 0
  const installed = installedBase.bindings.map(binding => binding.id !== 'word-count' ? binding : {
    ...binding, port: { input: false, output: true, limits: { messages: 8, bytes: 10000, pending: 1 } },
    tool: { definition: 'tool' in binding ? binding.tool.definition : binding.definition, execute: async (_args: unknown, call: { signal: AbortSignal }) => {
      invoked++
      await new Promise<void>((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true }))
      return { isError: false, content: 1 }
    } },
  })
  const assembly = await f.load(installed)
  const control = (await Control.open((await History.open(new FileStore(f.state), () => 'assembly-test')), new Bindings(assembly.bindings), new SystemClock(), 2))
  const id = await control.start(assembly.entry!.target, 'Input', assembly.entry!.permissions,
    { calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 60_000 })
  await control.pump()
  assert.equal(invoked, 1)
  assert.equal(control.view(id).calls[0]!.outcome, null)
  await control.close()
  const before = await records(f.state)
  const changed = await f.load(installed.map(binding => binding.id === 'word-count' ? { ...binding, port: {
    input: false, output: true, limits: { messages: 9, bytes: 10000, pending: 1 },
  } } : binding))
  const reopened = await compose(f.state, changed.bindings, 2)
  assert.throws(() => checkAssembly(reopened, changed), /Active binding.*word-count/)
  await reopened.close()
  assert.equal(invoked, 1)
  assert.deepEqual(await records(f.state), before)
})

test('selected code ports remain usable through the public machine API', async t => {
  const f = fixture(t)
  const binding: Binding = { id: 'ask', version: '1', definition: { name: 'ask', description: 'Wait for input' },
    port: { input: true, output: true, limits: { messages: 8, bytes: 10000, pending: 2 } },
    step: ({ messages }) => messages.length
      ? { state: 'done', consume: [], calls: [], consumeMessages: messages.map(message => message.id), result: { status: 'completed', content: messages[0]!.content } }
      : { state: 'waiting', consume: [], calls: [], wait: true, updates: [{ kind: 'message', content: 'Which format?' }] } }
  f.write({ capabilities: ['ask'], entry: 'ask', permissions: [], limits: base.limits })
  const assembly = await f.load([binding])
  const control = (await Control.open((await History.open(new FileStore(f.state), () => 'port-test')), new Bindings(assembly.bindings), new SystemClock(), 2))
  const machine = new Machine(control)
  t.after(async () => await machine.close())
  checkAssembly(machine, assembly)
  const id = await machine.start(assembly.entry!.target, undefined, assembly.entry!.permissions,
    { calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 60_000 })
  await control.pump()
  assert.equal((await machine.read(id)).records[0]!.content, 'Which format?')
  await machine.send(id, { id: 'answer', content: 'Plain text' })
  assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Plain text' })
})
