import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { stringify } from 'yaml'
import { SystemClock } from '../adapters/clock/system.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { WordCount } from '../evals/fixtures/word-count.ts'
import { models, describeModels } from '../composition/models.ts'
import { SourceCapture } from '../composition/build.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import { History } from '../machine/history/history.ts'
import type { Json } from '../machine/memory/value.ts'
import type {ModelDescriptor, GenerationDescriptor} from '../machine/models/descriptor.ts'
import { readGeneration } from '../machine/models/generation.ts'
import { parseRoutine } from '../native/parse.ts'
import type { RoutineDefinition } from '../native/definition.ts'
import { composeRoutines } from '../composition/native.ts'
import type { ContextPolicy } from '../machine/context/policy.ts'
import type { ContextState } from '../machine/context/context.ts'

// Explicitly opt in: this command uses paid providers, sequentially, with no retries.
const source = [new OpenRouterComponent(), new AnthropicComponent()]
const keys = {
  ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}),
  ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
}
const directory = mkdtempSync(join(tmpdir(), 'berry-models-live-'))
type RequestRecord = { path: string; status: number; reason?: string }
type Result = { connection: string; test: string; status: 'passed' | 'failed' | 'skipped'; detail: Json; requests: RequestRecord[] }
const results: Result[] = []
let requests: RequestRecord[] = []
let attempts = 0
const send: typeof fetch = async (url, init) => {
  if (++attempts > 6) throw new Error('Live case exceeded six provider requests')
  const response = await fetch(url, init)
  const entry: RequestRecord = { path: new URL(String(url)).pathname, status: response.status }
  if (!response.ok) {
    // Categorize account blocks without printing provider bodies or headers.
    const body = await response.clone().text()
    if (/credit balance|insufficient.{0,30}(credit|balance)|billing/i.test(body)) entry.reason = 'billing'
    else if (response.status === 401 || response.status === 403) entry.reason = 'authentication-or-access'
    else entry.reason = 'provider-error'
  }
  requests.push(entry)
  return response
}
const catalog = models(source, keys, send)
const descriptors = describeModels(source).models
const filter = process.argv.slice(2)
const caseIndex = filter.indexOf('--case')
const caseFilter = caseIndex === -1 ? undefined : filter[caseIndex + 1]
if (caseIndex !== -1) {
  if (!caseFilter || caseFilter.startsWith('--')) throw new Error('--case requires a test name')
  filter.splice(caseIndex, 2)
}
if (filter.some(id => !descriptors.some(d => d.connection === id))) throw new Error('Arguments must be catalog connection IDs')
const selected = descriptors.filter(d => (filter.length ? filter : [modelDefaults.generation.request, modelDefaults.generation.stream, modelDefaults.classification]).includes(d.connection))
const available = new Set(catalog.bindings.map(b => b.id))
const blocked = new Set<string>()
const childSource = readFileSync('bundles/classify/classify.md', 'utf8')
const child = available.has(modelDefaults.classification) ? parseRoutine(childSource) : undefined
const text = 'My payment failed today. Customers cannot complete checkout and need help immediately.'
const wordCount: Binding = { id: 'word-count', version: '1', tool: new WordCount() }

function assemble(definitions: readonly RoutineDefinition[], name: string, context?: ReadonlyMap<string, ContextPolicy>, connections = [...available]) {
  const routines = composeRoutines(definitions, catalog, [wordCount],
    [...connections, wordCount.id, ...definitions.map(source => source.definition.name)], context).routines
  return { routines, entry: routines.find(routine => routine.binding.id === name)! }
}

function routine(descriptor: GenerationDescriptor, instructions: string, extra: Record<string, Json> = {}, context?: ContextPolicy) {
  const frontmatter = { name: 'live-check', description: 'Verify one real model interaction.',
    model: { ...(descriptor.interaction === 'stream' ? { select: { operation: 'generation', interaction: 'stream' } }
      : { provider: descriptor.provider, id: descriptor.id }), max_output_tokens: 512,
      ...(descriptor.settings.properties?.effort ? { effort: 'low' } : {}) }, ...extra }
  const source = parseRoutine(`---\n${stringify(frontmatter)}---\n${instructions}\n`)
  return assemble([source, ...(child && source.tools.includes(child.definition.name) ? [child] : [])], source.definition.name,
    context ? new Map([[source.definition.name, context]]) : undefined, [descriptor.connection, ...catalog.bindings.filter(b => b.id === modelDefaults.classification).map(b => b.id)])
}

async function open(path: string, composition: ReturnType<typeof assemble>): Promise<Control> {
  return (await Control.open((await History.open(new FileStore(path), randomUUID)),
    new Bindings([...catalog.bindings, wordCount, ...composition.routines.map(routine => routine.binding)]), new SystemClock(), 2))
}

async function execute(composition: ReturnType<typeof assemble>, input: Json | undefined, restart = false) {
  const path = join(directory, `${results.length}.sqlite`)
  let control = await open(path, composition)
  const { entry } = composition
  const id = await control.start(entry.binding.id, input, entry.permissions,
    { calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 45_000 })
  try {
    if (restart) {
      const end = Date.now() + 40_000
      while (!control.executions.find(e => e.parentCallId)?.calls[0]?.dispatched) {
        assert.ok(Date.now() < end && !control.view(id).outcome, 'Child classification did not reach a recorded result')
        await control.pump()
        await setTimeout(10)
      }
      // Once dispatched, IO records its own result. Pumping here can consume
      // that result in the same pass and skip the intended recovery boundary.
      while (!control.executions.find(e => e.parentCallId)?.calls[0]?.outcome) {
        assert.ok(Date.now() < end, 'Child classification did not record its result')
        await setTimeout(10)
      }
      const nested = control.executions.find(e => e.parentCallId)!
      assert.equal(nested.calls[0]!.outcome!.status, 'completed')
      assert.equal(nested.outcome, null, 'Restart must precede child result consumption')
      await control.close()
      control = (await open(path, composition))
    }
    const outcome = await control.run(id)
    const executions = await Promise.all(control.executions.map(view => control.details(view.id)))
    const usage = executions.flatMap(e => e.calls.flatMap(call => {
      const content = call.outcome?.content
      return content && typeof content === 'object' && !Array.isArray(content) && 'usage' in content
        ? [{ target: call.target?.id ?? null, usage: content.usage!, metadata: content.metadata ?? null }] : []
    }))
    const state = control.view(id).state
    return { outcome, executions, usage, path, state: state === null ? null : (await control.value(state)),
      prepared: await Promise.all(control.view(id).calls.filter(call => call.target && available.has(call.target.id))
        .map(async call => call.args === null ? null : (await control.value(call.args)))) }
  } finally { await control.close() }
}

function record(result: Result): void {
  results.push(result)
  writeFileSync(join(directory, 'report.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2))
  console.log(JSON.stringify(result))
}

async function check(descriptor: ModelDescriptor, name: string, work: () => Promise<Json>): Promise<void> {
  if (caseFilter && name !== caseFilter) return
  requests = []
  attempts = 0
  if (!available.has(descriptor.connection) || blocked.has(descriptor.provider)) {
    record({ connection: descriptor.connection, test: name, status: 'skipped', requests,
      detail: !available.has(descriptor.connection) ? 'Provider key unavailable' : 'Provider account blocked in an earlier case' })
    return
  }
  try {
    const detail = await work()
    record({ connection: descriptor.connection, test: name, status: 'passed', requests, detail })
  } catch (error) {
    if (requests.some(r => r.reason === 'billing' || r.reason === 'authentication-or-access')) blocked.add(descriptor.provider)
    // Assertion labels are authored here; never serialize arbitrary SDK errors.
    const detail = error instanceof assert.AssertionError ? error.message.split('\n')[0]! : 'Live verification failed; inspect the recorded case'
    record({ connection: descriptor.connection, test: name, status: 'failed', requests, detail })
  }
}

console.log(`Live model artifacts: ${directory}`)
for (const descriptor of selected) {
  if (descriptor.interaction === 'session' || descriptor.operation !== 'generation' && descriptor.operation !== 'classification') throw new Error('This live scenario requires a finite text model operation')
  if (descriptor.operation === 'classification') {
    await check(descriptor, 'schema-probability-choices', async () => {
      const source = parseRoutine(childSource.replace('typesafe/jev-1.13', descriptor.id))
      const result = await execute(assemble([source], source.definition.name), text)
      assert.equal(result.outcome.status, 'completed', 'Classification must complete')
      const answers = result.outcome.content as Record<string, Json>
      assert.equal(answers.topic, 'billing', 'Explicit payment failure must classify as billing')
      assert.ok(Number(answers.problem) > 0.5, 'Explicit problem must exceed 0.5')
      assert.ok(Number(answers.urgency) > 1, 'Checkout outage must score above one')
      return { outcome: result.outcome, usage: result.usage, path: result.path }
    })
    continue
  }
  await check(descriptor, 'tool-fan-out', async () => {
    const tokens = { alpha: randomUUID(), beta: randomUUID() }
    const started: { id: string; key: string; finish: () => void }[] = []
    const events: { type: 'started' | 'completed'; id: string; key: string }[] = []
    const lookup: Binding = { id: 'read-token', version: '1', tool: {
      definition: { name: 'read-token', description: 'Read the current token for one independent key.',
        input: { type: 'object', properties: { key: { type: 'string', enum: ['alpha', 'beta'] } }, required: ['key'], additionalProperties: false },
        output: { type: 'string' } },
      execute(args, { id, signal }) {
        const key = (args as { key: keyof typeof tokens }).key
        events.push({ type: 'started', id, key })
        return new Promise((resolve, reject) => {
          const abort = () => reject(new Error('Live tool was cancelled'))
          signal.addEventListener('abort', abort, { once: true })
          started.push({ id, key, finish: () => {
            signal.removeEventListener('abort', abort)
            events.push({ type: 'completed', id, key })
            resolve({ isError: false, content: tokens[key] })
          } })
        })
      },
    } }
    const source = parseRoutine(`---\n${stringify({ name: 'live-fan-out', description: 'Verify concurrent tool execution from a real model response.',
      model: { ...(descriptor.interaction === 'stream' ? { select: { operation: 'generation', interaction: 'stream' } }
        : { provider: descriptor.provider, id: descriptor.id }), max_output_tokens: 512,
        ...(descriptor.settings.properties?.effort ? { effort: 'low' } : {}) },
      tools: ['read-token'], output: { type: 'object', properties: { alpha: { type: 'string' }, beta: { type: 'string' } },
        required: ['alpha', 'beta'], additionalProperties: false },
    })}---\nCall read-token for alpha and beta in parallel: exactly two tool calls in your first response. These reads are independent. After both results, return their exact tokens as a JSON object with keys alpha and beta. Do not call any tool again.\n`)
    const [entry] = composeRoutines([source], catalog, [lookup], [descriptor.connection, lookup.id]).routines
    const path = join(directory, `${results.length}.sqlite`)
    const control = (await Control.open((await History.open(new FileStore(path), randomUUID)),
      new Bindings([...catalog.bindings, lookup, entry!.binding]), new SystemClock(), 2))
    const id = await control.start(entry!.binding.id, 'Read both current tokens.', entry!.permissions,
      { calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 45_000 })
    try {
      const end = Date.now() + 40_000
      while (!control.view(id).calls[0]?.outcome) {
        assert.ok(Date.now() < end && !control.view(id).outcome, 'Initial model result must arrive before the deadline')
        await control.pump()
        await setTimeout(10)
      }
      const generationCall = (await control.details(id)).calls[0]!
      assert.equal(generationCall.target?.id, descriptor.connection, 'Exercise the exact requested connection, not another preferred route')
      assert.equal(generationCall.outcome!.status, 'completed', 'Initial model call must complete')
      const response = readGeneration(generationCall.outcome!.content)
      assert.equal(response.calls.length, 2, 'The real model must emit both tool calls in one response')
      assert.deepEqual(response.calls.map(call => (call.args as { key: string }).key).sort(), ['alpha', 'beta'])
      await control.pump()
      assert.equal(started.length, 2, 'Both tools must start before either result is released')
      assert.ok(control.view(id).calls.slice(1).every(call => call.dispatched && call.outcome === null))
      started[1]!.finish()
      await setTimeout(0)
      await control.pump()
      assert.equal(control.view(id).calls.find(call => call.id === started[1]!.id)!.outcome!.status, 'completed')
      assert.equal(requests.length, 1, 'Generation must wait for the entire batch')
      started[0]!.finish()
      const outcome = await control.run(id)
      assert.deepEqual(outcome, { status: 'completed', content: tokens }, 'The model must use both actual tool results')
      assert.equal(requests.length, 2, 'One batch must require exactly two model requests')
      const state = (await control.value(control.view(id).state!)) as { context: ContextState }
      assert.deepEqual(state.context.turns[0]!.results.map(result => result.id), response.calls.map(call => call.id))
      return { path, outcome, events, modelCalls: response.calls,
        calls: control.view(id).calls.map(call => ({ id: call.id, target: call.target?.id ?? null, outcome: call.outcome })) }
    } finally { await control.close() }
  })
  if (descriptor.interaction === 'stream') {
    for (const mode of ['text', 'tool-call', 'cancel']) await check(descriptor, `stream-${mode}`, async () => {
      const composition = routine(descriptor, mode === 'tool-call'
        ? 'Call word-count exactly once with the supplied input. Return only the numeric count from its result.'
        : mode === 'cancel' ? 'Write a detailed explanation of how a compiler works, in at least twenty paragraphs.'
          : 'Write the numbers 1 through 40 separated by spaces. No explanation.',
      mode === 'tool-call' ? { tools: ['word-count'] } : {})
      const path = join(directory, `${results.length}.sqlite`)
      const control = await open(path, composition)
      const id = await control.start(composition.entry.binding.id, mode === 'tool-call' ? 'one two three four' : undefined,
        composition.entry.permissions, { calls: 6, steps: 12, concurrency: 1, deadline: Date.now() + 45_000 })
      try {
        await control.pump()
        const running = control.run(id)
        void running.catch(() => {})
        const callId = control.view(id).calls[0]!.id
        const observed: Json[] = []
        for await (const page of control.subscribe(callId, { signal: AbortSignal.timeout(45_000) })) {
          observed.push(page)
          if (mode === 'cancel' && page.records.some(record => record.kind === 'message')) await control.cancel(id)
        }
        const outcome = await running
        const records = (await control.read(callId)).records.filter(record => record.kind === 'message')
        if (mode === 'cancel') {
          assert.equal(outcome.status, 'cancelled', 'Cancellation after the first fragment must win')
          assert.ok(records.length > 0, 'Cancellation must follow actual model output')
          assert.equal(requests.length, 1, 'Cancellation must not restart inference')
        } else {
          assert.equal(outcome.status, 'completed', 'Streamed routine must complete')
          const generation = readGeneration((await control.details(id)).calls[0]!.outcome!.content)
          assert.equal(records.map(record => record.content).join(''), generation.text, 'Fragments must reconstruct the generation text')
          if (mode === 'text') {
            assert.equal(String(outcome.content).trim(), Array.from({ length: 40 }, (_, i) => i + 1).join(' '), 'Number sequence must be complete')
            assert.ok(observed.some(page => (page as { records: Json[]; outcome: Json }).records.length
              && (page as { outcome: Json }).outcome === null), 'Actual provider text must arrive before its recorded result')
            assert.equal(requests.length, 1)
          } else {
            assert.equal(outcome.content, '4', 'Streamed tool loop must use the returned count')
            assert.equal(generation.status, 'tool_calls')
            assert.equal(control.view(id).calls.filter(call => call.target?.id === 'word-count').length, 1)
            assert.equal(requests.length, 2, 'One generation, one tool, one generation')
          }
        }
        return { path, outcome, fragments: records.length, observed,
          calls: control.view(id).calls.map(call => ({ id: call.id, target: call.target?.id ?? null, outcome: call.outcome })) }
      } finally { await control.close() }
    })
    continue
  }
  for (const input of ['hello', undefined]) {
    await check(descriptor, input === undefined ? 'absent-input' : 'text', async () => {
      const result = await execute(routine(descriptor, 'Reply with exactly READY and no other text.'), input)
      assert.deepEqual(result.outcome, { status: 'completed', content: 'READY' }, 'Text response must be READY')
      return { outcome: result.outcome, usage: result.usage, path: result.path }
    })
  }
  await check(descriptor, 'tool-call', async () => {
    const result = await execute(routine(descriptor,
      'Call word-count exactly once with the supplied input. Return only the numeric count from its result.', { tools: ['word-count'] }),
    'one two three four')
    assert.deepEqual(result.outcome, { status: 'completed', content: '4' }, 'Tool routine must return four')
    const calls = result.executions.flatMap(e => e.calls).filter(c => c.target?.id === 'word-count')
    assert.equal(calls.length, 1, 'Model must actually call word-count once')
    assert.deepEqual(calls[0]!.outcome, { status: 'completed', content: 4 }, 'Tool must actually return four')
    return { outcome: result.outcome, usage: result.usage, path: result.path }
  })
  for (const scalar of [false, true]) {
    await check(descriptor, scalar ? 'structured-scalar' : 'structured-object', async () => {
      const output = scalar ? { type: 'integer' } : { type: 'object', properties: { count: { type: 'integer' } },
        required: ['count'], additionalProperties: false }
      const result = await execute(routine(descriptor, scalar ? 'Return the integer 7.' : 'Return an object with count equal to 7.',
        { output }), undefined)
      assert.deepEqual(result.outcome, { status: 'completed', content: scalar ? 7 : { count: 7 } }, 'Structured output must preserve its native value')
      return { outcome: result.outcome, usage: result.usage, path: result.path }
    })
  }
  if (descriptor.provider === 'openrouter') await check(descriptor, 'image-wire', async () => {
    const selected = catalog.resolve({ provider: descriptor.provider, id: descriptor.id, max_output_tokens: 512,
      ...(descriptor.settings.properties?.effort ? { effort: 'low' } : {}) },
    { operation: 'generation', tools: false, structured_output: false })
    const prepared = selected.generation.prepare({ instructions: 'Identify the image color. Reply with one lowercase color word.',
      tools: [], turns: [] }, selected.settings) as { body: Record<string, Json>; tools: Json[] }
    // A deterministic 32x32 red PNG isolates SDK image transport. Native routines remain text-only.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg=='
    const request = { ...prepared, body: { ...prepared.body, messages: [
      { role: 'user', content: [{ type: 'text', text: 'What color is this image? Reply with one lowercase color word.' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }] },
    ] } }
    const result = await selected.generation.execute(request, { id: randomUUID(), signal: AbortSignal.timeout(45_000) })
    assert.equal(result.isError, false, 'Provider must accept the image request')
    const response = readGeneration(result.content)
    assert.equal(response.status, 'completed', 'Image response must complete')
    assert.equal(response.text.trim().toLowerCase(), 'red', 'Model must identify the actual image as red')
    return { text: response.text, usage: response.usage, metadata: response.metadata }
  })
  await check(descriptor, 'generation-classification-reopen-generation', async () => {
    assert.ok(child, 'Jev connection is required for composition verification')
    const result = await execute(routine(descriptor,
      'Call classify-text with the supplied message exactly once. Use its returned topic and answer only "Topic: <choice>".',
      { tools: ['classify-text'] }), text, true)
    assert.deepEqual(result.outcome, { status: 'completed', content: 'Topic: billing' }, 'Composition must return the recorded classification')
    assert.equal(result.executions.length, 2, 'A routine call must create exactly one child')
    assert.deepEqual(result.executions.find(e => e.parentCallId)!.permissions, [modelDefaults.classification], 'Classifier must not inherit generator permissions')
    assert.equal(requests.length, 3, 'Reopening must not repeat committed inference')
    assert.equal(requests.filter(r => r.path.endsWith('/systemone')).length, 1, 'Jev must run once across reopening')
    return { outcome: result.outcome, usage: result.usage, path: result.path }
  })
  await check(descriptor, 'directory-composition', async () => {
    const sources = (await new SourceCapture().sources('bundles/support')).map(source => parseRoutine(source.content)).map(source => !('model' in source) || source.model.select?.operation === 'classification' ? source : {
      ...source, model: { provider: descriptor.provider, id: descriptor.id, max_output_tokens: 512,
        ...(descriptor.settings.properties?.effort ? { effort: 'low' } : {}) },
    })
    const result = await execute(assemble(sources, 'support'), text)
    assert.equal(result.outcome.status, 'completed', 'Directory composition must complete')
    assert.ok(String(result.outcome.content).startsWith('Topic: billing'), 'Answer must use the classifier topic')
    assert.equal(result.executions.length, 3, 'Directory composition must call both routines')
    assert.deepEqual(result.executions.find(e => e.target.id === 'classify')!.permissions, [modelDefaults.classification])
    assert.deepEqual(result.executions.find(e => e.target.id === 'answer')!.permissions, [descriptor.connection])
    assert.equal(requests.length, 5, 'Support composition must use exactly five provider requests')
    return { outcome: result.outcome, usage: result.usage, path: result.path }
  })
  await check(descriptor, 'routine-output', async () => {
    const composition = routine(descriptor,
      'Before calling word-count, write one short status sentence in the same response as the tool call. Call word-count exactly once with the supplied input. After its result, return only the numeric count.',
      { tools: ['word-count'], port: { input: false, output: true, limits: { messages: 8, bytes: 4096, pending: 1 } } })
    const path = join(directory, `${results.length}.sqlite`)
    const machine = new Machine((await open(path, composition)))
    const id = await machine.start(composition.entry.binding.id, 'one two three', composition.entry.permissions,
      { calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 45_000 })
    const signal = AbortSignal.timeout(45_000)
    let running: ReturnType<Machine['run']> | undefined
    try {
      const first = machine.subscribe(id, { signal }).getReader()
      assert.equal((await first.read()).value!.cursor, 0)
      running = machine.run(id, signal)
      const page = (await first.read()).value!
      assert.equal(page.records.length, 1, 'One commentary progress record must precede completion')
      assert.equal(page.records[0]!.kind, 'progress')
      assert.ok(typeof page.records[0]!.content === 'string' && page.records[0]!.content.trim(), 'The model must supply nonblank commentary')
      await first.cancel()
      const tail = machine.subscribe(id, { signal, after: page.cursor })
      const remaining: Json[] = []
      let terminal: Json | null = null
      for await (const update of tail) {
        remaining.push(...update.records)
        terminal = update.outcome
      }
      const outcome = await running
      assert.deepEqual(remaining, [], 'Reconnect must not repeat commentary or copy the final answer')
      assert.deepEqual(terminal, outcome)
      assert.deepEqual(outcome, { status: 'completed', content: '3' })
      assert.equal(requests.length, 2, 'Commentary does not require another inference')
      assert.equal(machine.inspect(id).calls.filter(call => call.target?.id === 'word-count').length, 1)
      return { path, outcome, commentary: page.records[0]!.content, cursor: page.cursor, providerRequests: requests.length }
    } finally { await machine.close(); await running?.catch(() => {}) }
  })
  await check(descriptor, 'routine-input', async () => {
    const composition = routine(descriptor, 'Return only the latest destination named by the user, with no explanation.',
      { port: { input: true, output: false, limits: { messages: 8, bytes: 4096, pending: 4 } } })
    const path = join(directory, `${results.length}.sqlite`)
    let control = await open(path, composition)
    const id = await control.start(composition.entry.binding.id, 'Destination: Paris.', composition.entry.permissions,
      { calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 45_000 })
    try {
      const end = Date.now() + 40_000
      while (!control.view(id).calls[0]?.outcome) {
        assert.ok(Date.now() < end && !control.view(id).outcome, 'Initial model result did not arrive')
        await control.pump()
        await setTimeout(10)
      }
      assert.equal(control.view(id).calls[0]!.outcome!.status, 'completed')
      const message = { id: 'destination-correction', content: 'Correction: destination is Lisbon. Return only Lisbon.' }
      const receipt = await control.send(id, message)
      await control.close()
      control = (await open(path, composition))
      assert.equal(await control.send(id, message), receipt)
      const outcome = await control.run(id)
      assert.equal(outcome.status, 'completed')
      assert.equal(String(outcome.content).trim().toLowerCase(), 'lisbon', 'Answer must incorporate the queued correction')
      assert.equal(requests.length, 2, 'Reopening must preserve the first generation and use one continuation')
      assert.deepEqual(control.view(id).ports[id]!.pending, [])
      const call = control.view(id).calls.at(-1)!
      const prepared = (await control.value(call.args!)) as { body: { messages: { role: string; content: Json }[] } }
      assert.deepEqual(prepared.body.messages.at(-2), { role: 'user', content: message.content })
      assert.equal(prepared.body.messages.filter(value => value.role === 'assistant').length, 1)
      const revision = control.revision
      assert.equal(await control.send(id, message), receipt)
      assert.equal(control.revision, revision)
      return { path, outcome, receipt, revision, providerRequests: requests.length }
    } finally { await control.close() }
  })
  await check(descriptor, 'context-summary', async () => {
    assert.ok(child, 'Jev connection is required for context verification')
    const result = await execute(routine(descriptor,
      'Determine the topic using classify-text exactly once. After receiving its answer, either as a tool result or a context summary, reply only "Topic: <choice>". Do not classify again.',
      { tools: ['classify-text'] }, { version: 'live-context-v1', select: context => {
        if (!context.turns.length) return { start: 0 }
        const result = context.turns.at(-1)!.results[0]!.outcome
        assert.equal(result.status, 'completed', 'Summary requires the completed classifier answer')
        const answers = result.content as { topic: string }
        return { start: context.turns.length, summary: `classify-text has completed. Its recorded topic is ${answers.topic}.` }
      } }), text, true)
    assert.equal(requests.length, 3, 'Context editing and reopening must not add or repeat inference')
    const state = result.state as { pending: Json; context: ContextState }
    assert.equal(state.pending, null)
    assert.equal(state.context.selection.start, 1)
    assert.equal(state.context.turns.length, 1, 'Original exchange must remain in history')
    const prepared = result.prepared.at(-1) as { body: { messages: { role: string; content: string }[] } }
    assert.ok(prepared, 'Selected request must be recorded')
    assert.equal(prepared.body.messages.length, descriptor.provider === 'anthropic' ? 3 : 4)
    assert.equal(prepared.body.messages.at(-2)!.role, 'user')
    assert.match(prepared.body.messages.at(-2)!.content, /recorded topic is billing/)
    assert.deepEqual(result.outcome, { status: 'completed', content: 'Topic: billing' }, 'Model must continue from the recorded context summary')
    return { outcome: result.outcome, usage: result.usage, path: result.path, selection: state.context.selection }
  })
}
if (!results.length) throw new Error('No live cases matched the requested selection')
const counts = { passed: 0, failed: 0, skipped: 0 }
for (const result of results) counts[result.status]++
console.log(JSON.stringify({ directory, ...counts }))
if (counts.failed || counts.skipped) process.exitCode = 1
