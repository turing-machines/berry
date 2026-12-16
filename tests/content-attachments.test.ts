import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {pythonExecutable} from '../adapters/runners/python.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {sqliteWriterTimeoutMs} from '../host/execution-limits.ts'
import {testLog} from './diagnostics.ts'
import {fileRead} from '../adapters/files/read.ts'
import type {Executor} from '../runtime/control/executor.ts'
import {History} from '../runtime/history/history.ts'
import {Content} from '../runtime/memory/content.ts'
import {filePageBytes, type FileReader} from '../runtime/memory/file.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import {Logger} from '../utils/log.ts'
import {DatabaseSync} from 'node:sqlite'
import {inspectInventory} from '../adapters/storage/sqlite-inspection.ts'
import {reference, type Reference} from '../runtime/memory/reference.ts'
import type {Value} from '../runtime/memory/value.ts'
import {createGenerationExecutor} from '../runtime/routines/generation.ts'
import {generation, type GenerationInput} from '../runtime/models/generation.ts'
import {assembleControl} from '../runtime/runtime.ts'
import {Berry, type FileUpload} from '../sdk/client/api.ts'
import {ApiError} from '../adapters/http/problem.ts'
import {http} from '../server/http.ts'
import {Listener} from '../server/listener.ts'

test('effect inspection reads only its original file arguments while the lookup is open', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-lookup-files-'))
  const store = await SQLiteStore.open(join(dir, 'history'), {entries: 32, valueBytes: 65536, pending: 8, timeoutMs: sqliteWriterTimeoutMs}, testLog())
  const source = (text: string) => (async function* () {yield Buffer.from(text)})()
  let later: Reference, reader: FileReader
  const binding: BindingDefinition = {id: 'effect', body: null, imports: {retain: 'content_retain'}, executor: {
    async execute(ctx) {
      later = (await ctx.content.retain(source('later'), {filename: 'later.txt', mediaType: 'text/plain'}, ctx.signal)).file
      throw new Error('Original reply lost')
    },
    release: async () => {},
    async lookup(_id, input, signal, original) {
      await assert.rejects(original.content.open(later.$ref, signal), /outside the delegated operands/)
      reader = await original.content.open((input as {file: Reference}).file.$ref, signal)
      const bytes = Buffer.concat(await Array.fromAsync(reader.read(0, reader.bytes, signal)))
      return {status: 'completed', value: bytes.toString()}
    },
  }}
  const open = () => assembleControl({id: 'lookup', identify: randomUUID, clock: new SystemClock(),
    history: new History('lookup', store, store.limits), bindings: [binding],
    limits: {calls: 1, sessions: 1, receipts: 8,
      dispatches: 1, cleanupMs: 1000, valueBytes: 8192, io: {messages: 1, bytes: 8192}}})
  let runtime = open()
  t.after(async () => {await runtime.close(); await store.close(); await rm(dir, {recursive: true, force: true})})
  const admitted = await runtime.start(binding.id, {file: null}, {id: 'original', persist: true, permissions: [binding.id, 'content_retain'],
    deadline: Date.now() + 8000}, [{at: '/file', filename: 'original.txt', mediaType: 'text/plain', source: source('original')}], t.signal)
  assert.equal((await admitted.attachment!.done).thread.call.outcome?.status, 'unknown')
  await runtime.close()
  runtime = open()
  const restored = await (await runtime.resume(admitted.sessionId)).done
  assert.deepEqual(restored.thread.call.evidence, {status: 'completed', value: 'original'})
  await assert.rejects(Array.fromAsync(reader!.read(0, reader!.bytes, t.signal)), /lookup ended/i)
})

test('a portable fork can open only the file operands in the selected turn prefix', async t => {
  const files: Reference[] = []
  const bindings: BindingDefinition[] = [
    {id: 'root', body: null, imports: {chat: 'chat'}, executor: {async execute(ctx) {
      const first = await ctx.call('chat', 'start')
      const outcome = await first.wait()
      if (outcome.status !== 'completed') return outcome
      // Knowing the omitted file's address cannot supply its bytes.
      return (await ctx.call('chat', files[1]!, {fork: {call: first.id, mode: 'portable', turns: 1}})).wait()
    }}},
    {id: 'chat', body: {tools: ['save']}, imports: {save: 'save', __model__: 'model'},
      executor: createGenerationExecutor({instructions: 'Inspect files', stream: false, interactive: false})},
    {id: 'save', body: null, input: {type: 'object'}, imports: {retain: 'content_retain'}, executor: {async execute(ctx) {
      const name = 'file-' + files.length
      const part = await ctx.content.retain((async function* () {yield Buffer.from(name)})(),
        {filename: name, mediaType: 'text/plain'}, ctx.signal)
      files.push(part.file)
      return {status: 'completed', value: part}
    }}},
    {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
      const {input, turns, userInput} = ctx.input as GenerationInput
      assert.equal(input, 'start')
      if (!userInput) {
        const calls = turns.length < 2 ? [{id: 'save-' + turns.length, binding: 'save', input: {}}] : []
        return {status: 'completed', value: {content: 'ok', calls, usage: null, state: null}}
      }
      assert.deepEqual(userInput, [files[1]])
      assert.equal(turns.length, 1)
      await assert.rejects(ctx.content.open(files[1]!.$ref, ctx.signal), /outside the delegated operands/)
      const file = await ctx.content.open(files[0]!.$ref, ctx.signal)
      return {status: 'completed', value: {content: file.filename, calls: [], usage: null, state: null}}
    }}},
  ]
  const runtime = assembleControl({id: 'fork', bindings, clock: new SystemClock(), identify: randomUUID,
    limits: {calls: 10, sessions: 1, receipts: 8, dispatches: 2, cleanupMs: 1000, valueBytes: 16384, io: {bytes: 4096, messages: 2}}})
  t.after(() => runtime.close())
  const session = await runtime.start('root', null, {permissions: [...bindings.map(item => item.id), 'content_retain'], deadline: Date.now() + 8000})
  assert.deepEqual((await session.attachment!.done).thread.call.outcome, {status: 'completed', value: 'file-0'})
})

test('the wire budget includes native wrappers before any file read, for each binary provider', async t => {
  const {generationMedia} = await import('../adapters/models/generation-media.ts')
  const {contextOperation} = await import('../runtime/context/read.ts')
  const {RequestSizeError} = await import('../adapters/models/generation-contract.ts')
  const providers = {
    openai: await import('../adapters/models/openai/content.ts'),
    anthropic: await import('../adapters/models/anthropic/content.ts'),
    openrouter: await import('../adapters/models/openrouter/content.ts'),
  }
  const bytes = Buffer.alloc(1025, 43)
  const ref = reference('sha256:' + 'a'.repeat(64))
  for (const [provider, {userContent}] of Object.entries(providers)) {
    let reads = 0, length = bytes.length
    const reader: FileReader = {type: 'file', filename: '山.png', bytes: bytes.length, size: bytes.length, mediaType: 'image/png',
      sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), async *read() {reads++; yield bytes.subarray(0, length)}}
    const ctx = {signal: t.signal, content: {async open(key: string) {assert.equal(key, ref.$ref); return reader}}}
    const prepare = async (limit: number, tools: GenerationInput['tools']) => {
      const input = {turns: [], instructions: '', notifications: [], config: {}, tools, output: {}, input: {parts: [{file: ref}]}}
      const {content, files} = await generationMedia(input, ['image'], limit, ctx, userContent)
      const message = {role: 'user', content: userContent(content)}
      const body = provider === 'openai' ? {type: 'response.create', input: [message]} : {messages: [message]}
      const wire = JSON.stringify(await files.prepare(body))
      assert.ok(!wire.includes('"retained"'), provider)
      return wire
    }
    const full = await prepare(4096, [])
    const size = Buffer.byteLength(full)
    assert.ok(full.includes(bytes.toString('base64')))
    assert.equal(await prepare(size, []), full)
    const impostor = {...contextOperation, input: {}}
    await assert.rejects(prepare(size - 1, [impostor]), error => error instanceof RequestSizeError
      && error.size.fixedBytes === size && 'requestBytes' in error.size && error.size.requestBytes === size && error.size.limitBytes === size - 1)
    const descriptor = await prepare(size - 1, [contextOperation])
    assert.match(descriptor, /presented.*false/)
    assert.ok(descriptor.includes(ref.$ref) && descriptor.includes('context_read'))
    assert.equal(reads, 2, provider)
    length--
    await assert.rejects(prepare(size, [contextOperation]), {reason: 'file_incomplete'})
  }
})

test('a visual comparison survives text exchanges once per image and a follow-up can reopen the original grant', async t => {
  const {generationMedia} = await import('../adapters/models/generation-media.ts')
  const {userContent} = await import('../adapters/models/openai/content.ts')
  const views: unknown[] = []
  let saves = 0
  const bindings: BindingDefinition[] = [
    {id: 'root', body: null, imports: {chat: 'chat'}, executor: {async execute(ctx) {
      const first = await ctx.call('chat', ctx.input)
      const outcome = await first.wait()
      if (outcome.status !== 'completed') return outcome
      return (await ctx.call('chat', 'inspect again', {fork: {call: first.id}})).wait()
    }}},
    {id: 'chat', body: {tools: ['save', 'context_read']}, imports: {save: 'save', context_read: 'context_read', __model__: 'model'},
      executor: createGenerationExecutor({instructions: 'Inspect', stream: false, interactive: false})},
    {id: 'save', body: null, input: {type: 'object'}, imports: {retain: 'content_retain'}, executor: {async execute(ctx) {
      const bytes = ++saves === 1 ? 'original' : 'changed'
      const part = await ctx.content.retain((async function* () {yield Buffer.from(bytes)})(),
        {filename: 'photo.jpg', mediaType: 'image/jpeg'}, ctx.signal)
      return {status: 'completed', value: {parts: [part]}}
    }}},
    {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
      const input = ctx.input as GenerationInput
      const {content: task, media, input: projected, files} = await generationMedia(input, ['text', 'image'], 32768, ctx, userContent)
      const wire = await files.prepare({input: [userContent(task), ...media.values()].map(content => ({role: 'user', content}))})
      views.push(wire.input.flatMap(message => message.content).filter(block => (block as {type: string}).type === 'input_image'))
      const calls = []
      if (!input.turns.length) calls.push({id: 'instructions', binding: 'context_read', input: {input: true}})
      if (input.turns.length === 1) calls.push({id: 'save', binding: 'save', input: {}})
      if (input.turns.length === 2) {
        const {parts} = input.turns[1]!.results[0]!.outcome!.value as {parts: {file: Reference}[]}
        calls.push({id: 'inspect', binding: 'context_read', input: {file: parts[0]!.file}},
          {id: 'changed', binding: 'save', input: {}})
      }
      if (input.turns.length === 3) {
        assert.equal(input.portable, undefined)
        const original = input.turns[1]!.results[0]!.outcome!.value
        assert.deepEqual(projected.turns[2]!.results[0]!.outcome!.value, original)
        const changed = input.turns[2]!.results[1]!.outcome!.value as {parts: {file: Reference}[]}
        calls.push({id: 'focus', binding: 'context_read', input: {file: changed.parts[0]!.file}})
      }
      if (input.turns.length === 4) calls.push({id: 'read', binding: 'context_read', input: {input: true}})
      if (input.turns.length === 5) {
        const original = input.turns[1]!.results[0]!.outcome!.value as {parts: {file: Reference}[]}
        calls.push({id: 'new-comparison', binding: 'context_read', input: {file: original.parts[0]!.file}})
      }
      if (input.userInput) {
        const value = input.turns[1]!.results[0]!.outcome!.value as {description: {parts: {file: Reference}[]}}
        calls.push({id: 'again', binding: 'context_read', input: {file: value.description.parts[0]!.file}},
          {id: 'foreign', binding: 'context_read', input: {file: reference('sha256:' + '0'.repeat(64))}})
      }
      const content = calls.length ? '' : input.turns.at(-1)?.results[1]?.outcome?.status ?? 'ok'
      return {status: 'completed', value: {content, calls, state: null, usage: null}}
    }}},
  ]
  const runtime = assembleControl({id: 'photos', bindings, clock: new SystemClock(), identify: randomUUID,
    limits: {calls: 24, sessions: 1, receipts: 8, dispatches: 2, cleanupMs: 1000, valueBytes: 32768, io: {bytes: 4096, messages: 2}}})
  t.after(() => runtime.close())
  const session = await runtime.start('root', {parts: [{file: null}]},
    {permissions: [...bindings.map(item => item.id), 'content_retain', 'context_read'], deadline: Date.now() + 8000},
    [{at: '/parts/0/file', mediaType: 'image/jpeg', filename: 'task.jpg', source: (async function* () {yield Buffer.from('task')})()}], t.signal)
  const outcome = (await session.attachment!.done).thread.call.outcome
  const image = (text: string) => ({type: 'input_image', image_url: 'data:image/jpeg;base64,' + Buffer.from(text).toString('base64')})
  const before = image('original')
  const task = image('task')
  const pair = [before, image('changed')]
  assert.deepEqual(views, [[task], [task], [before], pair, pair, pair, [before], [], [before]])
  assert.equal(saves, 2)
  assert.deepEqual(outcome, {status: 'completed', value: 'failed'})
})

test('retained file pages preserve an exact explicit range and a readable UTF-8 continuation', async t => {
  const runtime = assembleControl({id: 'pages', clock: new SystemClock(), identify: randomUUID, bindings: [fileRead[1]],
    limits: {sessions: 8, calls: 16, receipts: 32, dispatches: 2, valueBytes: 8 << 20, io: {bytes: 8 << 20, messages: 8}, cleanupMs: 2000}})
  t.after(() => runtime.close())
  const prefix = 'a'.repeat((1 << 20) - 2)
  const body = Buffer.from(prefix + '🌍!')
  const read = async (input: Record<string, Value>) => {
    const session = await runtime.start('files.read', {file: null, ...input}, {id: randomUUID(), permissions: ['files.read'],
      deadline: Date.now() + 8000}, [{at: '/file', filename: 'page.txt', mediaType: 'text/plain',
      source: (async function* () {yield body})()}], t.signal)
    return (await session.attachment!.done).thread.call.outcome!
  }
  const page = await read({})
  assert.equal(page.status, 'completed')
  const {data, range} = page.value as {data: string; range: {bytes: number; next: number; sha256: string}}
  assert.equal(data, prefix)
  assert.equal(range.next, prefix.length)
  assert.equal(range.bytes, prefix.length)
  assert.equal(range.sha256, 'sha256:' + createHash('sha256').update(prefix).digest('hex'))
  assert.partialDeepStrictEqual(await read({offset: range.next}), {status: 'completed', value: {data: '🌍!', range: {next: null}}})
  assert.equal((await read({length: 1 << 20})).status, 'failed', 'An exact UTF-8 range cannot silently drop half a character')
  const hex = await read({length: 1 << 20, encoding: 'hex'})
  assert.equal(hex.status, 'completed')
  assert.equal((hex.value as {data: string}).data, body.toString('hex', 0, 1 << 20))
})

test('uploaded bytes, accepted operands and returned file grants follow the original session and Call', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-attachments-')), path = join(dir, 'db')
  await using resources = new AsyncDisposableStack()
  resources.defer(() => rm(dir, {recursive: true, force: true}))
  const store = await SQLiteStore.open(path, {entries: 1000, valueBytes: 32 << 20, pending: 32, timeoutMs: sqliteWriterTimeoutMs}, testLog())
  resources.defer(() => store.close())
  const history = new History('original', store, store.limits)
  const limits = {sessions: 8, calls: 16, receipts: 128, dispatches: 4, valueBytes: 2 << 20, io: {bytes: 2 << 20, messages: 12}, cleanupMs: 2000}
  const bytes = Buffer.alloc(filePageBytes + 19)
  bytes.write('ABCDEF', filePageBytes - 2)
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  const metadata = {filename: 'witness.bin', mediaType: 'application/octet-stream', bytes: bytes.length, sha256}
  const descriptor = {type: 'file', ...metadata}, expected = reference(new Content(descriptor, 4096).ref)
  const upload: FileUpload = {at: '/file', filename: metadata.filename, body: new Blob([bytes]), sha256}
  const release = async () => {}
  const read = {id: 'read', body: null, imports: {inspect: 'files.read'}, executor: {release, async execute(ctx) {
    const arg = ctx.input as {file: Reference}
    return (await ctx.call('inspect', {file: arg.file, encoding: 'hex', offset: filePageBytes - 2, length: 6})).wait()
  }} satisfies Executor}
  const wait = {id: 'wait', body: null, imports: read.imports, executor: {release, async execute(ctx) {
    await ctx.io.write('waiting')
    const input = await ctx.io.read()
    if (input.done) throw new Error('Expected file')
    return (await ctx.call('inspect', {...input.value as {file: Reference}, length: 0})).wait()
  }} satisfies Executor}
  const create = {id: 'create', body: null, imports: {retain: 'content_retain'}, executor: {release, async execute(ctx) {
    const part = await ctx.content.retain((async function*() {yield bytes})(), metadata, ctx.signal)
    return {status: 'completed', value: part}
  }} satisfies Executor}
  const recreate = {id: 'producer', body: null, imports: {create: 'create', retain: 'content_retain', inspect: 'files.read'},
    executor: {release, async execute(ctx) {
      const child = await (await ctx.call('create', null)).wait()
      if (child.status !== 'completed') return child
      const stored = await (await ctx.call('retain', {value: {original: (child.value as {file: Reference}).file}})).wait()
      return {status: 'completed', value: [child.value, stored]}
    }} satisfies Executor}
  const forge = {id: 'forge', body: null, imports: {retain: 'content_retain', inspect: 'files.read'},
    executor: {release, async execute(ctx) {
      // This sibling receives the exact JSON descriptor and knows its hash.
      // It can retain that value, but holding it cannot recover the other Call's bytes.
      const held = await (await ctx.call('retain', {value: descriptor})).wait()
      if (held.status !== 'completed') return held
      return (await ctx.call('inspect', {file: held.value, length: 0})).wait()
    }} satisfies Executor}
  const isolate = {id: 'isolate', body: null, imports: {forge: 'forge', create: 'create', inspect: 'files.read'},
    executor: {release, async execute(ctx) {
      const original = await (await ctx.call('create', null)).wait()
      if (original.status !== 'completed') return original
      const sibling = await (await ctx.call('forge', null)).wait()
      const authorized = await (await ctx.call('inspect', {file: (original.value as {file: Reference}).file, length: 0})).wait()
      return {status: 'completed', value: {sibling, authorized}}
    }} satisfies Executor}
  const publish = {id: 'publish', body: null, executor: {release, async execute(ctx) {
    await ctx.io.write(ctx.input)
    const accepted = await ctx.io.read()
    if (accepted.done) throw new Error('Expected original file')
    await ctx.io.write(accepted.value)
    return {status: 'completed', value: null}
  }} satisfies Executor}
  const bindings = [read, wait, create, recreate, forge, isolate, publish, fileRead[1]]
  const runtime = assembleControl({id: 'original', clock: new SystemClock(), limits, identify: randomUUID, history,
    bindings})
  const grant = (scope: string) => runtime.connect({scope, entries: ['read', 'wait', 'create', 'producer', 'isolate', 'publish'],
    permissions: [...bindings.map(item => item.id), 'content_retain'], deadline: Date.now() + 20000})
  const listener = new Listener(http({requestBytes: 32000, connect(token) {return token === 'mine' || token === 'foreign' ? grant(token) : undefined}}))
  const url = await listener.listen(0), sdk = new Berry({url, token: 'mine'}), foreign = new Berry({url, token: 'foreign'})
  resources.defer(async () => {sdk.dispose(); foreign.dispose(); await listener.close(); await runtime.close()})
  const run = async (entry: string, input: Value, persist: boolean, files: readonly FileUpload[] = [], permissions?: readonly string[]) => {
    const events = await Array.fromAsync(sdk.startSession({binding: entry, input, requestId: randomUUID(), persist, ...(permissions && {permissions}), files}, t.signal, {stream: true}))
    const first = events[0]!, last = events.at(-1)!
    if (first.type !== 'admitted' || last.type !== 'outcome') throw new Error('Missing acceptance or outcome')
    return {session: first.value.sessionId, outcome: last.value}
  }
  // Model the size projection of Node's large disk-backed Blob without
  // sending several GiB in this suite. The real byte stream and SHA must pass.
  const shortLength = new class extends Blob {override get size() {return 0}}([bytes])
  const streamed = await run('read', {file: null}, true, [{...upload, body: shortLength, bytes: bytes.length}], ['read', 'files.read'])
  assert.equal(streamed.outcome.status, 'completed')
  assert.equal((streamed.outcome.value as {sha256: string}).sha256, sha256)
  for (const persist of [false, true]) {
    const original = await run('read', {file: null}, persist, [upload], ['read', 'files.read'])
    assert.equal(original.outcome.status, 'completed')
    assert.deepEqual((original.outcome.value as {data: string}).data, '414243444546')
    assert.equal((original.outcome.value as {sha256: string}).sha256, sha256)
    const guessed = await run('read', {file: expected}, persist)
    assert.match(String(guessed.outcome.value), /outside the delegated operands/)
    const nested = await run('isolate', null, persist)
    const observed = nested.outcome.value as {sibling: {status: string; value: string}; authorized: {status: string}}
    assert.equal(observed.authorized.status, 'completed')
    assert.match(observed.sibling.value, /outside the delegated operands/)
    const denied = await run('create', null, persist, [], ['create'])
    assert.notEqual(denied.outcome.status, 'completed')
    const retained = await run('producer', null, persist)
    assert.deepEqual((retained.outcome.value as {file: Reference}[])[0]!.file, expected)
    const waiting = sdk.startSession({binding: 'wait', input: null, requestId: randomUUID(), persist}, t.signal, {stream: true})
    const nextPort = async () => {
      for (;;) {
        const event = (await waiting.next()).value
        if (!event || !['activity', 'progress', 'telemetry'].includes(event.type)) return event
      }
    }
    const first = await nextPort()
    if (first?.type !== 'admitted') throw new Error('Waiter was not admitted')
    const output = await nextPort()
    assert.equal(output?.type, 'output')
    assert.equal(output?.value, 'waiting')
    if (persist && output?.type === 'output') assert.equal(typeof output.position, 'string')
    await assert.rejects(foreign.writeSessionInput(first.value.sessionId, {value: {file: null}, requestId: 'file', files: [upload]}, t.signal),
      error => error instanceof ApiError && error.problem.status === 403)
    const receipt = await sdk.writeSessionInput(first.value.sessionId, {value: {file: null}, requestId: 'file', files: [upload]}, t.signal)
    const end = await nextPort()
    assert.equal(end?.type, 'outcome')
    if (end?.type === 'outcome') assert.equal((end.value.value as {sha256: string}).sha256, sha256)
    await waiting.return(undefined)
    if (persist) {
      assert.deepEqual(await sdk.writeSessionInput(first.value.sessionId, {value: {file: null}, requestId: 'file', files: [upload]}, t.signal), receipt)
      await assert.rejects(sdk.writeSessionInput(first.value.sessionId, {value: {file: expected}, requestId: 'file'}, t.signal))
    }
  }
  const full: FileUpload = {at: upload.at, filename: upload.filename, body: new Blob([bytes, bytes])}
  // The same public value appears before and after this Call receives its
  // file grant. Only the second publication authorizes an original-byte seek.
  const publication = sdk.startSession({binding: 'publish', input: {file: expected}, requestId: 'publish-original', persist: true}, t.signal, {stream: true})
  const nextPub = async () => {
    for (;;) {
      const event = (await publication.next()).value
      if (!event || !['activity', 'progress', 'telemetry'].includes(event.type)) return event
    }
  }
  const accepted = await nextPub()
  if (accepted?.type !== 'admitted') throw new Error('Expected publication admission')
  const session = accepted.value.sessionId
  const published = await nextPub()
  assert.ok(published?.type === 'output' && published.position)
  assert.deepEqual(published.value, {file: expected})
  await sdk.writeSessionInput(session, {value: {file: null}, requestId: 'supply', files: [upload]}, t.signal)
  const supplied = await nextPub()
  assert.ok(supplied?.type === 'output' && supplied.position)
  assert.deepEqual(supplied.value, {file: expected})
  assert.equal((await nextPub())?.type, 'outcome')
  await publication.return(undefined)
  const positions: string[] = []
  let cursor: string | null = null
  do {
    const page = await sdk.history.readEntries(session, {...(cursor && {cursor}), limit: 16}, t.signal)
    positions.push(...page.entries.filter(entry => entry.type === 'io.output').map(entry => entry.position))
    cursor = page.next
  } while (cursor)
  assert.deepEqual(positions, [published.position, supplied.position])
  const query = {sessionId: session, position: positions[1]!, ref: expected.$ref}
  const viewListener = new Listener(http({requestBytes: 32000, connect: () => grant('mine'), publishedHistoryOnly: true}))
  const view = new Berry({url: await viewListener.listen(0), token: 'mine'})
  resources.defer(async () => {view.dispose(); await viewListener.close()})
  const privateEntry = (await sdk.history.readEntries(streamed.session, {limit: 16}, t.signal)).entries.find(entry => entry.type === 'call.input')
  assert.ok(privateEntry)
  const privateFile = {...query, sessionId: streamed.session, position: privateEntry.position, range: 'bytes=0-0'}
  assert.equal((await (await sdk.history.readFile(privateFile, t.signal)).arrayBuffer()).byteLength, 1)
  await assert.rejects(view.history.readFile(privateFile, t.signal), error => error instanceof ApiError && error.problem.status === 403)
  await assert.rejects(view.history.readFile({...query, position: published.position}, t.signal), error => error instanceof ApiError && error.problem.reason === 'CONTENT_UNAVAILABLE')
  const another = await sdk.startSession({binding: 'publish', input: null, requestId: 'different', persist: true}, t.signal)
  await assert.rejects(sdk.history.readFile({...query, sessionId: another.sessionId}, t.signal), error => error instanceof ApiError && error.problem.reason === 'INVALID_POSITION')
  await sdk.stopSession(another.sessionId, t.signal)
  await assert.rejects(sdk.history.readFile({...query, position: positions[0]!}, t.signal), error => error instanceof ApiError && error.problem.reason === 'CONTENT_UNAVAILABLE')
  await assert.rejects(sdk.history.readFile({...query, ref: sha256}, t.signal), error => error instanceof ApiError && error.problem.reason === 'CONTENT_UNAVAILABLE')
  await assert.rejects(foreign.history.readFile(query, t.signal), error => error instanceof ApiError && error.problem.status === 403)
  const range = `bytes=${filePageBytes - 2}-${filePageBytes + 3}`, piece = await view.history.readFile({...query, range}, t.signal)
  assert.equal(piece.status, 206)
  assert.equal(piece.headers.get('content-range'), `bytes ${filePageBytes - 2}-${filePageBytes + 3}/${bytes.length}`)
  assert.equal(piece.headers.get('etag'), '"' + sha256 + '"')
  assert.equal(await piece.text(), 'ABCDEF')
  const suffix = await sdk.history.readFile({...query, range: 'bytes=-4'}, t.signal)
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(-4))
  for (const range of ['bytes=4-2', 'bytes=0-1,4-5', 'bytes=-0'])
    await assert.rejects(sdk.history.readFile({...query, range}, t.signal), error => error instanceof ApiError && error.problem.status === 416)
  const python = await promisify(execFile)(pythonExecutable(), ['-c', [
    'from berry import Berry', 'import sys',
    'url, session, position, ref, seek = sys.argv[1:]',
    'chunks = Berry(url=url, token="mine").history.read_file(session, position=position, ref=ref, byte_range=seek, timeout=3)',
    'sys.stdout.buffer.write(b"".join(chunks))',
  ].join('\n'), url, session, query.position, query.ref, range], {signal: t.signal, timeout: 4000,
    env: {...process.env, PYTHONPATH: fileURLToPath(new URL('../sdk/python', import.meta.url))}})
  assert.equal(python.stdout, 'ABCDEF')
  const client = grant('mine'), selection = {...query}
  const opening = client.history.readFile(selection, t.signal)
  selection.ref = sha256
  const borrowed = await opening
  const stream = borrowed.read(0, borrowed.bytes, t.signal)[Symbol.asyncIterator]()
  assert.equal((await stream.next()).value.length, filePageBytes)
  client.dispose()
  await assert.rejects(stream.next(), /detached/)
  assert.ok(full.body.size > limits.valueBytes)
  assert.equal((await run('read', {file: null}, true, [full])).outcome.status, 'completed')
  await assert.rejects(run('read', {file: null}, false, [full]))
  const before = await sdk.listSessions({persist: true, limit: 100}, t.signal)
  // Closing multipart halfway through the file cannot admit a session or
  // consume its request identity. Send the actual SDK envelope over HTTP.
  const truncated = new Berry({url, token: 'mine'}, limits.valueBytes, async (url, init) => {
    const request = new Request(url, init), body = await request.arrayBuffer()
    return fetch(url, {...init, headers: request.headers, body: body.slice(0, body.byteLength / 2)})
  })
  try {
    await assert.rejects(truncated.startSession({binding: 'read', input: {file: null}, requestId: 'partial', persist: true, files: [upload]}, t.signal))
  } finally {truncated.dispose()}
  await assert.rejects(run('read', {file: null}, true, [{...upload, sha256: 'sha256:' + '0'.repeat(64)}]))
  assert.deepEqual((await sdk.listSessions({persist: true, limit: 100}, t.signal)).items, before.items)
  const retried = await Array.fromAsync(sdk.startSession({binding: 'read', input: {file: null}, requestId: 'partial', persist: true, files: [upload]}, t.signal, {stream: true}))
  const outcome = retried.at(-1)
  assert.equal(outcome?.type === 'outcome' && outcome.value.status, 'completed')
})
test('an accepted uploader keeps its captured binding and rechecks explicit revocation before publication', async t => {
  const path = await mkdtemp(join(tmpdir(), 'berry-upload-authority-'))
  await using resources = new AsyncDisposableStack()
  resources.defer(() => rm(path, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(path, 'db'), {entries: 100, valueBytes: 1000000, pending: 16, timeoutMs: sqliteWriterTimeoutMs}, testLog())
  resources.defer(() => store.close())
  const history = new History('grants', store, store.limits)
  for (const revoke of [false, true]) {
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
    let granted = true
    const input = Uint8Array.of(9), spec = {filename: 'held', mediaType: 'application/octet-stream', bytes: 1}
    const uploader: BindingDefinition = {id: 'upload', imports: {retain: 'content_retain'}, body: null, executor: {
      async release() {}, async execute(ctx) {
        try {
          const part = await ctx.content.retain((async function*() {yield input; entered.resolve(); await finish.promise})(), spec, ctx.signal)
          return {status: 'completed', value: part.file}
        } catch (error) {return {status: 'failed', value: error instanceof Error ? error.message : String(error)}}
      }}}
    const runtime = assembleControl({id: 'grants', history, identify: randomUUID, clock: new SystemClock(),
      limits: {calls: 4, sessions: 2, receipts: 16, dispatches: 2, cleanupMs: 1000, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      bindings: [uploader], authorize: () => granted})
    const client = runtime.connect({scope: 'files', entries: ['upload'], permissions: ['content_retain', 'upload'], deadline: Date.now() + 15000})
    try {
      const accepted = await client.startSession({binding: 'upload', input: null, persist: true, requestId: randomUUID()}, undefined, {attach: true})
      await entered.promise
      runtime.linker.prepare([])()
      runtime.linker.prepare([uploader])()
      if (revoke) granted = false
      finish.resolve()
      const outcome = (await accepted.attachment!.done).thread.call.outcome!
      if (revoke) {
        assert.notEqual(outcome.status, 'completed')
        const manifest = new Content({...spec, type: 'file', sha256: 'sha256:' + createHash('sha256').update(input).digest('hex')}, 4096)
        assert.match(String(outcome.value), /retention grant has been withdrawn/)
        await assert.rejects(history.contentByRef({kind: 'session', id: accepted.sessionId}, [manifest.ref]), /unavailable in this journal/)
      } else assert.equal(outcome.status, 'completed')
      // A detached command has no accepted effect, even if its byte producer
      // won't answer another next(). The store must release that private stage.
      const started = Promise.withResolvers<void>()
      const abandoned = client.startSession({binding: 'upload', input: null, persist: true, requestId: 'abandon', files: [{at: '', ...spec, source: (async function*() {
        yield input
        started.resolve()
        await new Promise(() => {})
      })()}]}, t.signal)
      await started.promise
      client.dispose()
      await assert.rejects(abandoned, /detached/)
    } finally {finish.resolve(); client.dispose(); await runtime.close()}
  }
})

test('a new writer reads the delegated original after suspension and rejects an incomplete physical archive', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-file-reopen-')), path = join(dir, 'file.sqlite')
  t.after(() => rm(dir, {recursive: true, force: true}))
  const pending = Promise.withResolvers<void>()
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
    sink: {write(record) {if (record.name === 'call.suspended') pending.resolve()}}})
  const reader: BindingDefinition = {id: 'later', body: null, imports: {read: 'files.read'}, executor: {async release() {}, async execute(ctx) {
    if (!ctx.resumption) return {continuation: {position: 'ready', state: null}, wait: {operation: 'io.read'}}
    return (await ctx.call('read', {file: (ctx.input as {file: Reference}).file, length: 5})).wait()
  }}}
  const open = async () => {
    const store = await SQLiteStore.open(path, {entries: 100, valueBytes: 1000000, pending: 16, timeoutMs: sqliteWriterTimeoutMs}, testLog())
    const runtime = assembleControl({id: 'reopen', history: new History('reopen', store, store.limits), identify: randomUUID, clock: new SystemClock(), log,
      limits: {calls: 4, sessions: 2, receipts: 16, dispatches: 2, cleanupMs: 1000, valueBytes: 8192, io: {messages: 2, bytes: 8192}},
      bindings: [reader, fileRead[1]]})
    const client = runtime.connect({scope: 'owner', entries: ['later'], permissions: ['later', 'files.read'], deadline: Date.now() + 10000})
    return {runtime, client, close: async () => {client.dispose(); await runtime.close(); await store.close()}}
  }
  const first = await open()
  t.after(first.close)
  const {sessionId: id} = await first.client.startSession({binding: 'later', input: {file: null}, requestId: 'original', persist: true, files: [{at: '/file', filename: 'hello.txt',
    mediaType: 'text/plain', source: (async function*() {yield Buffer.from('hello')})()}]}, t.signal)
  await pending.promise
  await first.close()
  const next = await open()
  try {
    assert.equal((await next.client.readSession(id)).call.suspension?.wait.operation, 'io.read')
    assert.equal(next.runtime.active, 0)
    const restored = await next.runtime.resume(id)
    await next.client.writeSessionInput(id, {value: 'consume original', requestId: randomUUID()})
    assert.equal(((await restored.done).thread.call.outcome!.value as {data: string}).data, 'hello')
  } finally {await next.close()}
  const db = new DatabaseSync(path)
  try {
    assert.ok(inspectInventory(db, 'reopen', 1000000).records > 0)
    // The pages still exist. Without the manifest-to-asset binding a restored
    // call cannot read them through the journal that originally accepted it.
    db.exec('DELETE FROM file_roots')
    assert.throws(() => inspectInventory(db, 'reopen', 1000000), /Missing retained Call operand/)
  } finally {db.close()}
})
