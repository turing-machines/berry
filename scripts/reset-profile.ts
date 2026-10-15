import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdir, mkdtemp, writeFile, readFile, stat} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {Session} from 'node:inspector/promises'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {existsSync} from 'node:fs'
import type {Json} from '../machine/memory/value.ts'
import {seedHistory, seedResetConversation} from '../evals/fixtures/reset-workload.ts'

// An explicit immutable distribution may be the subject. The script and its
// output stay outside it; no installed application files or profiles are changed.
const source = resolve(process.argv[3] ?? '.')
const moduleAt = (path: string) => pathToFileURL(join(source, path)).href
const {HostComponents} = await import(moduleAt('composition/components.ts')) as typeof import('../composition/components.ts')
const {buildAssembly, openAssembly, startAssembly} = await import(moduleAt('composition/assembly.ts')) as typeof import('../composition/assembly.ts')
const {Reset, retainMachineSetup} = await import(moduleAt('composition/reset.ts')) as typeof import('../composition/reset.ts')
const {Host} = await import(moduleAt('composition/host.ts')) as typeof import('../composition/host.ts')
const {SystemClock} = await import(moduleAt('adapters/clock/system.ts')) as typeof import('../adapters/clock/system.ts')
const {FileStore} = await import(moduleAt('adapters/stores/file.ts')) as typeof import('../adapters/stores/file.ts')
const {NodeLogging} = await import(moduleAt('adapters/log/node.ts')) as typeof import('../adapters/log/node.ts')
const {address} = await import(moduleAt('machine/memory/value.ts')) as typeof import('../machine/memory/value.ts')
const {History} = await import(moduleAt('machine/history/history.ts')) as typeof import('../machine/history/history.ts')
const {State} = await import(moduleAt('machine/history/state.ts')) as typeof import('../machine/history/state.ts')

// Run through the workload owner. A fresh, retained disposable directory is
// mandatory: this witness never accepts a user's machine path or credentials.
// CPU profiles follow node:inspector's Profiler protocol. FileStore observations
// count actual RPCs, not an assumed cost derived from the number of messages.
const output = resolve(process.argv[2] ?? join(tmpdir(), 'berry-reset-profile'))
await mkdir(output, {recursive: true})
const directory = await mkdtemp(join(output, 'machine-')), file = join(directory, 'machine.sqlite')
const logging = new NodeLogging({service: 'reset-profile', file: join(directory, 'runtime.jsonl')})
const inspector = new Session()
inspector.connect()
await inspector.post('Profiler.enable')
const report: Record<string, unknown> = {directory, source, platform: process.platform, node: process.version, stages: []}
const stages = report.stages as Record<string, unknown>[]
let reads = 0, readBytes = 0, readMs = 0
const get = FileStore.prototype.get
FileStore.prototype.get = async function (...args) {
  const started = performance.now()
  try {
    const values = await get.apply(this, args)
    reads++; readBytes += values.reduce<number>((sum, value) => sum + Buffer.byteLength(value ?? ''), 0)
    return values
  } finally {readMs += performance.now() - started}
}
async function measure<T>(name: string, operation: () => Promise<T>): Promise<T> {
  const loop = monitorEventLoopDelay({resolution: 5})
  loop.enable()
  reads = readBytes = readMs = 0
  await inspector.post('Profiler.start')
  const started = performance.now(), cpu = process.cpuUsage()
  let outcome = 'completed'
  try {return await operation()}
  catch (error) {outcome = 'failed'; throw error}
  finally {
    const durationMs = performance.now() - started, used = process.cpuUsage(cpu)
    const {profile} = await inspector.post('Profiler.stop')
    loop.disable()
    const stage = {name, outcome, durationMs, cpuUserMs: used.user / 1000, cpuSystemMs: used.system / 1000,
      reads, readBytes, readMs, eventLoopMaxMs: loop.max / 1e6, rssBytes: process.memoryUsage().rss}
    stages.push(stage)
    await writeFile(join(directory, name + '.cpuprofile'), JSON.stringify(profile))
    await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(stage))
  }
}
let components: InstanceType<typeof HostComponents> | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined, host: InstanceType<typeof Host> | undefined
let sourceBytes: Uint8Array | undefined
const phases: {phase: string; at: number}[] = []
const reset = new Reset(directory, retainMachineSetup, phase => phases.push({phase, at: performance.now()}), logging.log)
const open = async () => {
  await mkdir(join(directory, 'workspace'), {recursive: true})
  const compiled = join(source, 'assemblies/assistant/machine.bundle')
  const bytes = sourceBytes ??= existsSync(compiled) ? await readFile(compiled)
    : await buildAssembly(join(source, 'assemblies/assistant/machine.yaml'))
  components = await new HostComponents({workspace: join(directory, 'workspace'), state: file,
    environment: {}, credentialEnvironment: {OPENROUTER_API_KEY: 'controlled-unused-reset-key'}},
  undefined, undefined, undefined, undefined, undefined, logging.log).open()
  opened = await openAssembly(file, bytes, components, {}, async () => {throw Error('Profiling must not dispatch provider requests')},
    components.code, undefined, components.files, undefined, logging.log)
  const {machine, assembly} = opened
  await startAssembly(machine, assembly, Date.now(), true)
  host = new Host(machine, {entry: assembly.entry, limits: assembly.limits, entrySelection: assembly.entrySelection,
    token: randomBytes(32).toString('hex')},
    new SystemClock(), () => components!.channels(machine), () => reset.request(machine.id, machine.generation),
    () => reset.capture(machine), logging.log, () => components!.release(machine))
  await host.listen(0)
}
try {
  if (process.argv[4]) {
    // An exported observation may seed an isolated storage witness. Never bind
    // its components, resume its calls or borrow its credentials: this branch
    // exercises only History and the ordinary offline Reset retention owner.
    const history = await measure('import-observation', () => readFile(resolve(process.argv[4]!)).then(bundle =>
      History.open(new FileStore(file), () => assert.fail('Exported identity required'), {bundle})))
    const id = history.machineId, generation = history.generation
    const retained = await retainMachineSetup(new State(history), history)
    report.configuration = {entries: retained.entries.length, preparations: retained.entries.filter(entry => entry.namespace === 'installations').length,
      revision: history.revision, databaseBytes: (await stat(file)).size}
    await history.close()
    reset.request(id, generation)
    await measure('observed-reset', () => reset.complete())
    const restored = await History.open(new FileStore(file), () => assert.fail('Identity must survive'))
    try {
      assert.equal(restored.machineId, id); assert.ok(restored.generation > generation)
      const state = new State(restored)
      for (const entry of retained.entries) assert.equal(address((await state.get(entry.namespace, entry.key)).value), address(entry.value))
      assert.equal(reset.pending, false)
      report.correctness = 'observed configuration retained exactly; original identity; advanced generation; no components, calls or provider dispatch'
    } finally {await restored.close()}
  } else {
  await measure('initial-open', open)
  const machineId = opened!.machine.id
  const selections = () => opened!.machine.selections.map(({version: _version, ...selection}) => selection)
  const selected = selections(), original = opened!.machine.installations.map(item => item.root)
  report.configuration = {selections: selected.length, preparations: original.length, revision: opened!.machine.revision,
    databaseBytes: (await stat(file)).size, chatMessages: 0}
  for (const count of [0, 100, 10000]) {
    let machine = opened!.machine
    const generation = machine.generation
    const seeded = count === 10000 ? await seedHistory(machine, count) : undefined
    const conversation = seeded?.long ?? (count ? await seedResetConversation(machine) : undefined)
    if (seeded) {
      // Opening a machine with this History is measured before resetting it.
      const revision = machine.revision, long = machine.inspect(seeded.long).ports[seeded.long]!.records
      report.history = {records: revision, conversations: seeded.conversations.length, databaseBytes: (await stat(file)).size}
      await measure(count + '-host-close', () => host!.close())
      await measure(count + '-components-close', () => components!.close())
      host = undefined; components = undefined; opened = undefined
      await measure(count + '-open', open)
      machine = opened!.machine
      assert.equal(machine.generation, generation)
      for (const id of seeded.conversations) assert.equal(machine.inspect(id).outcome?.status, 'completed')
      const reopened = machine.inspect(seeded.long).ports[seeded.long]!.records
      assert.deepEqual(reopened, long)
      assert.equal(await machine.value(reopened.at(-1)!.content), await machine.value(long.at(-1)!.content))
      assert.ok(machine.revision >= revision)
    }
    const started = performance.now(), firstStage = stages.length
    reset.request(machine.id, generation)
    await measure(count + '-host-close-capture', () => host!.close())
    await measure(count + '-components-close', () => components!.close())
    host = undefined; components = undefined; opened = undefined
    await measure(count + '-erase-restore', () => reset.complete())
    await measure(count + '-reopen', open)
    assert.equal(opened!.machine.id, machineId)
    assert.ok(opened!.machine.generation > generation)
    assert.equal(address(selections()), address(selected))
    assert.deepEqual(opened!.machine.installations.map(item => item.root), original)
    if (conversation) assert.throws(() => opened!.machine.inspect(conversation))
    assert.equal(reset.pending, false)
    const operationMs = stages.slice(firstStage).reduce((sum, stage) => sum + Number(stage.durationMs), 0)
    stages.push({name: count + '-total', operationMs, withProfilerMs: performance.now() - started, phases: phases.splice(0)})
  }
  const {importBundle} = await import(moduleAt('machine/memory/bundle.ts')) as typeof import('../machine/memory/bundle.ts')
  const exported = importBundle(await opened!.machine.export())
  const captures = [...exported.memory.closure(exported.root)].map(ref=>exported.memory.get(ref))
    .filter((value):value is Record<string,Json> => !!value && typeof value === 'object' && 'implementation' in value && value.implementation === 'routine-v1')
  report.captures = {count: captures.length, bytes: captures.reduce<number>((sum, value) => sum + Buffer.byteLength(JSON.stringify(value)), 0),
    interfaceCopies: captures.reduce<number>((sum, value) => sum + (value.routines as Record<string, unknown>[]).filter(routine => routine.codeInterfaces !== undefined).length, 0)}
  report.correctness = 'same machine; advanced generation; exact preparations and selections; erased activity; no inference'
  }
} finally {
  await host?.close()
  await components?.close()
  await opened?.machine.close()
  FileStore.prototype.get = get
  inspector.disconnect()
  await logging.close()
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2))
}
