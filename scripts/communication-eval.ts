import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {models} from '../composition/models.ts'
import {compose} from '../composition/compose.ts'
import {Host} from '../composition/host.ts'
import {Communication, communicationNames} from '../composition/communication.ts'
import {contextTool} from '../composition/context.ts'
import {machineTool} from '../composition/machine-description.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {buildComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import type {Machine} from '../machine/machine.ts'
import {executionStatus} from '../machine/control/execution.ts'
import type {BoundComposition} from '../machine/installations.ts'
import type {Json} from '../machine/memory/value.ts'
import {Api} from '../clients/shared/api.ts'

// Paid integration evaluation: real native conversations, generator, selector,
// code router, ports, SQLite, host and the shared HTTP client. Workers create
// concise plans; this does not evaluate application construction or desktop UI.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-communication-eval-'))
console.log(`Communication evaluation artifacts: ${directory}`)
const clock = new SystemClock(), code = new JavaScript(), token = randomBytes(32).toString('hex')
const selected = [modelDefaults.generation.request, modelDefaults.generation.stream, modelDefaults.classification]
const requests: {model: string; status: number | null; elapsedMs: number}[] = []
let attempts = 0
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: process.env.OPENROUTER_API_KEY}, async (url, init) => {
  if (++attempts > 120) throw new Error('Communication evaluation provider request allowance exceeded')
  const started = Date.now(), model = JSON.parse(String(init?.body)).model
  try {
    const response = await fetch(url, init)
    requests.push({model, status: response.status, elapsedMs: Date.now() - started})
    return response
  } catch (error) { requests.push({model, status: null, elapsedMs: Date.now() - started}); throw error }
}, selected)
const paths = ['tests/fixtures/communication/main.md', 'tests/fixtures/communication/developer.md',
  ...['route', 'routing/choice', 'messaging'].map(name => `bundles/assistant/${name}.md`)]
const bytes = buildComposition(paths.map(path => ({path, content: readFileSync(path, 'utf8')})), 'coordinator', ['developer'], [...communicationNames, "machine.context.read", "machine.catalog.read"])
writeFileSync(join(directory, 'composition.bundle'), bytes)
const graph = importBundle(bytes), grants = [...communicationNames, "machine.context.read", "machine.catalog.read", ...selected, 'coordinator', 'developer', 'route_request', 'route_choice']
const limits = {calls: 512, steps: 2048, concurrency: 4, deadline: Date.now() + 3600000}
let machine!: Machine, communication!: Communication, native!: BoundComposition, host: Host | undefined, api!: Api, coordinator!: string
const results: Record<string, unknown>[] = []
let activeScenario: string | undefined
let report: Record<string, unknown> = {status: 'failed'}
const open = async () => {
  machine = await compose(join(directory, 'machine.sqlite'), owner => {
    communication = new Communication(owner, clock, grants, {version: graph.root, entries: () => native.exports})
    const context = contextTool({atCall: id => owner.queries.atCall(id), value: ref => owner.value(ref), describeState: view => owner.describeState(view)})
    const metadata = machineTool(owner, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
      components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()})
    native = loadComposition(ref => graph.memory.get(ref), graph.root, catalog, [...communication.bindings, context, metadata], grants, code, false)
    return native.bindings
  }, 4)
  await machine.admit(bytes)
  const entry = native.exports.find(entry => entry.target === 'coordinator')!
  coordinator ??= await machine.start(entry.target, undefined, entry.permissions, limits)
  host = new Host(machine, {token, executionId: coordinator, entry,
    limits: {calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, timeout: 3600000}}, clock, [communication.resource])
  api = new Api({url: await host.listen(), token}, fetch)
}
// Event-driven completion: no inference polling and no repeated trace scraping.
const settle = () => new Promise<void>((resolve, reject) => {
  let checking = false, dirty = false, finished = false
  const timer = setTimeout(() => done(new Error('Scenario did not settle within ten minutes')), 600000)
  const done = (error?: unknown) => { if (finished) return; finished = true; clearTimeout(timer); unwatch(); error ? reject(error) : resolve() }
  const check = async () => {
    dirty = true
    if (checking || finished) return
    checking = true
    try {
      do {
        dirty = false
        const failures = machine.executions.filter(view => view.outcome && view.outcome.status !== 'completed')
        assert.deepEqual(failures.map(view => ({id: view.id, outcome: view.outcome})), [])
        const busy = machine.executions.some(view => executionStatus(view) === 'running')
        const observations = await communication.observations.list()
        assert.equal(communication.observations.failure, null)
        assert.ok(observations.every(item => item.status === 'active' || item.status === 'completed'), JSON.stringify(observations))
        const behind = observations.some(item => item.status === 'active' && item.cursor < machine.inspect(item.request.execution).ports[item.request.execution]!.records.length)
        if (!busy && !behind && !dirty) done()
      } while (dirty && !finished)
    } catch (error) { done(error) } finally { checking = false }
  }
  const unwatch = machine.watch(error => { if (error) done(error); else void check() })
  void check()
})
const readPort = async (id: string) => {
  const records: Awaited<ReturnType<Machine['read']>>['records'][number][] = []
  let cursor = 0
  for (;;) {
    const page = await machine.read(id, cursor, 128)
    records.push(...page.records)
    if (!page.more) return records
    cursor = page.cursor
  }
}
const peers = () => machine.queries.list({target: 'developer', roots: true, limit: 32}).items
const calls = () => machine.executions.flatMap(view => view.calls)
const payload = (call: Pick<ReturnType<typeof calls>[number], 'args'>) => machine.value(call.args!)
const send = async (name: string, content: string, verify: (previous: Set<string>) => Promise<void>) => {
  activeScenario = name
  const before = new Set(calls().map(call => call.id)), started = Date.now(), count = requests.length
  await api.send(coordinator, {id: name, content}, AbortSignal.timeout(30000))
  await settle()
  // Same client retry must not generate another decision, delivery or inference.
  const accepted = calls().length
  await api.send(coordinator, {id: name, content}, AbortSignal.timeout(30000))
  assert.equal(calls().length, accepted)
  await verify(before)
  const observed = await api.calls(coordinator, AbortSignal.timeout(30000))
  assert.ok(observed.calls.length)
  results.push({name, request: content, status: 'passed', elapsedMs: Date.now() - started, providerRequests: requests.length - count,
    calls: calls().filter(call => !before.has(call.id)).map(call => ({id: call.id, target: call.target?.id, status: call.outcome?.status}))})
}
const projects = [
  ['Cedar', 'food diary with photo upload and calorie estimates'],
  ['Harbor', 'meeting organizer with agenda reminders'],
  ['Quartz', 'household invoice scanner and expense tracker'],
  ['Maple', 'hiking route planner and packing checklist'],
  ['Orchid', 'garden watering journal'],
  ['Nimbus', 'language learning vocabulary trainer'],
  ['Copper', 'home equipment maintenance tracker'],
  ['Lighthouse', 'reading list and book notes'],
] as const
const ids: string[] = []
try {
  await open()
  for (const [index, [name, purpose]] of projects.entries()) {
    const request = `Create a new independent agent for ${name}, a ${purpose}.`
    await send(`create-${name}`, request, async before => {
      const all = peers()
      assert.equal(all.length, index + 1, 'Exactly one independent agent for each new task')
      const peer = all.find(view => !ids.includes(view.id))!
      assert.ok(peer)
      assert.equal(await machine.value(peer.input!), request, 'The original request is unchanged')
      ids.push(peer.id)
      assert.equal(calls().filter(call => !before.has(call.id) && call.target?.id === 'route_choice').length, 1)
      assert.equal((await communication.observations.list()).length, ids.length)
    })
    if (index === 3) {
      const revision: number = machine.revision, count: number = requests.length
      await host!.close(); await open(); await settle()
      assert.equal(machine.revision, revision, 'Opening retained idle work does not execute it again')
      assert.equal(requests.length, count)
      results.push({name: 'restart-four-resident-agents', status: 'passed', instanceIds: [...ids]})
    }
  }
  for (const [index, request] of [
    [0, 'In Cedar, add a weekly calorie chart to the food diary.'],
    [5, 'In Nimbus, add spaced repetition to the vocabulary trainer.'],
  ] as const) await send(`followup-${projects[index]![0]}`, request, async before => {
    assert.equal(peers().length, 8)
    const deliveries = calls().filter(call => !before.has(call.id) && call.target?.id === "machine.execution.send")
    assert.equal(deliveries.length, 1)
    const input = await payload(deliveries[0]!) as {execution: string; content: Json}
    assert.equal(input.execution, ids[index]); assert.equal(input.content, request)
    assert.equal((await communication.observations.list()).length, 8, 'No duplicate subscription on a follow-up')
  })
  await send('ambiguous', 'Make the interface prettier in one of those applications.', async before => {
    assert.equal(peers().length, 8)
    const actions = calls().filter(call => !before.has(call.id) && ["machine.execution.send", "machine.execution.start"].includes(call.target?.id ?? ''))
    assert.equal(actions.length, 0, 'Ambiguity must not cause delivery')
    const route = calls().find(call => !before.has(call.id) && call.target?.id === 'route_request')
    assert.equal((route?.outcome ? (await machine.outcome(route.outcome)).content as {decision: string} : undefined)?.decision, 'clarify')
  })
  // All eight native agents receive fresh work before waiting for any result.
  // The coordinator must remain usable while notifications arrive independently.
  await Promise.all(ids.map((id, index) => api.send(id, {id: `parallel-${index}`,
    content: `For ${projects[index]![0]}, summarize the next design action in one sentence.`}, AbortSignal.timeout(30000))))
  await send('local-question-during-eight-parallel-tasks', 'What is seven times eight? Answer here; do not send this to another agent.', async before => {
    assert.equal(calls().filter(call => !before.has(call.id) && ["machine.execution.send", "machine.execution.start"].includes(call.target?.id ?? '')).length, 0)
    const records = await readPort(coordinator)
    const start = records.findIndex(record => record.id === 'local-question-during-eight-parallel-tasks')
    assert.ok(records.slice(start + 1).some(record => {
      const content = record.content as {type?: string; response?: {content?: string}}
      return record.direction === 'output' && content?.type === 'response.completed' && /\b56\b/.test(content.response?.content ?? '')
    }), 'The user question must be answered even when peer notifications arrive')
  })
  for (const [index, id] of ids.entries()) {
    const records = await readPort(id)
    assert.equal(records.filter(record => record.direction === 'input' && record.id === `parallel-${index}`).length, 1)
    assert.equal(machine.inspect(id).status, 'idle')
  }
  results.push({name: 'eight-parallel-native-model-tasks', status: 'passed', instanceIds: [...ids]})
  await send('explicit-recipient', `Send exactly "Add export" to execution ${ids[2]}, then acknowledge delivery.`, async before => {
    const fresh = calls().filter(call => !before.has(call.id))
    assert.equal(fresh.filter(call => call.target?.id === 'route_choice').length, 0, 'Explicit delivery bypasses semantic selection')
    const delivery = fresh.find(call => call.target?.id === "machine.execution.send")!
    assert.ok(delivery)
    const input = await payload(delivery) as {execution: string; content: Json}
    assert.equal(input.execution, ids[2]); assert.equal(input.content, 'Add export')
  })
  const recovered: {call: string; retry: string; error: Json}[] = []
  const modelIds = new Set(catalog.bindings.map(binding => binding.id))
  for (const view of await Promise.all(machine.executions.map(view => machine.details(view.id)))) for (const [index, call] of view.calls.entries()) {
    assert.ok(call.outcome, `Unfinished call: ${call.id}`)
    if (call.outcome.status === 'completed') continue
    const error = (call.outcome.content as {error?: {type?: string; retryable?: boolean}})?.error
    assert.ok(call.outcome.status === 'failed' && modelIds.has(call.target!.id)
      && error?.type === 'api_error' && error.retryable === true, `Unexpected failed call: ${JSON.stringify(call)}`)
    const original = await payload(call) as {body: Json}
    let replacement: string | undefined
    for (const retry of view.calls.slice(index + 1)) {
      if (retry.target?.id !== call.target?.id || retry.outcome?.status !== 'completed') continue
      const args = await payload(retry) as {body: Json; retry?: Json}
      if (args.retry && JSON.stringify(args.body) === JSON.stringify(original.body)) { replacement = retry.id; break }
    }
    assert.ok(replacement, `Provider failure has no successful recorded retry: ${call.id}`)
    recovered.push({call: call.id, retry: replacement, error: call.outcome.content})
  }
  const notifications = (await readPort(coordinator)).filter(record => record.direction === 'input' && record.source)
  assert.ok(notifications.length >= 10)
  assert.equal(new Set(notifications.map(record => record.id)).size, notifications.length)
  const inspections = await Promise.all(calls().filter(call => call.target?.id === "machine.execution.inspect").map(payload)) as {execution: string; sequence?: number}[]
  let deliveredResponses = 0
  for (const id of ids) for (const record of await readPort(id)) {
    if (record.direction !== 'output' || (record.content as {type?: string})?.type !== 'response.completed') continue
    const matches = notifications.filter(item => {
      const notice = item.content as {execution?: string; sequence?: number}
      return notice.execution === id && notice.sequence === record.sequence
    })
    assert.equal(matches.length, 1, 'Every peer response has exactly one correlated notification')
    const notice = matches[0]!.content as {value: {$ref: string}}
    assert.deepEqual(await machine.value(notice.value.$ref), record.content)
    assert.ok(inspections.some(item => item.execution === id && item.sequence === record.sequence), 'The coordinator reads the exact notified result before reporting it')
    deliveredResponses++
  }
  report = {status: 'passed', independentAgents: 8, coordinatorAgents: 1, creationAndRevisionTasks: 10,
    parallelTasks: 8, deliveredResponses, recoveredProviderErrors: recovered, generationSettings: {max_output_tokens: 16384, effort: 'low'},
    scenarios: results.length, exactOriginalRequests: true, userPath: 'shared HTTP client → native conversation → code router → Jev → independent native model agent → durable notification',
    workerScope: 'Live model planning conversations, not application construction or desktop rendering'}
} catch (error) {
  report = {status: 'failed', scenario: activeScenario, error: error instanceof Error ? error.stack : String(error)}
  process.exitCode = 1
} finally {
  try {
    if (machine!) {
    const trace = []
    for (const view of machine.executions) trace.push({id: view.id, target: view.target.id, root: view.rootId, status: executionStatus(view),
      input: view.input === null ? null : await machine.value(view.input), state: view.state === null ? null : await machine.value(view.state),
      outcome: view.outcome, port: await readPort(view.id).catch(() => null), calls: await Promise.all(view.calls.map(async call => ({...call, args: call.args === null ? null : await machine.value(call.args)})))})
    writeFileSync(join(directory, 'trace.json'), JSON.stringify(trace, null, 2) + '\n')
    }
  } catch (error) {
    report = {...report, status: 'failed', traceError: error instanceof Error ? error.message : String(error)}
    process.exitCode = 1
  }
  // Even an unavailable journal must not skip host cleanup or erase the report.
  for (const close of [() => host?.close(), () => code.close()]) {
    try { await close() } catch (error) {
      report = {...report, status: 'failed', cleanupError: error instanceof Error ? error.message : String(error)}
      process.exitCode = 1
    }
  }
  writeFileSync(join(directory, 'report.json'), JSON.stringify({...report, results, requests}, null, 2) + '\n')
  console.log(JSON.stringify({...report, providerRequests: requests.length, artifacts: directory}))
}
