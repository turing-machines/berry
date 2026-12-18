import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable, readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {SystemClock} from '../adapters/clock/system.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {LocalEndpoint} from '../cli/local-endpoint.ts'
import {sqliteWriterTimeoutMs} from '../host/execution-limits.ts'
import {checkStoppedRuntimeState} from '../host/inspect-runtime-state.ts'
import {decodeCallFrame} from '../runtime/control/call/record.ts'
import type {Executor} from '../runtime/control/executor.ts'
import {sessionMetadata} from '../runtime/control/session/checkpoint.ts'
import {Session} from '../runtime/control/session/session.ts'
import {History} from '../runtime/history/history.ts'
import {State} from '../runtime/history/state.ts'
import {Contract} from '../runtime/linking/contract.ts'
import {RetainedBindingUnavailable} from '../runtime/linking/retained-binding-unavailable.ts'
import type {Value} from '../runtime/memory/value.ts'
import {generation, type GenerationInput} from '../runtime/models/generation.ts'
import {generationResultSchema} from '../runtime/models/generation-result.ts'
import {generationInputEncoding} from '../runtime/models/turn-refs.ts'
import {tokenUsage, tokenUsageSchema} from '../runtime/models/usage.ts'
import {readHistory} from '../runtime/observations/read-history.ts'
import {createGenerationExecutor} from '../runtime/routines/generation.ts'
import {assembleControl} from '../runtime/runtime.ts'

const corpus10511 = fileURLToPath(new URL('./fixtures/storage-corpus/build-10511-v2.sql', import.meta.url))
const corpusV1 = fileURLToPath(new URL('./fixtures/storage-corpus/schema-v1.sql', import.meta.url))
const storeOptions = {entries: 128, valueBytes: 262144, pending: 16, timeoutMs: sqliteWriterTimeoutMs} as const
const runtimeLimits = {receipts: 16, sessions: 4, calls: 16, dispatches: 8, cleanupMs: 500, valueBytes: 32768, io: {messages: 8, bytes: 16384}} as const

async function loadCorpus(sqlPath: string, dbPath: string) {
  const sql = await readFile(sqlPath, 'utf8')
  const db = new DatabaseSync(dbPath)
  try {db.exec(sql)} finally {db.close()}
}

test('frozen build 10511 store passes --inspect-store, hydrates long instructions, and resumes onto current schemas', {timeout: 20000}, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-corpus-10511-'))
  const dbPath = join(dir.path, 'runtime.sqlite')
  await loadCorpus(corpus10511, dbPath)
  const originalBytes = await readFile(dbPath)

  // Candidate pre-switch gate (--inspect-store) must accept the historical store without mutating it.
  await LocalEndpoint.inspectStore(dbPath, t.signal)
  assert.deepEqual(await readFile(dbPath), originalBytes)

  await using resources = new AsyncDisposableStack()
  const store = resources.adopt(await SQLiteStore.open(dbPath, storeOptions), db => db.close())
  const runtimeId = await store.runtimeId()
  assert.equal(runtimeId, '11111111-1111-4111-8111-111111111111')
  const history = new History(runtimeId, store, storeOptions)

  // Historical model.request events hydrate instructionsRef (>= 1024 B), toolsRef, and tool outcomeRef.
  const page = await readHistory({history}, {sessionId: 'req-settled', limit: 50}, t.signal)
  const requestEntry = page.entries.find(entry => entry.type === 'model.request') as Record<string, Value> | undefined
  assert.ok(requestEntry, 'Settled build 10511 session must expose its hydrated model.request')
  assert.equal(typeof requestEntry.instructions, 'string')
  assert.ok((requestEntry.instructions as string).startsWith('Frozen build 10511 system instructions.'))
  assert.ok(Buffer.byteLength(requestEntry.instructions as string) >= 1024)
  assert.ok(Array.isArray(requestEntry.tools) && requestEntry.tools.length === 1)

  // Resume the suspended build-10511 session on the current generation contract (with extended tokenUsage + deferredTools + loopNotice).
  const longInstructions = 'Frozen build 10511 system instructions. ' + 'A'.repeat(1200)
  const resumedTurns: number[] = []
  const model: Executor = {
    async execute(ctx) {
      const input = ctx.input as GenerationInput
      resumedTurns.push(input.turns.length)
      return {
        status: 'completed',
        value: {
          content: 'resumed:' + JSON.stringify(input.userInput),
          calls: [],
          usage: {inputTokens: 200, totalTokens: 260, cachedTokens: 100, cacheWriteTokens: 20, reasoningTokens: 30},
          state: {provider: 'current'},
        },
      }
    },
  }
  const echo: Executor = {release: async () => {}, async execute(ctx) {return {status: 'completed', value: {echo: String(ctx.input), detail: 'ok'}}}}
  const control = resources.adopt(assembleControl({
    id: runtimeId, identify: randomUUID, history, clock: new SystemClock(), limits: runtimeLimits,
    bindings: [
      {id: 'settled-agent', body: {tools: ['echo']}, executor: createGenerationExecutor({instructions: longInstructions, stream: false, interactive: false}),
        imports: {echo: 'echo', __model__: 'model'}},
      {id: 'interactive-agent', body: {tools: ['echo']}, executor: createGenerationExecutor({instructions: longInstructions, stream: false, interactive: true}),
        imports: {echo: 'echo', __model__: 'model'}},
      {id: 'model', body: null, ...generation, executor: model},
      {id: 'echo', execution: 'fixture', body: null,
        input: {type: 'object', additionalProperties: false, required: ['text'], properties: {text: {type: 'string'}}},
        output: {type: 'object', additionalProperties: false, required: ['echo', 'detail'], properties: {echo: {type: 'string'}, detail: {type: 'string'}}},
        executor: echo},
    ],
  }), async runtime => {await runtime.close()})

  const session = await control.resume('req-waiting', undefined, t.signal)
  await session.send('continue-after-upgrade', 'input-after-upgrade')
  await t.waitFor(async () => {
    assert.equal(resumedTurns.length, 1)
    assert.equal((await control.read('req-waiting', t.signal)).status, 'waiting-for-input')
  }, {timeout: 5000})
  assert.deepEqual(resumedTurns, [2], 'Resumed session must retain both prior turns before the new model turn')

  // Verify the newly admitted model call persisted an explicit nominal inputEncoding tag on its Call frame.
  const checkpoint = await history.checkpoint({kind: 'session', id: 'req-waiting'}, 'complete', undefined, t.signal)
  const callRecords = checkpoint.frames.filter(f => f.entity === 'call').map(f => decodeCallFrame(f, runtimeLimits.valueBytes))
  const modelCalls = callRecords.filter(r => r.binding === 'model')
  assert.ok(modelCalls.length >= 3)
  assert.equal(modelCalls[0]!.inputEncoding, undefined, 'Legacy build 10511 frames remain unchanged without inputEncoding')
  assert.equal(modelCalls.at(-1)!.inputEncoding, generationInputEncoding, 'New model exchange frames persist explicit inputEncoding')
})

test('frozen SQLite schema v1 upgrades transactionally with pre-migration backup and preserves private and shared State', {timeout: 20000}, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-corpus-v1-'))
  const dbPath = join(dir.path, 'runtime.sqlite')
  await loadCorpus(corpusV1, dbPath)

  // Offline inspection upgrades a temp copy and leaves the v1 file untouched.
  await checkStoppedRuntimeState(dbPath, t.signal)
  {
    using beforeDb = new DatabaseSync(dbPath, {readOnly: true})
    assert.equal(Number(beforeDb.prepare('PRAGMA user_version').get()!.user_version), 1)
  }

  // Opening writable creates a standalone v1 backup via VACUUM INTO before upgrading to v2.
  await using resources = new AsyncDisposableStack()
  const store = resources.adopt(await SQLiteStore.open(dbPath, storeOptions), db => db.close())
  const runtimeId = await store.runtimeId()
  assert.equal(runtimeId, '22222222-2222-4222-8222-222222222222')
  {
    using upgraded = new DatabaseSync(dbPath, {readOnly: true})
    assert.equal(Number(upgraded.prepare('PRAGMA user_version').get()!.user_version), 2)
    using backup = new DatabaseSync(`${dbPath}.v1.backup`, {readOnly: true})
    assert.equal(Number(backup.prepare('PRAGMA user_version').get()!.user_version), 1)
    assert.equal(backup.prepare('PRAGMA integrity_check(1)').get()?.integrity_check, 'ok')
  }

  const history = new History(runtimeId, store, storeOptions)
  const shared = new State(history, 'shared-config')
  assert.equal((await shared.read(['mode'])).entries[0]?.value, 'preserved')

  // Resume the v1 suspended session and prove its private session State survived the v1 -> v2 upgrade.
  const stateWriter: Executor = {
    release: async () => {},
    async execute(ctx) {
      if (!ctx.continuation) throw new Error('Expected restored continuation')
      const read = await ctx.call('state_read', {key: 'note'})
      return await read.wait()
    },
  }
  const control = resources.adopt(assembleControl({
    id: runtimeId, identify: randomUUID, history, clock: new SystemClock(), limits: runtimeLimits,
    bindings: [
      {id: 'v1-state-agent', body: null, executor: stateWriter, imports: {state_write: 'state_write', state_read: 'state_read'}},
    ],
  }), async runtime => {await runtime.close()})
  const session = await control.resume('req-v1-state', undefined, t.signal)
  await session.send('finish', 'wake-v1')
  const done = await session.done
  assert.equal(done.thread.call.outcome?.status, 'completed')
  assert.deepEqual(done.thread.call.outcome?.value, {key: 'note', version: 1, value: 'private-v1-value'})
})

test('GREASE optional schema extensions remain backward- and forward-compatible while breaking changes fail closed', {timeout: 20000}, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-grease-'))
  const dbPath = join(dir.path, 'runtime.sqlite')
  const longInstructions = 'GREASE evolution system instructions. ' + 'G'.repeat(1200)
  const bigOutput = 'Large tool payload: ' + 'T'.repeat(320)

  const toolInputV1 = {type: 'object', additionalProperties: false, required: ['text'], properties: {text: {type: 'string'}}}
  const toolOutputV1 = {type: 'object', additionalProperties: false, required: ['echo'], properties: {echo: {type: 'string'}}}
  const makeModel = (): Executor => ({
    async execute(ctx) {
      const {turns} = ctx.input as GenerationInput
      if (!turns.length) {
        return {status: 'completed', value: {content: '', calls: [{id: 'c1', binding: 'echo', input: {text: 'ping'}}],
          usage: {inputTokens: 50, totalTokens: 70, cachedTokens: 10, reasoningTokens: 5}, state: null}}
      }
      return {status: 'completed', value: {content: 'ok:' + turns.length, calls: [],
        usage: {inputTokens: 80, totalTokens: 110, cachedTokens: 20, reasoningTokens: 10}, state: null}}
    },
  })
  const echoExec: Executor = {release: async () => {}, async execute(ctx) {return {status: 'completed', value: {echo: (ctx.input as {text: string}).text + ':' + bigOutput}}}}
  const pendingToolExec: Executor = {
    release: async () => {},
    async execute(ctx) {
      if (!ctx.continuation) return {continuation: {position: 'parked', state: {input: ctx.input}}, wait: {operation: 'io.read'}}
      const saved = ctx.continuation.state as {input: {text: string}}
      return {status: 'completed', value: {echo: saved.input.text + ':done'}}
    },
  }

  let runtimeId: string
  let modelSessionId: string
  let pendingToolSessionId: string
  {
    const store = await SQLiteStore.open(dbPath, storeOptions)
    try {
      runtimeId = await store.runtimeId()
      const history = new History(runtimeId, store, storeOptions)
      const control = assembleControl({
        id: runtimeId, identify: randomUUID, history, clock: new SystemClock(), limits: runtimeLimits,
        bindings: [
          {id: 'agent', body: {tools: ['echo']}, executor: createGenerationExecutor({instructions: longInstructions, stream: false, interactive: true}),
            imports: {echo: 'echo', __model__: 'model'}},
          {id: 'model', body: null, ...generation, executor: makeModel()},
          {id: 'echo', execution: 'fixture', body: null, input: toolInputV1, output: toolOutputV1, executor: echoExec},
          {id: 'parked-tool', body: null, input: toolInputV1, output: toolOutputV1, executor: pendingToolExec},
        ],
      })
      try {
        const deadline = Date.now() + 60000
        const s1 = await control.start('agent', 'hello', {id: 'grease-model', persist: true, permissions: ['agent', 'echo', 'model'], deadline})
        modelSessionId = s1.sessionId
        await t.waitFor(async () => assert.equal((await control.read(modelSessionId)).status, 'waiting-for-input'), {timeout: 5000})
        await control.suspend(modelSessionId)

        const s2 = await control.start('parked-tool', {text: 'kept'}, {id: 'grease-tool', persist: true, permissions: ['parked-tool'], deadline})
        pendingToolSessionId = s2.sessionId
        await t.waitFor(async () => assert.equal((await control.read(pendingToolSessionId)).status, 'waiting-for-input'), {timeout: 5000})
        await control.suspend(pendingToolSessionId)
      } finally {await control.close()}
    } finally {await store.close()}
  }

  // Simulate future GREASE optional additions to tokenUsageSchema, generationResultSchema, generation.input, and pending tool input.
  const intCount = {type: 'integer', minimum: 0}
  const greaseTokenUsage = {
    anyOf: [
      {type: 'null'},
      {type: 'object', additionalProperties: intCount, required: ['inputTokens', 'totalTokens'],
        properties: {...(tokenUsageSchema.anyOf as readonly Record<string, Value>[])[1]!.properties as Record<string, Value>, greaseTokens: intCount}},
    ],
  }
  const greaseGeneration = {
    ...generation,
    input: {...generation.input, properties: {...generation.input!.properties as Record<string, Value>, greaseFlag: {type: 'boolean'}}},
    output: {...generationResultSchema, properties: {...generationResultSchema.properties as Record<string, Value>, usage: greaseTokenUsage}},
  }
  const toolInputAdditive = {...toolInputV1, properties: {...toolInputV1.properties, greaseOption: {type: 'string'}}}
  const toolInputBreakingRequired = {...toolInputV1, required: ['text', 'mandatory'], properties: {...toolInputV1.properties, mandatory: {type: 'string'}}}
  const toolOutputWidened = {...toolOutputV1, properties: {...toolOutputV1.properties, leaked: {type: 'string'}}}

  // Direct Contract.acceptsRetained laws:
  // - Additive optional input + typed-extension token usage counter -> accepted (both directions for usage).
  // - Incompatible string field on tokenUsageSchema -> rejected.
  const cCurrentGen = new Contract(generation, 16384)
  const cGreaseGen = new Contract(greaseGeneration, 16384)
  assert.equal(cGreaseGen.acceptsRetained(cCurrentGen), true)
  const badUsageGen = {
    ...generation,
    output: {...generationResultSchema, properties: {...generationResultSchema.properties as Record<string, Value>,
      usage: {anyOf: [{type: 'null'}, {type: 'object', additionalProperties: intCount, required: ['inputTokens', 'totalTokens'],
        properties: {inputTokens: intCount, totalTokens: intCount, label: {type: 'string'}}}]}}},
  }
  assert.equal(new Contract(badUsageGen, 16384).acceptsRetained(cCurrentGen), false)
  // TokenUsage runtime validator accepts future integer counters and rejects invalid types.
  assert.deepEqual(tokenUsage({inputTokens: 10, totalTokens: 15, greaseTokens: 3}), {inputTokens: 10, totalTokens: 15, greaseTokens: 3})
  assert.throws(() => tokenUsage({inputTokens: 10, totalTokens: 15, badField: 'nope'}), /Invalid call input/)

  await checkStoppedRuntimeState(dbPath, t.signal)
  await using resources = new AsyncDisposableStack()
  const store = resources.adopt(await SQLiteStore.open(dbPath, storeOptions), db => db.close())
  const history = new History(runtimeId!, store, storeOptions)

  // Breaking pending contract changes MUST fail closed.
  for (const badTool of [
    {id: 'parked-tool', body: null, input: toolInputBreakingRequired, output: toolOutputV1, executor: pendingToolExec},
    {id: 'parked-tool', body: null, input: toolInputV1, output: toolOutputWidened, executor: pendingToolExec},
  ]) {
    const rejecting = assembleControl({id: runtimeId!, identify: randomUUID, history, clock: new SystemClock(), limits: runtimeLimits, bindings: [badTool]})
    try {
      await assert.rejects(rejecting.resume(pendingToolSessionId!, undefined, t.signal), RetainedBindingUnavailable)
    } finally {await rejecting.close()}
  }

  // Additive optional contract extensions on BOTH generation and pending host tool resume cleanly.
  const evolved = resources.adopt(assembleControl({
    id: runtimeId!, identify: randomUUID, history, clock: new SystemClock(), limits: runtimeLimits,
    bindings: [
      {id: 'agent', body: {tools: ['echo']}, executor: createGenerationExecutor({instructions: longInstructions, stream: false, interactive: true}),
        imports: {echo: 'echo', __model__: 'model'}},
      {id: 'model', body: null, ...greaseGeneration, executor: makeModel()},
      {id: 'echo', execution: 'fixture', body: null, input: toolInputAdditive, output: toolOutputV1, executor: echoExec},
      {id: 'parked-tool', body: null, input: toolInputAdditive, output: toolOutputV1, executor: pendingToolExec},
    ],
  }), async runtime => {await runtime.close()})
  const resumedTool = await evolved.resume(pendingToolSessionId!, undefined, t.signal)
  await resumedTool.send('go', 'wake-tool')
  assert.deepEqual((await resumedTool.done).thread.call.outcome, {status: 'completed', value: {echo: 'kept:done'}})

  const resumedModel = await evolved.resume(modelSessionId!, undefined, t.signal)
  await resumedModel.send('next', 'wake-model')
  await t.waitFor(async () => {
    const view = await evolved.read(modelSessionId!, t.signal)
    assert.equal(view.status, 'waiting-for-input')
    assert.ok((view.usage?.inputTokens ?? 0) >= 210)
  }, {timeout: 5000})
})

test('unknown future encodings, checkpoint formats, opaque user payloads, and corrupt refs enforce fail-closed invariants', {timeout: 15000}, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-fail-closed-'))
  const dbPath = join(dir.path, 'runtime.sqlite')

  // Unknown future checkpoint format fails closed at the single upcaster boundary.
  assert.throws(() => sessionMetadata({format: 'session-checkpoint-v99'}), /Unsupported session checkpoint format: session-checkpoint-v99/)

  // Ordinary user arguments that resemble dehydrated keys stay opaque (no inputEncoding, no hydration).
  const opaqueArg = {instructionsRef: 'sha256:' + 'a'.repeat(64), toolsRef: 'sha256:' + 'b'.repeat(64), turns: ['raw']}
  let runtimeId: string
  let opaqueSessionId: string
  {
    const store = await SQLiteStore.open(dbPath, storeOptions)
    try {
      runtimeId = await store.runtimeId()
      const history = new History(runtimeId, store, storeOptions)
      const control = assembleControl({
        id: runtimeId, identify: randomUUID, history, clock: new SystemClock(), limits: runtimeLimits,
        bindings: [{id: 'user-fn', body: null, executor: {release: async () => {}, async execute(ctx) {return {status: 'completed', value: ctx.input}}}}],
      })
      try {
        const started = await control.start('user-fn', opaqueArg, {id: 'opaque', persist: true, permissions: ['user-fn'], deadline: Date.now() + 60000})
        opaqueSessionId = started.sessionId
        assert.deepEqual((await started.attachment!.done).thread.call.outcome, {status: 'completed', value: opaqueArg})
      } finally {await control.close()}
    } finally {await store.close()}
  }
  await checkStoppedRuntimeState(dbPath, t.signal)
  {
    const store = await SQLiteStore.open(dbPath, {...storeOptions, readOnly: 'immutable'})
    try {
      const history = new History(runtimeId!, store, storeOptions)
      const cp = await history.checkpoint({kind: 'session', id: opaqueSessionId!}, 'complete', undefined, t.signal)
      const call = decodeCallFrame(cp.frames.find(f => f.entity === 'call')!, runtimeLimits.valueBytes)
      assert.equal(call.inputEncoding, undefined)
      await Session.inspect(opaqueSessionId!, history, runtimeLimits, t.signal)
    } finally {await store.close()}
  }

  // Tampering a Call frame with an unknown future inputEncoding must fail closed.
  const badEncodingDb = join(dir.path, 'bad-encoding.sqlite')
  await loadCorpus(corpus10511, badEncodingDb)
  {
    using db = new DatabaseSync(badEncodingDb)
    const row = db.prepare("SELECT sid, id, payload FROM entities WHERE entity='call' AND payload IS NOT NULL LIMIT 1").get() as {sid: number; id: string; payload: string}
    const mutated = {...JSON.parse(row.payload), inputEncoding: 'generation-refs-v99'}
    db.prepare("UPDATE entities SET payload=? WHERE sid=? AND entity='call' AND id=?").run(JSON.stringify(mutated), row.sid, row.id)
  }
  await assert.rejects(checkStoppedRuntimeState(badEncodingDb, t.signal), /Unsupported retained Call input encoding: generation-refs-v99/)

  // Future SQLite user_version fails closed unchanged with explicit version diagnostic.
  const futureDb = join(dir.path, 'future.sqlite')
  await loadCorpus(corpus10511, futureDb)
  {
    using db = new DatabaseSync(futureDb)
    db.exec('PRAGMA user_version = 999')
  }
  const beforeFuture = await readFile(futureDb)
  await assert.rejects(SQLiteStore.open(futureDb, storeOptions), /Unsupported storage schema: database version 999 is newer/)
  assert.deepEqual(await readFile(futureDb), beforeFuture)
})
