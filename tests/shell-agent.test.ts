import assert from 'node:assert/strict'
import {cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {test} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {LocalEndpoint} from '../cli/local-endpoint.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {terminalBounds} from '../adapters/terminal/size.ts'
import {accessOperations} from '../runtime/control/access-operations.ts'
import {Contract} from '../runtime/linking/contract.ts'
import type {Value} from '../runtime/memory/value.ts'
import {Berry} from '../sdk/client/api.ts'
import * as sdk from '../sdk/node/index.ts'
import {systemEnvironment} from '../adapters/secrets/environment.ts'
import {cliInvocation, recordCliExit, runCli, selectRuntime, terminalLine} from './fixtures/cli-process.ts'

function chatLines(node: {props: {children: unknown}}) {
  const box = node.props.children as {props: {height: number; contentOffsetY: number; children: {props: {children: unknown[]}}}}
  const {children, contentOffsetY, height} = box.props
  return JSON.stringify(children.props.children.slice(contentOffsetY, contentOffsetY + height))
}

test('A long edit line wraps with its source indentation and no fold control', async () => {
  const {patchDiff} = await import(new URL('../cli/shell/diff.mjs', import.meta.url).href)
  const {messageRows} = await import(new URL('../cli/shell/messages.mjs', import.meta.url).href)
  const old = 'const label = "🌲 green";', next = 'const label = "🌸 pink";'
  const patch = ['*** Begin Patch', `*** Update File: a.ts v:${'0'.repeat(12)}`, '@@', '-' + old, '+' + next, '*** End Patch'].join('\n')
  const message = {role: 'tool', call: 'edit', verb: 'Edited', target: 'a.ts', status: 'completed',
    ...patchDiff(patch)}
  const rows = messageRows(sdk, message, 20, new Set())
  assert.ok(rows.every((row: sdk.TranscriptRow) => !row.toggle))
  const source = rows.filter((row: sdk.TranscriptRow) => row.contentStart !== undefined)
  const transcript = new sdk.ScrollableTranscript()
  transcript.slice(source, source.length, text => text)
  transcript.handleMouse('down', 1, 1)
  transcript.handleMouse('drag', 21, source.length)
  assert.deepEqual(transcript.handleMouse('up', 21, source.length), {copied: '-' + old + '\n+' + next})
})

test('Berry Code carries only input missing from the last usable snapshot across interruptions', async () => {
  const {selected} = await import(new URL('../agents/code/main.mjs', import.meta.url).href)
  const ctx = {sessionId: 'code', io: {write() {}}}
  const outcome = {status: 'cancelled', value: {results: ['large private output']}}
  let state = {watches: {}, task: 'one', submitted: ['first'], messages: ['second']}
  for (const [task, message, messages] of [['two', 'third', ['first']], ['three', 'fourth', ['first', 'second']]] as const) {
    const next = await selected({id: state.task, state, outcome}, ctx)
    assert.deepEqual(next.wait.input.previous, {call: state.task, status: 'cancelled', messages})
    state = {...next.state, task, messages: [message]}
  }
  const next = await selected({id: state.task, state, outcome, forkable: true}, ctx)
  assert.deepEqual(next.wait.input, {session: 'code', message: 'fourth', previous: {call: 'three', status: 'cancelled'}})
  assert.deepEqual(next.wait.access, {fork: {call: 'three'}})
})

test('a background turn delivers only its primary output through the granted history tools', async () => {
  const {selected} = await import(new URL('../agents/code/main.mjs', import.meta.url).href)
  const sessionId = 'worker', ref = 'sha256:' + 'a'.repeat(64)
  const entries = [
    {type: 'io.output', parent: 'worker/call/1', content: 'private'},
    {type: 'io.output', position: 'published', content: {$ref: ref}},
    {type: 'io.input', content: 'request'},
    {type: 'io.output', content: 'previous'},
  ]
  const state = {messages: [], watches: {wait: {sessionId, label: 'Worker'}}}
  const outcome = {status: 'completed', value: {sessionId, status: 'waiting-for-input', outcome: null}}
  const ctx = {io: {write() {}}, call(name: string, input: Value) {
    Contract.inputValidator(accessOperations.find(op => op.id === name)!.input)(input)
    if (name === 'history_read_entries') return {wait: () => ({status: 'completed', value: {entries}})}
    assert.deepEqual(input, {sessionId, position: 'published', ref})
    return {wait: () => ({status: 'completed', value: {details: 'x'.repeat(10_000), result: 'needs review'}})}
  }}
  const message = async () => (await selected({id: 'wait', state, outcome}, ctx)).wait.input.message
  const first = await message()
  assert.match(first, /needs review/)
  assert.ok(first.length < 10_000)
  assert.doesNotMatch(first, /private|previous|completed/i)
  entries.splice(1, 1)
  assert.doesNotMatch(await message(), /private|previous|needs review/)
})

test('Shell replays edit locations and actual read ranges while leaving unrelated tool results in History', async t => {
  const {readSessionTranscript} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const patch = ['*** Begin Patch', `*** Update File: note.txt v:${'0'.repeat(12)}`, '@@', '-alpha', '+beta', '*** End Patch'].join('\n')
  const entries = [
    {type: 'tool.call', call: 'edit', binding: 'files.edit', input: patch},
    {type: 'tool.result', call: 'edit', position: '2:0', outcome: {status: 'completed', value: {$ref: 'receipt'}}},
    {type: 'tool.call', call: 'read', binding: 'files.read_text', input: {path: 'note.txt', limit: 200}},
    {type: 'tool.call', call: 'tail', binding: 'files.read_text', input: {path: 'note.txt', offset: 189}},
    {type: 'tool.result', call: 'tail', outcome: {status: 'completed', value: {offset: 189, total_lines: 225}}},
    {type: 'tool.result', call: 'read', binding: 'files.read_text', position: '4:0', outcome: {status: 'completed', value: {$ref: 'file'}}},
    {type: 'tool.call', call: 'media', binding: 'files.read_media', input: {path: 'photo.png'}},
    {type: 'tool.result', call: 'media', outcome: {status: 'completed', value: {$ref: 'image'}}},
    {type: 'tool.call', call: 'exec', binding: 'computer.exec', input: {command: 'test'}},
    {type: 'tool.result', call: 'exec', position: '6:0', outcome: {status: 'completed', value: {$ref: 'command'}}},
    {type: 'tool.call', call: 'stdin', binding: 'computer.write_stdin', input: {}},
    {type: 'tool.result', call: 'stdin', outcome: {status: 'completed', value: {exitCode: null, timedOut: true}}},
  ]
  const reads: string[] = []
  const history = {
    readEntries: async () => ({session: 'session', revision: 1, entries: entries.toReversed(), next: null}),
    async readValue({position, ref}: {position: string; ref: string}) {
      reads.push(position + '/' + ref)
      if (ref === 'file') return {offset: 0, next: 144, total_lines: 225, content: 'large output'}
      if (ref === 'command') return {exitCode: 1, stdout: 'large output'}
      return {files: [{path: 'note.txt', version: 'v:' + '1'.repeat(12), bytes: 4, hunks: [{old: 214, next: 214}]}]}
    },
  }
  const [edit, read, tail, , command, timeout] = await readSessionTranscript(sdk, {history}, 'session', true, t.signal)
  assert.deepEqual(reads, ['2:0/receipt', '4:0/file', '6:0/command'])
  assert.deepEqual([read.target, tail.target], ['note.txt:1–144', 'note.txt:190–225'])
  assert.deepEqual([command.status, command.detail], ['failed', 'exit 1'])
  assert.deepEqual([timeout.status, timeout.detail], ['failed', 'timed out'])
  assert.equal(edit.target, 'note.txt')
  assert.equal(edit.patch[0].old, 214)
  assert.equal(edit.patch[1].next, 214)
})

test('Shell keeps published text when several generations contribute to one turn', async t => {
  const {readSessionTranscript} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const output = (content: unknown) => ({call: 'session/call/1', type: 'io.output', content})
  const tool = {call: 'session/call/3', parent: 'session/call/2', binding: 'web.search'}
  const entries = [{...tool, type: 'tool.call', input: {query: 'updates'}},
    {call: 'session/call/4', parent: 'session/call/2', type: 'call.input', binding: 'runtime/selected/sha256:abc', input: {}},
    {call: 'session/call/4', parent: 'session/call/2', type: 'call.outcome', outcome: {status: 'completed', value: {}}},
    {call: 'session/call/5', parent: 'session/call/3', type: 'call.input', binding: 'files.read_text', input: {path: 'internal.txt'}},
    {call: 'session/call/5', parent: 'session/call/3', type: 'call.outcome', outcome: {status: 'completed', value: {}}},
    output('First '), {...tool, type: 'tool.result', outcome: {status: 'completed', value: {}}},
    output('answer.'), output('Follow-up.'), output({event: 'turn', phase: 'end', reply: 'Follow-up.'})].reverse()
  const history = {readEntries: async () => ({session: 'session', revision: 1, entries, next: null})}
  const messages = await readSessionTranscript(sdk, {history}, 'session', true, t.signal)
  assert.equal(messages.length, 3, 'Only real tool.call entries appear as tool rows; child call.input/call.outcome are never shown as tools')
  assert.equal(messages[0].role, 'tool')
  assert.deepEqual(messages.slice(1), [{role: 'assistant', text: 'First answer.'}, {role: 'assistant', text: 'Follow-up.'}])
})

for (const mode of ['draft', '/new', 'restored']) test(`Shell ${mode} shows input immediately and reconciles each submission once`, async t => {
  const {createChatController} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const restored = mode === 'restored'
  const admitted = Promise.withResolvers<void>(), written = Promise.withResolvers<void>()
  const summary = {call: 's/call/3', parent: 's/call/2', name: 'compaction'}
  const detail = 'Request byte limit · summarizing 4 of 6 turns'
  const labels: string[] = []
  const writes: string[][] = [], routes: unknown[] = []
  const stop = new AbortController()
  let catalogReads = 0, frame = ''
  let input!: sdk.TerminalInput
  const api = {
    async writeSessionInput(id: string, {value}: {value: string}) {
      if (writes.length === 2) throw Object.assign(new Error('Cannot resume. Restore the tool or start a new session. Reference: trace-123'),
        {problem: {reason: 'BINDING_UNAVAILABLE'}})
      writes.push([id, value])
      if (writes.length === 2) written.resolve()
      return {revision: writes.length}
    },
    readSession: async () => ({status: 'running'}),
    history: {async readEntries(session: string) {
      // The first input raced into the opening snapshot. The second arrives on the stream.
      await written.promise
      return {session, revision: 1, next: null, entries: [
        {...summary, type: 'call.input', position: 'p2'},
        {call: session + '/call/1', type: 'io.input', position: 'p1', content: writes[0]![1]}]}
    }},
    async *streamSessionEvents() {
      yield {type: 'telemetry', value: {model: {model: 'admitted-model'}, config: {effort: 'high'}}}
      await written.promise
      for (const [, value] of writes.slice(restored ? 1 : 0)) yield {type: 'input', value}
      yield {type: 'progress', value: {call: summary.parent, phase: 'running', detail}}
      yield {type: 'progress', value: {call: 'other', phase: 'running', detail: 'Unrelated task'}}
      if (!restored) yield {type: 'activity', value: {...summary, phase: 'started'}}
      yield {type: 'activity', value: {call: 'title', phase: 'finished'}}
      yield {type: 'activity', value: {call: summary.call, phase: 'finished'}}
      yield {type: 'activity', value: {...summary, call: 'next', phase: 'started'}}
      yield {type: 'activity', value: {call: 'next', phase: 'finished'}}
      yield {type: 'output', value: 'Listening'}
    },
    async listSessionModels() {catalogReads++; return {models: []}},
  }
  const pane = createChatController(sdk, {agent: 'berry.code', api, lazy: mode === 'draft', sessionId: restored ? 's' : undefined,
    draftView: {model: {model: 'runtime-default'}}, readDraftView() {catalogReads++}, async *start() {
      await admitted.promise
      yield {type: 'admitted', value: {sessionId: 's'}}
      yield* api.streamSessionEvents()
    }}).surface()
  const mount = pane.mount({columns: 80, rows: 14, remember() {}, changed() {routes.push(pane.route)},
    draw(content: unknown) {
      frame = JSON.stringify(content)
      const label = frame.match(/"label":"(Working|Compacting context|Request byte limit[^"]*|Unrelated task)"/)?.[1]
      if (label && label !== labels.at(-1)) labels.push(label)
    },
    listen(fn: (event: sdk.TerminalInputEvent) => void) {input = new sdk.TerminalInput(fn); return () => {}},
    onResize: () => () => {}}, {setTitle() {}, notice() {}}, stop.signal)
  t.after(async () => {admitted.resolve(); written.resolve(); stop.abort(); await mount})
  if (!restored) {
    assert.deepEqual(pane.route, mode === 'draft' ? ['chat'] : undefined)
    assert.equal(pane.title, 'New chat')
    assert.match(frame, /runtime-default \[default\] · ↑0 ↓0/)
  }
  input.feed('first\r')
  assert.match(frame, /first/)
  assert.match(frame, /"startedAt":null/)
  if (restored) assert.deepEqual(writes, [['s', 'first']])
  input.feed('second\r')
  assert.match(frame, /first.*second/)
  if (!restored) {await setImmediate(); assert.deepEqual(writes, [])}
  admitted.resolve()
  await t.waitFor(() => assert.match(frame, /Listening/))
  assert.deepEqual(labels, ['Working', ...restored ? ['Compacting context'] : [], detail, 'Working', 'Compacting context', 'Working'])
  assert.deepEqual(writes, [['s', 'first'], ['s', 'second']])
  assert.deepEqual(routes, restored ? [] : [['session', 's']])
  assert.deepEqual(frame.match(/first|second|"startedAt"/g), ['first', 'second'])
  assert.match(frame, /admitted-model \[high\] · ↑0 ↓0/)
  if (!restored) assert.equal(catalogReads, 0, 'The admission stream already supplies the concrete model')
  input.feed('retry me\r')
  if (restored) input.feed('new draft')
  await t.waitFor(() => assert.match(frame, /Message not accepted.*Cannot resume.*start a new session.*trace-123/))
  assert.deepEqual(frame.match(/retry me|new draft|"startedAt"/g), [restored ? 'new draft' : 'retry me'])
})

test('Shell restores a model picker to its role and commits only the selected model', async t => {
  const {createChatController} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const selected: unknown[] = []
  const api = {
    listSessionModels: async () => ({
      slots: {main: {slot: 'main', model: 'chat', provider: 'p'}, route: {slot: 'route', kind: 'classification', model: 'jev-a', provider: 'p'}},
      models: [
        {kind: 'classification', model: 'jev-b', provider: 'p'},
        {kind: 'classification', model: 'jev-a', provider: 'z'},
        {model: 'chat', provider: 'p'},
        {kind: 'classification', model: 'jev-a', provider: 'p'},
        {kind: 'classification', model: 'jev-z', provider: 'a'},
      ],
    }),
    configureSession: async (_: string, choice: unknown) => {selected.push(choice); return {}},
  }
  const open = (saved?: unknown) => {
    const chat = createChatController(sdk, {sessionId: 'session', api, agent: 'berry.code', manualStart: true})
    const stop = new AbortController()
    let snapshot!: () => {picker: {slot: string; id: string}}
    let input!: sdk.TerminalInput
    const running = chat.surface().mount({columns: 80, rows: 12, saved, remember(read: typeof snapshot) {snapshot = read},
      draw() {}, listen(fn: (event: sdk.TerminalInputEvent) => void) {input = new sdk.TerminalInput(fn); return () => {}},
      onResize: () => () => {}}, {setTitle() {}}, stop.signal)
    t.after(async () => {stop.abort(); await running})
    return {chat, input, snapshot, stop}
  }
  const first = open()
  first.input.feed('/model route\r')
  await setImmediate()
  assert.equal(first.snapshot().picker.id, 'p/jev-a')
  first.input.feed('\x1b[H')
  for (const id of ['a/jev-z', 'p/jev-a', 'p/jev-b', 'z/jev-a']) {
    assert.equal(first.snapshot().picker.id, id)
    first.input.feed('\x1b[B')
  }
  first.input.feed('\x1b[F\x1b[A')
  const saved = first.snapshot()
  assert.equal(saved.picker.slot, 'route')
  assert.equal(saved.picker.id, 'p/jev-b')
  first.stop.abort()
  const second = open(saved)
  await setImmediate()
  assert.deepEqual(second.snapshot().picker, saved.picker)
  assert.deepEqual(selected, [])
  second.input.feed('\r')
  assert.deepEqual(selected, [{slot: 'route', model: {provider: 'p', model: 'jev-b'}}])
})

test('Shell reads existing session config from listSessionModels and persists coding-agent model and effort preferences for new chats', async t => {
  const {createSurfaceFactory} = await import(new URL('../cli/shell/panes.mjs', import.meta.url).href)
  const startedPayloads: unknown[] = []
  let persistedDefaults: unknown
  let draftReads = 0
  let sessionModelReads = 0
  let currentCfg: {model?: {provider: string; model: string}; config?: {effort?: string}} = {
    model: {provider: 'openai', model: 'gpt-6.2-astra'},
    config: {effort: 'xhigh'},
  }
  const api = {
    readSession: async () => ({status: 'waiting-for-input', agent: 'berry.code', title: 'Saved'}),
    history: {readEntries: async () => ({session: 'sha256:existing', revision: 1, entries: [], next: null})},
    streamSessionEvents: async function* (_id: string, _opts: unknown, signal: AbortSignal) {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once: true}))
    },
    listSessionModels: async () => {
      sessionModelReads++
      return {
        current: currentCfg.model,
        ...(currentCfg.config && {config: currentCfg.config}),
        slots: {default: {slot: 'default', ...currentCfg.model, source: 'runtime', pinned: false, ...(currentCfg.config && {config: currentCfg.config}), settings: {effort: ['low', 'medium', 'high', 'xhigh', 'max']}}},
        models: [
          {provider: 'openai', model: 'gpt-6.2-astra', selected: true, settings: {effort: ['low', 'medium', 'high', 'xhigh', 'max']}},
          {provider: 'anthropic', model: 'claude-opus-5-5', selected: false, settings: {effort: ['low', 'medium', 'high', 'xhigh', 'max']}},
        ],
      }
    },
    configureSession: async (_: string, update: {model?: {provider: string; model: string} | null; config?: {effort?: string | null}}) => {
      if (update.model === null) currentCfg = {...currentCfg, model: {provider: 'openai', model: 'gpt-6.2-astra'}}
      else if (update.model) currentCfg = {...currentCfg, model: update.model}
      if (update.config && Object.hasOwn(update.config, 'effort')) {
        currentCfg = update.config.effort === null
          ? {...(currentCfg.model && {model: currentCfg.model})}
          : {...currentCfg, config: {effort: update.config.effort!}}
      }
      return currentCfg
    },
    startSession: async function* (payload: unknown) {
      startedPayloads.push(payload)
      yield {type: 'admitted', value: {sessionId: 'sha256:new-session'}}
    },
  }
  const env = {
    api,
    defaultAgent: 'berry.code',
    signal: t.signal,
    startChat: api.startSession,
    management: {
      previewGenerationModel: async () => {
        draftReads++
        return {configured: true, model: {provider: 'openai', model: 'gpt-6.2-astra'}}
      },
    },
    host: {available: false},
    get defaults() {return persistedDefaults},
    onDefaultsChanged: (next: unknown) => {persistedDefaults = next},
  }
  const factory = createSurfaceFactory(sdk, env)

  // 1. Existing session MUST read from listSessionModels (xhigh), never readDraftView (default)!
  const existing = factory.openSession({id: 'sha256:existing', title: 'Saved', status: 'waiting-for-input', agent: 'berry.code'})
  const stop1 = new AbortController()
  let lastDraw1 = ''
  let input1!: sdk.TerminalInput
  const run1 = existing.mount({
    columns: 90, rows: 14, remember() {}, onResize: () => () => {},
    draw(content: unknown, _cursor: unknown, footer: unknown) {lastDraw1 = JSON.stringify([content, footer])},
    listen(fn: (event: sdk.TerminalInputEvent) => void) {input1 = new sdk.TerminalInput(fn); return () => {}},
  }, {setTitle() {}, notice() {}}, stop1.signal)
  await t.waitFor(() => assert.ok(lastDraw1.includes('gpt-6.2-astra [xhigh]'), 'Expected [xhigh] in draw: ' + lastDraw1))
  assert.equal(sessionModelReads, 1)
  assert.equal(draftReads, 0, 'Existing session must never call readDraftView()')

  // 2. Selecting /model and /effort persists coding-agent defaults symmetrically.
  input1.feed('/model claude-opus-5-5\r')
  await t.waitFor(() => assert.deepEqual(persistedDefaults, {model: {provider: 'anthropic', model: 'claude-opus-5-5'}, effort: 'xhigh'}))
  input1.feed('/effort high\r')
  await t.waitFor(() => assert.deepEqual(persistedDefaults, {model: {provider: 'anthropic', model: 'claude-opus-5-5'}, effort: 'high'}))
  stop1.abort()
  await run1

  // 3. Reopening a fresh factory (simulating Shell + runtime restart) restores persisted defaults into both lazy draft preview AND new startSession!
  const factory2 = createSurfaceFactory(sdk, env)
  const lazyDraft = factory2.newChat(true)
  const stopLazy = new AbortController()
  let lastLazyDraw = ''
  const runLazy = lazyDraft.mount({
    columns: 90, rows: 14, remember() {}, onResize: () => () => {},
    draw(content: unknown, _cursor: unknown, footer: unknown) {lastLazyDraw = JSON.stringify([content, footer])},
    listen: () => () => {},
  }, {setTitle() {}, notice() {}}, stopLazy.signal)
  await t.waitFor(() => assert.ok(lastLazyDraw.includes('claude-opus-5-5 [high]'), 'Expected persisted draft badge in lazy draw: ' + lastLazyDraw))
  assert.equal(startedPayloads.length, 0, 'Lazy draft must not admit a session before user input')
  stopLazy.abort()
  await runLazy

  const freshChat = factory2.newChat(false)
  const stop2 = new AbortController()
  let lastDraw2 = ''
  const run2 = freshChat.mount({
    columns: 90, rows: 14, remember() {}, onResize: () => () => {},
    draw(content: unknown, _cursor: unknown, footer: unknown) {lastDraw2 = JSON.stringify([content, footer])},
    listen: () => () => {},
  }, {setTitle() {}, notice() {}}, stop2.signal)
  await t.waitFor(() => assert.equal(startedPayloads.length, 1))
  assert.deepEqual(startedPayloads[0], {
    binding: 'berry.code',
    input: null,
    persist: true,
    models: {default: {provider: 'anthropic', model: 'claude-opus-5-5', config: {effort: 'high'}}},
  })
  await t.waitFor(() => assert.ok(lastDraw2.includes('claude-opus-5-5 [high]'), 'Expected persisted badge after admission in draw: ' + lastDraw2))
  stop2.abort()
  await run2
})

test('Shell routes every session restore through openSession and keeps canonical session routes', async t => {
  const {createSurfaceFactory} = await import(new URL('../cli/shell/panes.mjs', import.meta.url).href)
  const opened: string[] = []
  let nextPty: string | null = null
  const api = {
    readSession: async () => ({status: 'waiting-for-input', agent: 'berry.shell', title: 'Legacy coding chat'}),
    history: {readEntries: async () => ({session: 'sha256:legacy', revision: 1, entries: [], next: null})},
    streamSessionEvents: async function* (_id: string, _opts: unknown, signal: AbortSignal) {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once: true}))
    },
    listSessionModels: async () => ({
      current: {provider: 'openai', model: 'gpt-6.2-astra'},
      slots: {default: {slot: 'default', provider: 'openai', model: 'gpt-6.2-astra', source: 'runtime', pinned: false}},
      models: [{provider: 'openai', model: 'gpt-6.2-astra', selected: true}],
    }),
  }
  const factory = createSurfaceFactory(sdk, {
    api,
    defaultAgent: 'berry.code',
    signal: t.signal,
    host: {
      available: true,
      async openSession(sessionId: string) {
        opened.push(sessionId)
        return nextPty
      },
    },
  })
  for (const savedRoute of [['session', 'sha256:legacy', 'terminal'], ['session', 'sha256:legacy']]) {
    const surface = await factory.restore(savedRoute, t.signal)
    assert.ok(surface)
    assert.deepEqual(surface.route, ['session', 'sha256:legacy'])
    const stop = new AbortController()
    let lastDraw = ''
    const running = surface.mount({
      columns: 90, rows: 14, remember() {}, onResize: () => () => {},
      draw(content: unknown, _cursor: unknown, footer: unknown) {lastDraw = JSON.stringify([content, footer])},
      listen: () => () => {},
    }, {setTitle() {}, notice() {}}, stop.signal)
    await t.waitFor(() => assert.ok(lastDraw.includes('gpt-6.2-astra'), 'Expected chat surface draw: ' + lastDraw))
    assert.deepEqual(surface.route, ['session', 'sha256:legacy'])
    stop.abort()
    await running
  }
  assert.deepEqual(opened, ['sha256:legacy', 'sha256:legacy'])
})

test('Shell reads history ahead of a touchpad fling and keeps its visible rows anchored', async t => {
  const {createChatController} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const stop = new AbortController()
  const gate = Promise.withResolvers<void>()
  let reads = 0
  const api = {
    readSession: async () => ({status: 'completed'}),
    listSessionModels: async () => null,
    history: {async readEntries(_: string, {cursor = '34'}: {cursor?: string}) {
      reads++
      const page = Number(cursor)
      if (page === 2) await gate.promise
      // Stream fragments fill a storage page but produce only six lines.
      const lines = Array.from({length: 6}, (_, i) => 'entry ' + (page * 6 + i))
      const entries = [{call: 'session/call/1', type: 'io.input', content: lines.join('\n')},
        ...Array.from({length: 49}, () => ({call: 'session/call/1', type: 'io.output', content: 'x'}))]
      return {session: 'session', revision: 35, entries: entries.map((entry, i) => ({...entry,
        ...(page > 31 && {type: 'io.output', content: {event: 'title', title: 'silent history'}}), position: page + ':' + i})).reverse(), next: page === 0 ? null : String(page - 1)}
    }},
  }
  let visible: string[] = [], firstFrame: string[] | undefined, thumb = 1, draws = 0
  let input!: sdk.TerminalInput
  const chat = createChatController(sdk, {sessionId: 'session', api, agent: 'berry.code', manualStart: true})
  await chat.start(null, stop.signal) // The primary observer can start before workspace restoration mounts a chat.
  const mount = chat.surface().mount({
    columns: 80, rows: 12, remember() {},
    draw(node: {props: {children: unknown; scrollbar?: {scrollOffset: number; contentHeight: number; viewportHeight: number}}}) {
      draws++
      visible = chatLines(node).match(/entry \d+/g) ?? []
      firstFrame ??= visible
      const bar = node.props.scrollbar
      thumb = bar ? bar.scrollOffset / (bar.contentHeight - bar.viewportHeight) : 1
    },
    listen(fn: (event: sdk.TerminalInputEvent) => void) {input = new sdk.TerminalInput(fn); return () => {}},
    onResize: () => () => {},
  }, {setTitle() {}}, stop.signal)
  t.after(async () => {stop.abort(); gate.resolve(); await mount})
  await setImmediate()
  assert.ok(firstFrame?.includes('entry 191'), 'a late-mounted pane waits for the visible tail across sparse pages')
  assert.ok(visible.includes('entry 191'))
  assert.ok(reads < 15, 'An idle pane only reads ahead near its viewport')
  const wheelUp = '\x1b[<64;10;5M'
  for (let i = 0; i < 16; i++) {
    const before = visible, previousThumb = thumb
    input.feed(wheelUp.repeat(4))
    await t.waitFor(() => assert.notDeepEqual(visible, before, 'A wheel burst advances through nearby pages'))
    assert.ok(thumb <= previousThumb, 'Scrolling up keeps the thumb moving up across page boundaries')
  }
  await setImmediate()
  const anchor = visible
  gate.resolve()
  await setImmediate()
  assert.deepEqual(visible, anchor)
  const untilStart = async () => {
    for (let i = 0; i < 35 * 6 && !visible.includes('entry 0'); i++) {
      input.feed(wheelUp)
      await setImmediate()
    }
    assert.ok(visible.includes('entry 0'))
  }
  await untilStart()
  const firstReads = reads
  for (let i = 0; i < 35 * 6 && !visible.includes('entry 191'); i++) {
    const previousThumb = thumb
    input.feed('\x1b[<65;10;5M')
    await setImmediate()
    assert.ok(thumb >= previousThumb, 'reversing toward the end keeps the thumb moving down')
  }
  assert.ok(visible.includes('entry 191'))
  const beforeBurst = draws
  input.feed(wheelUp.repeat(500))
  await setImmediate()
  assert.ok(visible.includes('entry 0'))
  assert.ok(draws - beforeBurst <= 2, 'one input burst paints its destination once')
  input.feed('\x1b[1;5F')
  assert.ok(visible.includes('entry 191'))
  await untilStart()
  assert.equal(reads, firstReads, 'scrolling or jumping to the end keeps visited history for the next traversal')
})

test('Prepending the first fragment of a complete reply keeps its visible lines in place', async t => {
  const {createChatController} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const stop = new AbortController()
  const pending = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const lines = Array.from({length: 12}, (_, i) => 'reply-' + i + '\n\n')
  const reply = lines.join('')
  const pages = [lines.slice(0, 4).join(''), ...lines.slice(4, 8), lines.slice(8).join(''), {event: 'turn', phase: 'end', reply}]
  const api = {
    readSession: async () => ({status: 'completed'}), listSessionModels: async () => null,
    history: {async readEntries(session: string, {cursor}: {cursor?: string}) {
      const i = cursor === undefined ? pages.length - 1 : Number(cursor)
      if (!i) {pending.resolve(); await release.promise}
      const entries = [{call: 's/call/1', position: 'p' + i, type: 'io.output', content: pages[i]}]
      if (!i) entries.push({call: 's/call/1', position: 'request', type: 'io.input', content: 'Earlier request'})
      return {session, revision: 8, entries, next: i ? String(i - 1) : null}
    }},
  }
  const chat = createChatController(sdk, {sessionId: 's', agent: 'berry.code', manualStart: true, api})
  let visible: string[] = [], input!: sdk.TerminalInput
  const mounted = chat.surface().mount({columns: 80, rows: 12, remember() {},
    draw(node: {props: {children: unknown}}) {visible = chatLines(node).match(/reply-\d+/g) ?? []},
    listen(fn: (event: sdk.TerminalInputEvent) => void) {input = new sdk.TerminalInput(fn); return () => {}},
    onResize: () => () => {}}, {setTitle() {}}, stop.signal)
  t.after(async () => {stop.abort(); release.resolve(); await mounted})
  await chat.start(null, stop.signal)
  await setImmediate()
  input.feed('\x1b[<64;8;4M')
  await pending.promise
  const before = visible
  assert.ok(before.length)
  release.resolve()
  await setImmediate()
  assert.deepEqual(visible, before)
})

test('Shell opens the saved History window before distant pages and keeps the same scrollbar', {timeout: 10000}, async t => {
  const {createChatController} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  type Anchor = {position: string; line: number; top: number; total: number}
  type Frame = {lines: string[]; bar: {contentHeight: number; scrollOffset: number; viewportHeight: number} | undefined}
  const head = Promise.withResolvers<void>()
  const background = Promise.withResolvers<void>()
  t.after(() => background.resolve())
  const entries = Array.from({length: 1200}, (_, i) => ({position: 'p' + i, call: 's/call/1', type: 'io.output',
    content: i === 1199 ? {event: 'turn', phase: 'end', reply: Array.from({length: 40}, (_, n) => 'message-' + (2000 + n) + '\n\n').join('') + 'second-1199'}
      : {event: 'notice', text: 'message-' + i + '\nsecond-' + i}}))
  const subscribed = Promise.withResolvers<void>()
  const deliver = Promise.withResolvers<void>()
  const started: string[] = []
  function open(saved?: {anchor?: Anchor; offset?: number}) {
    const stop = new AbortController()
    const frames: Frame[] = []
    let input!: sdk.TerminalInput
    let remember!: () => {anchor?: Anchor}
    const api = {
      readSession: async () => ({status: 'waiting-for-input'}), listSessionModels: () => background.promise,
      async *streamSessionEvents(_: string, options: unknown) {
        assert.deepEqual(options, {after: 'p1199', includeInput: true})
        if (saved) {
          subscribed.resolve()
          await deliver.promise
          yield {type: 'output', position: 'p1200', value: {event: 'notice', text: 'message-1200'}}
        }
      },
      history: {async readEntries(session: string, {from, cursor, order, types}: {from?: string; cursor?: string; order?: 'desc'; types: string[]}) {
        assert.ok(types.includes('io.output'), 'every storage page keeps the transcript filter')
        if (saved && !from && !cursor) await head.promise
        if (!saved && cursor) await background.promise
        if (from === 'missing') throw Error('History position unavailable')
        if (from) started.push(from)
        const step = order === 'desc' ? -1 : 1
        let index = cursor ? Number(cursor) : from ? Number(from.slice(1)) : order === 'desc' ? entries.length - 1 : 0
        const page = []
        const limit = from || cursor ? 25 : 1
        while (page.length < limit && entries[index]) {page.push(entries[index]); index += step}
        return {session, revision: entries.length, entries: page, next: entries[index] ? String(index) : null}
      }},
    }
    const chat = createChatController(sdk, {sessionId: 's', agent: 'berry.code', manualStart: true, api})
    const mounted = chat.surface().mount({columns: 80, rows: 16, saved, remember(read: typeof remember) {remember = read},
      draw(node: {props: {children: unknown; scrollbar?: Frame['bar']}}) {
        frames.push({lines: chatLines(node).match(/(?:message|second)-\d+/g) ?? [], bar: node.props.scrollbar})
      },
      listen(fn: (event: sdk.TerminalInputEvent) => void) {input = new sdk.TerminalInput(fn); return () => {}},
      onResize: () => () => {},
    }, {setTitle() {}}, stop.signal)
    const run = chat.start(null, stop.signal)
    t.after(async () => {stop.abort(); head.resolve(); deliver.resolve(); await Promise.all([mounted, run])})
    return {frames, input, remember, run, stop}
  }
  const first = open()
  await t.waitFor(() => assert.ok(first.frames[0]?.lines.includes('second-1199'), 'the first page paints before older pages and model discovery'))
  background.resolve()
  await first.run
  await setImmediate()
  first.input.feed('\x1b[1;5H')
  first.input.feed('\x1b[6~'.repeat(45))
  await t.waitFor(() => assert.ok((first.remember().anchor?.top ?? 0) > 100))
  await setImmediate()
  const saved = first.remember()
  assert.ok(saved.anchor && saved.anchor.top > 100 && saved.anchor.position !== 'p0')
  const expected = first.frames.at(-1)!
  first.stop.abort()
  const restored = open(saved)
  await t.waitFor(() => assert.deepEqual(restored.frames[0], expected))
  assert.deepEqual(started, [saved.anchor.position, saved.anchor.position])
  assert.deepEqual(restored.remember().anchor, saved.anchor)
  restored.input.feed('\x1b[6~'.repeat(18))
  await t.waitFor(() => assert.ok(Number(restored.remember().anchor?.position.slice(1)) > Number(saved.anchor!.position.slice(1)) + 60))
  const parked = restored.frames.at(-1)!
  head.resolve()
  await subscribed.promise
  deliver.resolve()
  await restored.run
  await setImmediate()
  assert.deepEqual(restored.frames.at(-1), parked)
  restored.input.feed('\x1b[1;5F')
  assert.ok(restored.frames.at(-1)?.lines.includes('second-1199'))
  assert.equal(restored.frames.at(-1)?.lines.filter(line => line === 'message-1200').length, 1)
  assert.equal(restored.remember().anchor, undefined)
  const reference = open()
  await reference.run
  reference.input.feed('\x1b[<64;10;5M')
  const oldWorkspace = open({offset: -sdk.wheelRows('wheel-up')})
  await oldWorkspace.run
  assert.deepEqual(oldWorkspace.frames[0]?.lines, reference.frames.at(-1)?.lines, 'a saved row offset is applied before the first frame')
  assert.ok(oldWorkspace.remember().anchor)
  const missing = open({anchor: {...saved.anchor, position: 'missing'}})
  await t.waitFor(() => assert.ok(missing.frames[0]?.lines.includes('second-1199')))
  assert.equal(missing.remember().anchor, undefined)
})

test('Shell restores a complete tool group from the middle of a million entries without scanning the journal', async t => {
  const {createChatController} = await import(new URL('../cli/shell/chat.mjs', import.meta.url).href)
  const total = 1_000_000, firstTool = total / 2, calls = 35
  const reads: number[] = []
  const frames: string[] = []
  const api = {
    readSession: async () => ({status: 'completed'}), listSessionModels: async () => null,
    history: {async readEntries(session: string, {from, cursor, order}: {from?: string; cursor?: string; order?: string}) {
      const step = order === 'desc' ? -1 : 1
      let index = Number(cursor ?? from ?? (step < 0 ? total - 1 : 0))
      reads.push(index)
      const entries = []
      while (entries.length < 8 && index >= 0 && index < total) {
        const position = String(index)
        entries.push(index >= firstTool && index < firstTool + calls
          ? {position, call: 'tool/' + index, binding: 'files.read_text', type: 'tool.call', input: {path: 'file-' + index}}
          : {position, call: 's/call/1', type: 'io.output', content: {event: 'notice', text: 'entry-' + index}})
        index += step
      }
      return {session, revision: total, entries, next: index >= 0 && index < total ? String(index) : null}
    }},
  }
  const chat = createChatController(sdk, {sessionId: 's', api, agent: 'berry.code', manualStart: true})
  const stop = new AbortController()
  let input!: sdk.TerminalInput
  const anchor = {position: String(firstTool), line: 0, top: firstTool, total}
  const mounted = chat.surface().mount({columns: 80, rows: 12, saved: {anchor}, remember() {},
    draw(node: {props: {children: unknown}}) {frames.push(chatLines(node))},
    listen(fn: (event: sdk.TerminalInputEvent) => void) {input = new sdk.TerminalInput(fn); return () => {}},
    onResize: () => () => {}}, {setTitle() {}}, stop.signal)
  t.after(async () => {stop.abort(); await mounted})
  await chat.start(null, stop.signal)
  await t.waitFor(() => assert.ok(frames.length))
  await setImmediate()
  for (const frame of frames) assert.deepEqual(frame.match(/\d+ tool calls/g), ['35 tool calls'])
  assert.ok(reads.length <= 10 && reads.every(i => Math.abs(i - firstTool) < 64 || i === total - 1))
  input.feed('\x1b[6~'.repeat(50))
  await setImmediate()
  assert.doesNotMatch(frames.at(-1)!, /35 tool calls/)
  input.feed('\x1b[5~'.repeat(50))
  await setImmediate()
  assert.match(frames.at(-1)!, /35 tool calls/, 'reverse paging restores the evicted group')
  const before = reads.length
  input.feed('\x1b[1;5H')
  await t.waitFor(() => assert.match(frames.at(-1)!, /entry-0\b/))
  assert.ok(reads.length - before <= 2)
  input.feed('\x1b[1;5F')
  await t.waitFor(() => assert.match(frames.at(-1)!, /entry-999999/))
})

test('Shell can reach and delete a session beyond the first catalog page', {timeout: 5000}, async t => {
  const {createSurfaceFactory} = await import(new URL('../cli/shell/panes.mjs', import.meta.url).href)
  const stop = new AbortController()
  const removed: string[] = []
  let keys!: sdk.TerminalInput
  const second = Promise.withResolvers<void>()
  const api = {
    async listSessions({after}: {after?: string}) {
      if (after) second.resolve()
      return {items: [{id: after ? 'older' : 'recent', status: 'completed'}], next: after ? null : 'cursor'}
    },
    async deleteSession(id: string) {removed.push(id)},
  }
  const pane = createSurfaceFactory(sdk, {api, selfSessionId: 'recent'}).panels.sessions.open()
  const mounted = pane.mount({columns: 80, rows: 12, remember() {}, draw() {}, onResize: () => () => {},
    listen(fn: (ev: sdk.TerminalInputEvent) => void) {keys = new sdk.TerminalInput(fn); return () => {}}},
  {quickViewActive: () => false, confirm: async () => true}, stop.signal)
  t.after(async () => {stop.abort(); await mounted})
  keys.feed('More sessions\r')
  await second.promise
  keys.feed('\x1b[19~')
  await t.waitFor(() => assert.deepEqual(removed, ['older']))
})

test('Two queued Escapes clear the session filter and return navigation to the workbench', {timeout: 5000}, async t => {
  const {createSurfaceFactory} = await import(new URL('../cli/shell/panes.mjs', import.meta.url).href)
  const stop = new AbortController()
  const api = {async listSessions() {return {items: [{id: 'recent', status: 'completed'}]}}}
  const pane = createSurfaceFactory(sdk, {api}).panels.sessions.open()
  let send!: (event: sdk.TerminalInputEvent) => void
  let view!: () => {pages: {query: string}[]}
  const action = Promise.withResolvers<string>()
  const mounted = pane.mount({columns: 80, rows: 12, draw() {}, onResize: () => () => {},
    remember(read: typeof view) {view = read},
    listen(accept: typeof send) {send = accept; return () => {}}},
  {quickViewActive: () => false, pop: () => action.resolve('pop'), escape: () => action.resolve('escape')}, stop.signal)
  t.after(async () => {stop.abort(); await mounted})
  send({type: 'text', text: 'recent'})
  await t.waitFor(() => assert.equal(view().pages[0]!.query, 'recent'))
  send({type: 'key', key: 'escape'})
  send({type: 'key', key: 'escape'})
  assert.equal(await action.promise, 'escape')
  assert.equal(view().pages[0]!.query, '')
})

test('Runtime menu moves locally, reuses the parent page and can leave an in-flight refresh', {timeout: 5000}, async t => {
  const {createSurfaceFactory} = await import(new URL('../cli/shell/panes.mjs', import.meta.url).href)
  const stop = new AbortController()
  const started = Promise.withResolvers<AbortSignal>()
  let reads = 0, draws = 0, title = '', keys!: sdk.TerminalInput
  let snapshot!: () => {pages: {focus?: string}[]}
  const models = Array.from({length: 40}, (_, i) => ({model: 'model-' + i, kind: 'generation', provider: 'one'}))
  const session = {
    async readRuntimeConfig() {return {revision: 1, config: {}}},
    async listSecrets() {return {items: []}},
    async listRuntimeModels(filter: unknown, signal: AbortSignal) {
      if (++reads === 3) {
        assert.deepEqual(filter, {kind: 'generation'})
        started.resolve(signal)
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))
      }
      return {kinds: ['generation'], models, providers: [{provider: 'one', connected: true}]}
    },
  }
  const surface = createSurfaceFactory(sdk, {management: session}).runtime()
  const mounted = surface.mount({title: surface.title, modal: true, columns: 82, rows: 24, remember(read: typeof snapshot) {snapshot = read},
    draw() {draws++}, onResize: () => () => {},
    listen(fn: (ev: sdk.TerminalInputEvent) => void) {keys = new sdk.TerminalInput(fn); return () => {}}},
  {setTitle(text: string) {title = text}}, stop.signal)
  t.after(async () => {stop.abort(); await mounted})
  keys.feed('Model (generation)\r')
  await t.waitFor(() => assert.equal(snapshot().pages.at(-1)?.focus, 'one/model-0'))
  const before = draws
  keys.feed('\x1b[B'.repeat(17))
  await t.waitFor(() => assert.equal(snapshot().pages.at(-1)?.focus, 'one/model-17'))
  assert.equal(draws - before, 1)
  assert.equal(reads, 2)
  keys.feed('\x12')
  const request = await started.promise
  keys.feed('\x1b')
  await t.waitFor(() => assert.equal(title, 'Runtime'))
  assert.ok(request.aborted)
  assert.equal(reads, 4, 'Explicit refresh invalidates the parent snapshot')
  keys.feed('\r')
  await t.waitFor(() => assert.equal(title, 'Runtime → Model (generation)'))
  keys.feed('\x1b')
  await t.waitFor(() => assert.equal(title, 'Runtime'))
  assert.equal(reads, 5, 'Back uses the loaded parent')
})

test('two-pane shell manages sessions, agents, files, documents and terminal lifetimes', {timeout: 300000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shell-'))
  const env = {...systemEnvironment(), NO_COLOR: '', COLORFGBG: '0;15', COLORTERM: '', WT_SESSION: 'shell-test', BERRY_CONFIG_DIR: join(root, 'profile'), BERRY_AUTO_UPDATE: '0',
    ...(process.platform !== 'win32' && {HOME: root, SHELL: '/bin/sh'}),
    BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture',
    ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '',
    NODE_OPTIONS: '--import=' + new URL('./fixtures/web-chat-model.mjs', import.meta.url).href}
  const computer = new LocalComputerResource('shell-test', env, new SystemClock())
  await selectRuntime(env, 'local', root)
  const cli = async (args: string[], environment = env) => {
    const result = await runCli(args, environment, {cwd: root, signal: t.signal})
    assert.equal(result.code, 0, result.errors + result.output)
    return result.output
  }
  t.after(async () => {
    try {await runCli(['runtime', 'stop'], env, {cwd: root})}
    finally {
      await computer.close()
      await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
    }
  })
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  await writeFile(join(workspace, 'note.txt'), '🌉🌉 Bridge\nWorkspace witness')
  await writeFile(join(workspace, 'keep.txt'), 'Unrelated')
  const frontmatter = '---\nname: main\nstream: false\ninputSchema:\n  properties:\n    diff: {type: string, minLength: 1}\n---'
  const panelNote = frontmatter + '\n\n# Panel witness\n\n' + 'paragraph\n\n'.repeat(30) + 'End of document'
  await writeFile(join(workspace, 'panel note.md'), panelNote)
  // A background runtime can be started by a non-interactive updater.
  await cli(['runtime', 'start', '--workspace', workspace], {...env, NO_COLOR: '1', WT_SESSION: ''})
  await cli(['deploy', resolve('examples/tui-chat')])
  await cli(['deploy', resolve('packages/authoring')])
  const echo = join(root, 'echo')
  await cp(resolve('examples/echo'), echo, {recursive: true})
  await writeFile(join(echo, 'berry.json'), JSON.stringify({name: 'example.echo', main: 'MAIN.mjs#echo', entries: {gated: 'gated.md'}}))
  await writeFile(join(echo, 'gated.md'), '---\nname: gated\n---\nEcho the supplied name after release.')
  const echoDeploy = JSON.parse(await cli(['deploy', echo, '--json']))
  const viewer = (args: string[], terminal = {cols: 120, rows: 30}) => {
    const [command, argv] = cliInvocation(process.env, args)
    return computer.start({command, args: argv, cwd: root, timeout: null, bytes: 262144, terminal})
  }

  let term = await viewer([], {cols: 54, rows: 85})
  const see = async (text: RegExp, timeoutMs = 15000) => {
    try {return await terminalLine(term, text, AbortSignal.any([t.signal, AbortSignal.timeout(timeoutMs)]))}
    catch (error) {throw new Error('Expected ' + text + '\n' + (await term.read()).screen!.lines.join('\n'), {cause: error})}
  }
  const key = (text: string) => term.write(text, false, t.signal)
  const waitForJob = () => t.waitFor(async () => assert.equal(await readFile(join(workspace, 'waiting'), 'utf8'), 'ready'), {timeout: 15000})
  const choosePanel = async (label: string) => {
    await key('\x1b')
    await see(/Choose panel/)
    await key(label + '\r')
    await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/))
  }
  const clearFilter = async (side: 'left' | 'right') => {
    const pane = async () => (await term.read()).screen!.lines.map(line => side === 'left' ? line.slice(0, 58) : line.slice(60)).join('\n')
    await t.waitFor(async () => assert.match(await pane(), /filter:/))
    await key('\x1b')
    await t.waitFor(async () => assert.doesNotMatch(await pane(), /filter:/))
  }
  const openDelete = async (question: RegExp, keycode = '\x1b[19~') => {
    await key(keycode)
    return see(question)
  }
  const cancelDelete = async (question: RegExp) => {
    await openDelete(question)
    await key('\r')
    await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /\[ Cancel \]/))
  }
  const click = (col: number, row: number) => key(`\x1b[<0;${col};${row}M\x1b[<0;${col};${row}m`)
  const drag = (col: number, row: number, endCol: number, endRow = row) =>
    key(`\x1b[<0;${col};${row}M\x1b[<32;${endCol};${endRow}M\x1b[<0;${endCol};${endRow}m`)
  const copied = (text: string) => t.waitFor(async () =>
    assert.equal((await term.read()).screen!.clipboard?.data, Buffer.from(text).toString('base64')))
  const sessions = async (): Promise<{id: string; title: string | null; agent: string; status: string; persist: boolean}[]> =>
    JSON.parse(await cli(['session', 'list', '--json'])).items

  const idleFooter = /^minimax\/minimax-m3 \[default\] · ↑0 ↓0 · /
  await see(idleFooter)
  const portrait = (await term.read()).screen!
  assert.equal(portrait.lines[portrait.y]!.slice(0, portrait.x), ' › ')
  assert.equal(colorAt(portrait.styled![portrait.y]!, '›', 'background'), sdk.systemTheme.surface)
  await term.resize!(120, 30)
  await see(/\[1\] New chat [^│]*◆\s*│ \[2\] Sessions/)
  assert.deepEqual(await sessions(), [])
  await key('/new\r')
  await see(/\[1\] berry\.code · [a-f0-9]{12}/)
  await see(idleFooter)
  const table = await see(/│.*berry\.code.*WFI/)
  const header = table.findIndex(row => /│.*Agent\s+Status/.test(row))
  assert.ok(header >= 0)
  assert.match(table[header + 1]!, /│ ─+$/)
  assert.equal(table[header + 2]!.indexOf('berry.code'), table[header]!.indexOf('Agent'))
  const cell = table[header + 2]!.indexOf('berry.code') + 1
  await drag(cell, header + 3, cell + 'berry.code'.length)
  await copied('berry.code')
  await key('\t')
  const shellBar = table.at(-1)!
  assert.match(shellBar, /Ctrl\+F1 Left.*Ctrl\+F2 Right.*Ctrl\+P Other.*Ctrl\+O Panels.*Tab Focus.*Alt\+T Term.*Alt\+Q Quit/)
  assert.doesNotMatch(shellBar, /Alt\+W/)
  // Compositor bar must be centered horizontally on the 120-column terminal width.
  const barLead = shellBar.indexOf('Ctrl+F1')
  const barTrail = 120 - shellBar.trimEnd().length
  assert.ok(Math.abs(barLead - barTrail) <= 1, `Expected centered bar (lead=${barLead}, trail=${barTrail})`)
  // Clicking a title changes the input target without activating a session; bottom bar stays 100% static.
  await click(table[0]!.indexOf('[2]') + 1, 1)
  const right = await see(/\[1\] berry\.code [^◆]*│ \[2\] Sessions\s*◆/)
  assert.equal(right.at(-1)!, shellBar, 'Compositor bar must never jump when switching pane focus')
  await key('\x1b')
  const picker = await see(/Choose panel/)
  assert.equal(picker[0], right[0])
  assert.match(picker.join('\n'), /Workspace files/)
  assert.match(picker.join('\n'), /Open terminal/)
  assert.doesNotMatch(picker.join('\n'), /Runtime settings/)
  await key('\x1b[B')
  assert.equal((await see(/›\s+Installed packages/))[0], right[0])
  await key('\x1b')
  await see(/│.*berry\.code.*WFI/)
  await key('\x1b')
  await see(/Choose panel/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/))
  await key('\x1b[2~')
  await cancelDelete(/Stop and delete session/)
  await key('\x1b[2~')
  assert.equal((await sessions()).filter(row => row.agent === 'berry.code').length, 1)
  await key('\t')
  await see(/\[1\] berry\.code [^│]*◆\s*│ \[2\] Sessions/)
  await key('Run the gated job\r')
  await waitForJob()
  await key('\x1b')
  await see(/■ Interrupted/)
  assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/)
  await key('\x1b')
  await see(/Choose panel/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/))
  await see(/■ Interrupted/)
  await rm(join(workspace, 'waiting'))

  // The clickable shortcut toggles the inactive panel through the same command as the keyboard.
  await click(shellBar.indexOf('Ctrl+P') + 3, table.length)
  await see(/^\[1\] berry\.code .*\[ZOOM\]/)
  await term.resize!(terminalBounds.maxCols, 30)
  await t.waitFor(async () => {
    const screen = (await term.read()).screen!
    const line = screen.lines[screen.y + 2]?.trimEnd() ?? ''
    assert.match(line, /^minimax\/minimax-m3 \[default\] · ↑\d+ ↓\d+ · /)
    assert.ok(line.endsWith(' · ' + workspace), line)
  })
  await key('/files\r')
  await see(/^\[1\] Files · \. \[ZOOM\]/)
  await choosePanel('Chat')
  await see(/^\[1\] berry\.code .*\[ZOOM\]/)
  await key('/zoom\r')
  await see(/\[1\] berry\.code .*│ \[2\] Sessions/)
  await term.resize!(64, 18)
  await see(/^\[1\] berry\.code/)
  await key('draft café')
  const narrow = await see(/› draft café/)
  const draftRow = narrow.findIndex(row => row.includes('› draft café'))
  assert.match(narrow[draftRow + 2]!, /^minimax\/minimax-m3 \[default\]/)
  await key('\x1b')
  const aboveDraft = await see(/Choose panel/)
  assert.match(aboveDraft[0]!, /^\[1\] berry\.code/)
  assert.match(aboveDraft.join('\n'), /› draft café/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/))
  await term.resize!(120, 30)
  await t.waitFor(async () => {
    const screen = (await term.read()).screen!
    assert.match(screen.lines[0]!, /berry\.code .*│ \[2\] Sessions/)
    assert.match(screen.lines[screen.y]!.slice(0, screen.x), /› draft café$/)
  })
  await key('\x1b[1;5P') // Hide the focused left pane.
  await see(/^\[2\] Sessions \[ZOOM\]\s*◆/)
  await key('\x10') // Show the inactive pane and keep focus on the right.
  await see(/\[1\] berry\.code [^◆]*│ \[2\] Sessions\s*◆/)
  await key('\x1b[1;5Q\t!') // Hide the right pane. Tab cannot reveal it or steal the draft.
  await see(/› draft café!/)
  assert.doesNotMatch((await term.read()).screen!.lines[0]!, /\[2\]/)
  await key('\x1b[1;5Q')
  await see(/\[1\] berry\.code [^│]*◆\s*│ \[2\] Sessions/)
  await key('\x15')
  function colorAt(styled: string, marker: string, layer: 'foreground' | 'background' = 'foreground', offset = 0) {
    const line = styled.split('\n').find(value => sdk.stripAnsi(value).includes(marker)) ?? ''
    const index = sdk.stripAnsi(line).indexOf(marker)
    assert.notEqual(index, -1, marker)
    let col = 0, style = ''
    for (const match of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b]+)/g)) {
      if (match[1] !== undefined) style = match[1]
      else {
        col += match[0].length
        if (col > index + offset) break
      }
    }
    const rgb = (layer === 'foreground' ? /(?:^|;)38;2;(\d+);(\d+);(\d+)(?:;|$)/ : /(?:^|;)48;2;(\d+);(\d+);(\d+)(?:;|$)/).exec(style)
    return rgb && '#' + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, '0')).join('')
  }
  const system = sdk.systemTheme
  const chrome = (await term.read()).screen!.styled!
  assert.equal(colorAt(chrome[0]!, '[1] berry.code'), '#c7c8cb')
  assert.equal(colorAt(chrome[0]!, '◆'), '#baacd2')
  assert.equal(colorAt(chrome[0]!, '│'), '#839496')
  assert.equal(colorAt(chrome[0]!, '│', 'background'), system.canvas)
  assert.equal(colorAt(chrome.at(-1)!, ' Left'), '#425f66')
  await key('/mo')
  await see(/›\s+\/model/)
  await key('\r')
  await see(/Select model/)
  await see(/›\s+\*\s+minimax\/minimax-m3/)
  const modelFill = async (label: string) => {
    const line = (await term.read()).screen!.styled!.find(row => row.includes(label) && row.includes('openrouter'))
    assert.ok(line)
    const fill = colorAt(line, label, 'background')
    assert.ok(fill)
    return fill
  }
  const applied = await modelFill('minimax/minimax-m3')
  await key('\x1b[B')
  const moving = await see(/›\s+(?!minimax\/minimax-m3\s)\S+\s+openrouter/)
  const cursorModel = /›\s+(\S+)\s+openrouter/.exec(moving.find(row => /›\s+\S+\s+openrouter/.test(row))!)![1]!
  assert.notEqual(cursorModel, 'minimax/minimax-m3')
  const cursorFill = await modelFill(cursorModel)
  assert.notEqual(cursorFill, applied)
  assert.equal(await modelFill('minimax/minimax-m3'), applied)
  await key('minimax/minimax-m3')
  await see(/›\s+\*\s+minimax\/minimax-m3/)
  await key('\x1b')
  await see(/›\s+\/model\s+Session model/)
  await key('\x1b')
  await see(/›\s*│/)
  // 2. Slash commands and AI chat with coding-agent tool activity, borderless Codex-style messages, and no role labels.
  await key('\x03') // Ctrl+C with empty draft & no selection must NOT exit Shell (exit is explicit)
  await see(/Use \/quit or Alt\+Q to quit/)
  await key('temporary draft')
  await see(/› temporary draft/)
  await key('\x03') // Ctrl+C clears non-empty draft without closing Shell
  await see(/›\s*│/)
  await key('\x04') // Ctrl+D must NOT exit Shell
  await key('show code and diff\r')
  await see(/const timeout = 30_000;/)
  const codeDiffAnsi = (await term.read()).screen!.ansi
  assert.equal(colorAt(codeDiffAnsi, 'export'), system.ink.accent)
  for (const [patch, background, marker] of [
    ['- const timeout = 10_000;', system.colors['diffDel.bg'], system.colors['diffDel.fg']],
    ['+ const timeout = 30_000;', system.colors['diffAdd.bg'], system.colors['diffAdd.fg']],
  ] as const) {
    const digit = patch.indexOf('0_') - 1
    const plain = sdk.stripAnsi(codeDiffAnsi.split('\n').find(line => sdk.stripAnsi(line).includes(patch))!)
    assert.ok(plain.startsWith('   ' + patch))
    const start = plain.indexOf(patch)
    assert.equal(colorAt(codeDiffAnsi, patch, 'background', -start), background)
    assert.equal(colorAt(codeDiffAnsi, patch, 'background', 57 - start), background)
    assert.equal(colorAt(codeDiffAnsi, patch), marker)
    assert.equal(colorAt(codeDiffAnsi, patch, 'foreground', patch.indexOf('const')), system.diffInk.accent)
    assert.equal(colorAt(codeDiffAnsi, patch, 'foreground', patch.indexOf('timeout')), system.diffInk.text)
    assert.equal(colorAt(codeDiffAnsi, patch, 'foreground', digit), system.diffInk.warning)
    assert.equal(colorAt(codeDiffAnsi, patch, 'foreground', digit + 1), system.diffInk.warning)
    assert.equal(colorAt(codeDiffAnsi, patch, 'background'), background)
    assert.equal(colorAt(codeDiffAnsi, patch, 'background', digit), background)
    assert.equal(colorAt(codeDiffAnsi, patch, 'background', digit + 1), background)
  }
  // Model-generated session title replaces hex ID in active pane header AND refreshes live in the Sessions manager!
  await see(/\[1\] berry\.code · Code diff showcase/)
  await see(/│.*Code diff showcase.*WFI/)
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Working · \d+:\d{2}/, 'The activity indicator clears when the assistant finishes'))
  const chatColumn = (lines: readonly string[]) => lines.map(line => line.split('│')[0]!.trimEnd())
  const beforeMenu = chatColumn((await term.read()).screen!.lines)
  await key('/')
  const commands = chatColumn(await see(/›\s+\/new\s+New chat/))
  const firstCommand = commands.findIndex(row => row.includes('/new'))
  const menuHeight = commands.findIndex(row => row.includes('Enter apply')) - firstCommand + 1
  assert.ok(menuHeight > 2 && menuHeight <= commands.length / 3)
  assert.doesNotMatch(commands.join('\n'), /\/quit/)
  const screenWithMenu = (await term.read()).screen!.lines
  const paneWidth = Math.floor((120 - 3) / 2)
  assert.ok(screenWithMenu.slice(firstCommand, firstCommand + menuHeight - 1).some(row => row[paneWidth - 1] === '│'))
  await key('\x1b[F')
  await see(/›\s+\/quit\s+Exit shell/)
  await key('\x1b[H')
  await see(/›\s+\/new\s+New chat/)
  assert.deepEqual(commands.slice(0, firstCommand), beforeMenu.slice(0, firstCommand))
  assert.equal(commands.findIndex(row => row.includes('› /') && !row.includes('/new')), beforeMenu.findIndex(row => /^\s*›$/.test(row)))
  assert.equal(commands[firstCommand]!.indexOf('New chat'), commands.find(row => row.includes('/sessions'))!.indexOf('Browse sessions'))
  assert.doesNotMatch(commands.join('\n'), /Commands|filter:|\/(?:focus|zoom|view|run|stop)\b/)
  const commandFrame = (await term.read()).screen!.ansi
  assert.match(commandFrame, /\x1b\[[0-9;]*48;2;[0-9;]+m[^\x1b\n]*\/sessions\s+Browse sessions/)
  await click(4, firstCommand + 2)
  await see(/›\s+\/sessions\s+Browse sessions/)
  await key('\x1b')
  await t.waitFor(async () => assert.deepEqual(chatColumn((await term.read()).screen!.lines), beforeMenu))
  await key('/files\r')
  await see(/\[2\] Files.*◆/)
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions\s+◆/)
  await key('\x1b[HCode diff showcase')
  await see(/│.*filter: Code diff showcase/)
  await key('\x1b')
  await key('\x1b[1;3D')
  // Switch with existing Markdown, code and a diff on screen; the conversation and selection survive.
  await key('/theme\r')
  await see(/›\s+System\s+terminal/)
  await key('\x1b[B')
  await see(/›\s+Graphite\s+dark/)
  const otherPane = /\x1b\[([0-9;]*48;2;[0-9;]+)m\[2\] Sessions/
  const graphitePreview = otherPane.exec((await term.read()).screen!.ansi)
  assert.ok(graphitePreview, 'Moving the selector repaints the opposite pane before Enter')
  await key('Paper')
  await see(/›\s+Paper\s+light/)
  const paperPreview = otherPane.exec((await term.read()).screen!.ansi)
  assert.ok(paperPreview)
  assert.notEqual(paperPreview[1], graphitePreview[1])
  await key('\x1b')
  await see(/›\s+\/theme\s+Color theme/)
  await key('\x1b')
  await see(/›\s*│/)
  assert.equal(colorAt((await term.read()).screen!.styled![0]!, '[2] Sessions', 'background'), system.canvas)
  await key('/theme\r')
  await see(/›\s+System\s+terminal/)
  await key('Paper\r')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Enter apply · Esc back/))
  await see(/\[1\] berry\.code · Code diff showcase/)
  const paperFrame = (await term.read()).screen!.ansi
  assert.equal(otherPane.exec(paperFrame)?.[1], paperPreview[1])
  const paper = sdk.terminalThemes.find(p => p.name === 'Paper')!
  assert.equal(colorAt(paperFrame, '+ const timeout = 30_000;', 'background'), paper.colors['diffAdd.bg'])
  assert.equal(colorAt(paperFrame, '+ const timeout = 30_000;', 'foreground', 2), paper.diffInk.accent)
  await key('/theme\r')
  await see(/›\s+Paper\s+light/)
  await key('Graphite\r')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Enter apply · Esc back/))
  await see(/\[1\] berry\.code · Code diff showcase/)
  await key('/theme\r')
  await see(/›\s+Graphite\s+dark/)
  await key('System\r')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Enter apply · Esc back/))
  await see(/\[1\] berry\.code · Code diff showcase/)
  assert.equal(colorAt((await term.read()).screen!.ansi, '+ const timeout = 30_000;', 'background'), system.colors['diffAdd.bg'])
  // Assistant can also rename the session explicitly mid-work via session_rename, updating both header & Sessions manager live!
  await key('Rename this session\r')
  await see(/Renamed to: Agent renamed session/)
  await see(/\[1\] berry\.code · Agent renamed session/)
  await see(/│.*Agent renamed session/)
  // Double-click word select in chat + Ctrl+C copies selection without exiting Shell!
  const diffScreen = (await term.read()).screen!.lines
  const tsRowIdx = diffScreen.findIndex(l => l.slice(0, 58).includes('export const timeout'))
  assert.ok(tsRowIdx >= 0)
  await click(12, tsRowIdx + 1)
  await click(12, tsRowIdx + 1)
  await key('\x03')
  await see(/Copied selection/)
  // The worker cannot finish until the assistant handles a second turn.
  await key('Start background echo\r')
  await see(/Launched background echo\./)
  await key('Release echo\r')
  const released = await see(/Released the worker\./)
  assert.doesNotMatch(released.join('\n'), /"event":"watch"/)
  await see(/Completed · example\.echo/)
  await see(/Background delivered: async-bg/)
  const afterLaunch = await see(/\[1\] berry\.code · Background echo run\s+◆.*\[2\] Sessions/)
  assert.ok(afterLaunch.some(line => /│.*Async background echo/.test(line)))
  assert.equal((await sessions()).find(row => row.agent === 'berry.code')?.title, 'Background echo run')
  await key('/packages\r')
  await see(/\[2\] Packages\s+◆/)
  await see(/│.*example\.tui-chat/)
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions\s+◆/)
  await key('\x1b[1;3D')
  await see(/\[1\] berry\.code · Background echo run\s+◆/)
  await key('Which agents are installed?\r')
  const agentReply = await see(/Installed agents: berry\.code, example\.echo/)
  const leftPane = agentReply.map(l => l.slice(0, 58)).join('\n')
  assert.match(agentReply.join('\n'), /• Listed runnable packages/)
  assert.doesNotMatch(leftPane, /\b(?:You|Assistant):/)
  assert.doesNotMatch(leftPane, /› Which agents are installed\?/)
  await key('Get the Oslo weather from the MCP example server\r')
  await see(/MCP weather: -?\d+(?:\.\d+)? C, (sunny|cloudy|rainy|stormy|snowy)/, 30000)
  await key('Which models are configured?\r')
  await see(/Runtime defaults:/)
  const defaults = await see(/typesafe\/jev-1\.14/)
  assert.match(defaults.join('\n'), /• Listed runtime models/)
  await key('Select the OpenRouter classifier\r')
  await see(/Selected classifier typesafe\/jev-1\.13/)
  const selected = JSON.parse(await cli(['runtime', 'models', '--json']))
  assert.equal(selected.models.find((row: {kind: string}) => row.kind === 'classification').model, 'typesafe/jev-1.13')
  await key('Read my note\r')
  const noteReply = await see(/Workspace witness/)
  await see(/\[1\] berry\.code · Workspace notes/)
  assert.match(noteReply.join('\n'), /• Read note\.txt:1–2/)
  const noteFrame = (await term.read()).screen!.ansi
  function assertTool(frame: string, verb: string, detail: string) {
    const row = frame.split('\n').find(line => line.includes(verb) && line.includes(detail))
    assert.ok(row, verb)
    assert.equal(colorAt(row, verb), system.tool)
    assert.equal(colorAt(row, detail), system.colors['ui.secondary'])
    assert.match(row, /;1m• /)
  }
  assertTool(noteFrame, '• Read', 'note.txt')
  assert.equal(colorAt(noteFrame, ' Read my note', 'background'), system.surface)
  assert.equal(colorAt(noteFrame, 'Workspace witness'), system.ink.text)
  await key('/runtime\r')
  const overChat = await see(/Configuration\s+rev /)
  const corner = overChat.find(row => row.includes('╔'))!
  const bridge = overChat.find(row => row.includes('🌉🌉 Bridge'))!
  assert.equal(bridge.indexOf('║'), corner.indexOf('╔'))
  assert.equal(bridge.lastIndexOf('║'), corner.indexOf('╗'))
  await key('\x1b')
  await see(/🌉🌉 Bridge.*│/)
  await writeFile(join(workspace, 'note.txt'), '\n'.repeat(127) + '    Workspace witness')
  await key('Revise my note twice\r')
  await see(/Note revised twice/)
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Working · /))
  const revisionFrame = await term.read()
  const revisions = revisionFrame.screen!.lines.map(line => line.slice(0, 56)).join('\n')
  assert.match(revisions, /▾ 2 file edits/)
  assert.match(revisions, /└ Edited note.txt \+12 -1/)
  assert.match(revisions, /└ Edited note.txt \+2 -2/)
  assert.match(revisions, /\+ 7 more lines *\n *\n *└ Edited note\.txt \+2 -2/)
  assert.doesNotMatch(revisions, /[+-] Revision (?:6|11)\b/)
  assert.match(await readFile(join(workspace, 'note.txt'), 'utf8'), /Revision 11\nFinal revision$/)
  const patchFrame = (await term.read()).screen!.ansi
  assert.equal(colorAt(patchFrame, '128 -     Workspace witness', 'background'), system.colors['diffDel.bg'])
  assert.equal(colorAt(patchFrame, '139 + Final revision', 'background'), system.colors['diffAdd.bg'])
  assert.equal(colorAt(patchFrame, '+12'), system.colors['diffAdd.fg'])
  assert.equal(colorAt(patchFrame, '-1 ·'), system.colors['diffDel.fg'])
  const show = await see(/\+ 7 more lines/)
  const deletion = show.findIndex(row => row.includes('128 -     Workspace witness'))
  await click(show[deletion]!.indexOf('Workspace') + 1, deletion + 1)
  await see(/138 \+ Revision 11/)
  await key('\x1b[F')
  await see(/Note revised twice/)
  const full = await see(/− Show less/)
  assert.match(full.map(line => line.slice(0, 56)).join('\n'), /− Show less *\n *\n *└ Edited note\.txt \+2 -2/)
  const addition = full.findIndex(row => row.includes('138 + Revision 11'))
  await click(2, addition + 1)
  await see(/\+ 7 more lines/)
  await key('Delete it\r')
  const delReply = await see(/Removed note\.txt\./)
  const groupRow = chatColumn(delReply).findIndex(line => line.includes('▸ 2 tool calls · Deleted note.txt'))
  assert.ok(groupRow >= 0)
  await click(4, groupRow + 1)
  const calls = chatColumn(await see(/└ Deleted note\.txt/)).join('\n')
  assert.match(calls, /▾ 2 tool calls[\s\S]*└ Inspected note\.txt[^\n]*\n\s*└ Deleted note\.txt/)
  await click(12, (await see(/▾ 2 tool calls/)).findIndex(line => line.includes('▾ 2 tool calls')) + 1)
  await see(/▸ 2 tool calls · Deleted note.txt/)
  assert.deepEqual(await readdir(workspace), ['keep.txt', 'panel note.md'])
  await writeFile(join(workspace, 'report.pdf'), await readFile(new URL('./fixtures/documents/pages.pdf', import.meta.url)))
  await key('/view report.pdf\r')
  await see(/│.*Original document text/)
  await key('Save the second PDF page\r')
  await see(/Saved second PDF page\./)
  await key('/view second.pdf\r')
  await see(/│.*Page 1 of 1/)
  await see(/│.*Searchable content 42/)
  // Follow the actual project map, both by its rendered table cell and by keyboard.
  await mkdir(join(workspace, 'runtime/control'), {recursive: true})
  await writeFile(join(workspace, 'runtime/control/entry.md'), '[Project map](../README.md#find-the-code)')
  for (const file of ['README.md', 'runtime.ts']) await cp(join('runtime', file), join(workspace, 'runtime', file))
  await key('/view runtime/README.md\r')
  const map = await see(/│.*Runtime \(runtime\.ts\)/)
  const linkRow = map.findIndex(line => line.slice(60).includes('Runtime (runtime.ts)'))
  assert.ok(linkRow >= 0)
  const linkCol = map[linkRow]!.indexOf('Runtime (runtime.ts)', 60) + 1
  await drag(linkCol, linkRow + 1, linkCol + 7)
  await copied('Runtime')
  await click(linkCol, linkRow + 1)
  await see(/\[2\] runtime\/runtime\.ts\s*◆/)
  await see(/│.*ControlOptions/)
  await key('\x1b')
  await see(/│.*Runtime \(runtime\.ts\)/)
  await key('\r')
  await see(/Document links/)
  await key('control/\r')
  await see(/│.*entry\.md/)
  await key('\x1b[B\r') // skip the parent directory
  const entry = await see(/│.*Project map/)
  const mapRow = entry.findIndex(line => line.slice(60).includes('Project map'))
  await click(entry[mapRow]!.indexOf('Project map', 60) + 1, mapRow + 1)
  await see(/│.*Find the code/)
  await key('\x1b')
  await see(/│.*Project map/)
  await key('\x1b')
  await see(/│.*entry\.md/)
  await key('\x1b')
  await see(/│.*Runtime \(runtime\.ts\)/)
  await key('\t')
  await rm(join(workspace, 'runtime'), {recursive: true})
  await key('/view panel note.md\r')
  const docScreen = await see(/│.*Panel witness/)
  const yamlRow = docScreen.findIndex(line => line.slice(60).includes('inputSchema:'))
  const column = docScreen[yamlRow]!.indexOf('inputSchema:', 60)
  assert.deepEqual(docScreen.slice(yamlRow, yamlRow + 3).map(line => line.slice(column).split('│')[0]!.trimEnd()), [
    'inputSchema:', '  properties:', '    diff: {type: string, minLength: 1}',
  ])
  const documentAnsi = (await term.read()).screen!.ansi
  assert.equal(colorAt(documentAnsi, 'inputSchema:'), system.ink.link)
  assert.equal(colorAt(documentAnsi, 'false'), system.ink.warning)
  // Top gap directly below pane header and bottom gap directly above compositor bar must both be empty breathing rows.
  assert.equal(docScreen[1]!.slice(60).trim(), '')
  assert.equal(docScreen.at(-2)!.trim(), '')
  // Blank Markdown paragraph lines must occupy 1 row each so the document fills the full pane height down to the scroll footer,
  // and overflowing documents render an inset vertical scrollbar along the right edge.
  assert.match(docScreen.slice(-6, -3).map(l => l.slice(60)).join('\n'), /paragraph/)
  assert.ok(docScreen.slice(2, 10).some(l => l.trimEnd().endsWith('│')), 'Overflowing document must render inset scrollbar')
  const headingRow = docScreen.findIndex(line => line.slice(60).includes('Panel witness'))
  const headingCol = docScreen[headingRow]!.lastIndexOf('Panel witness') + 1
  await drag(headingCol + 'Panel witness'.length, headingRow + 1, 1)
  await copied('Panel witness')
  await key('\x03')
  await see(/Copied selection/)
  await key('\t') // Refocus chat so the next click also exercises document focus during a scroll.
  await key('\x1b[<65;80;5M')
  await see(/PgDn scroll \(4-/)
  await key('\x1b[<0;80;5M')
  const focusedDocument = await see(/\[2\] panel note\.md\s*◆/)
  assert.match(focusedDocument.join('\n'), /PgDn scroll \(4-/)
  await key('\x1b[<0;80;5m\x1b[B')
  await see(/PgDn scroll \(5-/)
  await key('\x1b[H')
  await key('\t')
  await see(/\[1\] berry\.code [^│]*◆/)
  await key('run the workspace program\r')
  const mdTable = await see(/Program\s+Result/)
  assert.ok(mdTable.some(row => /demo\s+42/.test(row)))
  assert.match(mdTable.join('\n'), /• Ran node -p 6 \* 7/)

  await key('Run the gated job\r')
  await see(/Running node -e/)
  const runningFrame = (await term.read()).screen!.ansi
  assertTool(runningFrame, '• Running', 'node -e')
  assert.equal(colorAt(runningFrame, 'fs.watch'), system.colors['ui.secondary'], 'Wrapped command arguments stay muted')
  await see(/Working · (?!0:00\b)\d+:\d{2}/)
  const activityScreen = (await term.read()).screen!
  const activityRow = activityScreen.lines.findIndex(row => /Working · \d+:\d{2}/.test(row))
  const activity = activityScreen.styled![activityRow]!
  assert.equal(colorAt(activity, activityScreen.lines[activityRow]!.trimStart()[0]!), system.tool)
  assert.match(activityScreen.lines[activityRow]!.slice(0, 58).trim(), /^\S+ Working · \d+:\d{2}$/)
  assert.equal(colorAt(activity, 'Working · '), system.tool)
  assert.doesNotMatch(activity.split('Working · ')[0]!, /;2m/, 'The spinner and its label stay at normal intensity')
  await waitForJob()
  await see(/\[1\] berry\.code · Workspace job/)
  const workingChat = (await sessions()).find(row => row.agent === 'berry.code')!
  assert.equal(workingChat.title, 'Workspace job')
  await cli(['session', 'input', 'write', workingChat.id, '--input', JSON.stringify({destination: 'Oslo'})])
  await see(/Updated destination: Oslo/)
  await key('To Osaka\r')
  await see(/Updated destination: Osaka/)
  await writeFile(join(workspace, 'release'), '')
  await see(/Job result: released/)
  await t.waitFor(async () => {
    const chat = (await term.read()).screen!.lines.map(line => line.slice(0, 58)).join('\n')
    assert.doesNotMatch(chat, /Working · \d+:\d{2}/)
    assert.match(chat, /Updated destination: Oslo/)
    assert.match(chat, /Job result: released/)
  })
  assert.equal((await sessions()).find(row => row.id === workingChat.id)?.title, 'Workspace job', 'Steering keeps the running task title')
  await rm(join(workspace, 'waiting'))
  await rm(join(workspace, 'release'))

  // Launch leaves both panes alone. Explicit selection attaches the agent's terminal.
  await key('Start chat about cedar\r')
  const launched = await see(/Started session/)
  assert.match(launched[0]!, /berry\.code .*◆.*│ \[2\] panel note.md/)
  await key('/sessions\r')
  await see(/\[2\] Sessions\s+◆/)
  await key('Start chat about cedar\r')
  const guest = await see(/│.*Berry Chat/)
  assert.equal(guest.at(-1)!, shellBar, 'Compositor bar stays static inside guest PTYs')
  await see(/Assistant: Start chat about cedar/)
  await key('panel witness\r')
  await see(/You: panel witness/)
  await key('\x1bz') // Alt+Z zoom Berry Chat full width
  await see(/\[2\] Start chat about cedar \[ZOOM\]/)
  await key('\x1bz') // Alt+Z unzoom
  await see(/\[1\] berry\.code.*│ \[2\] Start chat about cedar/)
  await key('\x1b[1;3D/packages\r')
  await see(/\[1\] Packages\s+◆.*│ \[2\] Start chat about cedar/)
  await choosePanel('Chat')
  await see(/\[1\] berry\.code [^│]*◆.*│ \[2\] Start chat about cedar/)
  await key('\x1b[1;3C\x1bs')
  await see(/\[1\] berry\.code.*│ \[2\] Sessions/)

  // Alt+T opens an operator PTY in the workspace: human types, observes primary-buffer ANSI colors,
  // OSC 2 live window titles, Shift+PgUp scrollback, mouse copy + Ctrl+C, moves focus to Chat
  // (without granting an agent access), reclaims focus, exits with status 7
  // (preserving output + R restart banner), restarts, and closes cleanly.
  await key('\x1bt') // Alt+T -> open raw $SHELL PTY in Right pane
  await see(/\[2\] Terminal/)
  // cmd restores its own title when a child exits.
  await key(process.platform === 'win32' ? 'title demo-pty\r' : 'printf "\\033]2;demo-pty\\007"\r')
  await see(/\[2\] Terminal · .*demo-pty/)
  await key('node -e "for(let i=1;i<=40;i++)console.log(\'\\x1b[32mLINE_\'+i+\'\\x1b[0m\')"\r')
  await see(/│ LINE_40/)
  await key('\x1b')
  assert.match((await see(/Choose panel/))[0]!, /\[2\] Terminal · .*demo-pty.*◆/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/))
  assert.match((await term.read()).screen!.ansi, /\x1b\[[0-9;]*32mLINE_40/, 'Primary PTY buffer must preserve ANSI colors')
  await key('\x1b[5;2~') // Shift+PgUp scrolls into PTY scrollback!
  await key('\x1b[5;2~')
  const scrolledPty = await see(/│ LINE_1\b/)
  assert.match(scrolledPty[0]!, /\[2\] Terminal · .*demo-pty \[-\d+\]/)
  // Double-click word select inside PTY (!mouseTracking) + Ctrl+C copies selection without sending ^C!
  const line1Row = scrolledPty.findIndex(l => l.slice(60).includes('LINE_1'))
  assert.ok(line1Row >= 0)
  await click(66, line1Row + 1)
  await click(66, line1Row + 1)
  await key('\x03')
  await see(/Copied selection/)
  await key('node -p "require(\'fs\').readFileSync(\'keep.txt\',\'utf8\')"\r') // typing snaps back to live bottom
  await see(/│ Unrelated\s*$/)
  await key('\x1b[1;3D') // Alt+Left -> focus Left (Shell chat), releasing Terminal human lease
  await see(/\[1\] berry\.code [^│]*◆\s*│ \[2\] Terminal/)
  await key('run in my terminal\r')
  await see(/No open terminal found/)
  assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /agent-co-owned/)
  await key('\x1b[1;3C') // Alt+Right -> focus Right (Terminal), reclaiming human lease
  await see(/\[1\] berry\.code [^◆]*│ \[2\] Terminal · .*demo-pty.*◆/)
  await key('exit 7\r')
  const exitedPty = await see(/\[exit\]\s+Terminal view exited: 7 · R restart · Esc close/)
  // Non-destructive exit preserves the previous terminal screen above the footer.
  assert.match(exitedPty.map(l => l.slice(60)).join('\n'), /Unrelated/)
  await key('r') // R restarts a fresh shell right inside the same pane!
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Terminal view exited/))
  await key('exit 7\r')
  await see(/Terminal view exited: 7/)
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions/)

  // Switching away before the result arrives must leave input with Sessions.
  await key('\t') // focus Left (Shell chat)
  await see(/\[1\] berry\.code [^│]*◆\s*│ \[2\] Sessions/)
  await key('open a terminal and check size\r\t')
  const background = await see(/Agent terminal size: 24 80/)
  assert.match(background[0]!, /\[2\] Sessions.*◆/)
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Working · \d+:\d{2}/))
  const settled = (await term.read()).screen!.lines
  const terminalCalls = settled.findIndex(line => line.includes('▸ 2 tool calls · Typed "echo 24 80"'))
  assert.ok(terminalCalls >= 0)
  await click(settled[terminalCalls]!.indexOf('▸') + 1, terminalCalls + 1)
  await see(/└ Opened terminal · View /)
  await key('\x1b[1;5F') // Expansion can leave the last reply below the viewport.
  const expanded = await see(/Agent terminal size: 24 80/)
  const terminalRow = expanded.findIndex(line => line.includes('└ Opened terminal · View '))
  await click(expanded[terminalRow]!.indexOf('View ') + 1, terminalRow + 1)
  // Attaching explicitly must show the original output and resize the same process.
  const attached = await see(/│ 24 80\s*$/)
  assert.match(attached[0]!, /\[2\] Terminal.*◆/)
  await key('node -p "process.stdout.rows+\' \'+process.stdout.columns"\r')
  await see(/│ 26 59\s*$/)
  await key('exit\r')
  await see(/\[2\] Sessions/)

  // 5. Open Workspace Files in the right pane, view a file (F3), then return to Sessions.
  await mkdir(join(workspace, 'nested'))
  await mkdir(join(workspace, 'nested', 'branch'))
  for (let i = 0; i < 72; i++) {
    const name = 'entry-' + String(i).padStart(3, '0')
    await writeFile(join(workspace, 'nested', 'branch', name), 'Contents of ' + name)
  }
  await writeFile(join(workspace, 'nested', 'branch', 'leaf.txt'), 'Nested file')
  await writeFile(join(workspace, 'nested', 'child.txt'), 'Nested contents')
  const source = 'export const answer: number = 42\nconst label = "' + 'wide'.repeat(18) + '"'
  await writeFile(join(workspace, 'nested', 'sample.ts'), source + '\n')
  await writeFile(join(workspace, 'nested', 'change.diff'), '--- a/app.ts\n+++ b/app.ts\n@@ -10,2 +10,2 @@\n-const timeout = 10_000;\n-const label = "dark";\n+const timeout = 30_000;\n+const label = "dusk";\n')
  await key('\x1b[1;3D\x1b[1;5F/files\r') // Return to the live end after expanding the terminal calls.
  await see(/\[2\] Files/)
  const tall = await see(/second\.pdf\s+\d+ KB\s*│\s*$/)
  assert.match(tall.join('\n'), /Name\s+Size\s*│\s+Name\s+Size/)
  assert.match(tall.join('\n'), /› nested\/\s+<DIR>\s*│[ ]*$/m)
  assert.match(tall.join('\n'), /keep\.txt\s+9 B\s*│[ ]*$/m)
  await term.resize!(120, 11)
  await see(/› nested\/\s+<DIR>\s*│\s+second\.pdf\s+\d+ KB/)
  await key('\x1b[C')
  await see(/<DIR>\s*│\s*› second\.pdf/)
  await term.resize!(120, 30)
  const files = await see(/› second\.pdf\s+\d+ KB\s*│\s*$/)
  const keepRow = files.findIndex(row => row.slice(60).includes('keep.txt'))
  await click(files[keepRow]!.indexOf('keep.txt', 60) + 1, keepRow + 1)
  await key('\x1bOR')
  await see(/Unrelated/)
  await key('\x1b')
  await see(/nested\/\s+<DIR>\s*│\s*$/)
  await key('nested\r')
  await see(/sample\.ts/)
  await key('branch\r')
  await see(/› \.\.\s+<DIR>\s*│\s+entry-/)
  await key('\x1b[B ')
  await see(/Files · nested\/branch · 1 selected/)
  await key('\x1b[1;3D')
  await see(/\[1\] berry\.code [^│]*◆/)
  await key('\x1b[<65;100;10M'.repeat(3))
  const scrolledFiles = async () => {
    const lines = (await term.read()).screen!.lines
    const heading = lines.findIndex(row => /Name\s+Size\s*│\s+Name\s+Size/.test(row))
    assert.match(lines[heading + 2]!, /│\s+entry-008\s+21 B\s*│/)
    return lines
  }
  await t.waitFor(scrolledFiles)
  assert.match((await scrolledFiles())[0]!, /\[1\] berry\.code [^│]*◆/)
  await key('\x1b[1;3C\x1bOR')
  await see(/Contents of entry-000/)
  await key('\x1b')
  await t.waitFor(scrolledFiles)
  await key('\x1b[<64;100;10M'.repeat(3))
  await see(/› entry-000\s+21 B\s*│/)
  await key('\x1b')
  await see(/\[2\] Files · nested\s/)
  await clearFilter('right')
  await key('sample\x1bOR') // F3 views sample.ts with syntax highlighting & line numbers
  const code = await see(/1 │ export const answer: number = 42/)
  const first = code.findIndex(line => line.includes('1 │ export const'))
  assert.equal(colorAt((await term.read()).screen!.styled![first]!.split('1 │')[1]!, 'export'), system.ink.accent)
  const end = code[first + 2]!.lastIndexOf('"') + 2
  assert.ok(end > 60)
  await drag(code[first]!.lastIndexOf('1 │') + 1, first + 1, end, first + 3)
  await copied(source)
  await key('\x03')
  await key('\x1b')
  await see(/\[2\] Files · nested/)
  await clearFilter('right')
  await key('change\x1bOR') // F3 shows the unified diff with its original signs and hunk ranges
  await see(/10 - const timeout = 10_000;/)
  const docDiff = await see(/10 \+ const timeout = 30_000;/)
  assert.match(docDiff.join('\n'), /@@ -10,2 \+10,2 @@/)
  const patchDocument = (await term.read()).screen!.styled!.join('\n')
  assert.equal(colorAt(patchDocument, '+ const timeout = 30_000;', 'background'), system.colors['diffAdd.bg'])
  const addedString = '+ const label = "dusk";'
  assert.equal(colorAt(patchDocument, addedString, 'foreground', addedString.indexOf('dusk') + 1), system.diffInk.success)
  assert.equal(colorAt(patchDocument, addedString, 'background', addedString.indexOf('dusk') + 1), system.colors['diffAdd.bg'])
  await key('\x1b')
  await see(/\[2\] Files · nested/)
  await clearFilter('right')
  await key('child\x1bOR')
  await see(/Nested contents/)
  await key('\x1b')
  await see(/\[2\] Files · nested/)
  await clearFilter('right')
  await see(/branch\//)
  await key('\x1b[H\x1b[19~')
  await see(/Cannot delete parent directory/)
  await key('\x1b[2~\x1b[2~\x1b[2~\x1b[F')
  await see(/2 selected/)
  const fileQuestion = /Delete 2 selected items/
  await cancelDelete(fileQuestion)
  const nested = join(workspace, 'nested')
  assert.deepEqual((await readdir(nested)).sort(), ['branch', 'change.diff', 'child.txt', 'sample.ts'])
  assert.equal(await readFile(join(nested, 'branch', 'leaf.txt'), 'utf8'), 'Nested file')
  await openDelete(fileQuestion, '\x1b[3~')
  await key('\x1b[D\r')
  await see(/Deleted 2 of 2/)
  assert.deepEqual((await readdir(nested)).sort(), ['child.txt', 'sample.ts'])
  await key('\x1b') // Esc pops nested dir back to root Files
  await see(/filter: nested/)
  await key('\x1b')
  await see(/keep\.txt/)
  await key('keep\r')
  await see(/Unrelated/)
  await key('\x1b') // Esc closes document back to Files
  await see(/\[2\] Files/)
  await clearFilter('right')
  // Mark both keep.txt and panel note.md with Insert (skipping nested/ dir) and press F5 to send brief previews to Chat.
  await key('\x1b[B') // move off nested/ onto keep.txt
  await key('\x1b[2~') // Ins marks keep.txt & moves to panel note.md
  await key('\x1b[2~') // Ins marks panel note.md
  await see(/2 selected/)
  await key('\x1b[15~') // F5 sends both files with brief preview for large file
  await see(new RegExp(String.raw`File panel note\.md \(preview, ${panelNote.split('\n').length} lines total\):`))
  await see(/Received files: File keep\.txt: \| File panel note\.md/)
  await key('\x1bs')
  await see(/\[2\] Sessions/)

  // 6. Multi-select sessions with Ins and bulk delete with F8 (including Stop & Delete).
  const {url, token, managementToken} = JSON.parse(await readFile(join(env.BERRY_CONFIG_DIR, 'runtime', 'connection.json'), 'utf8'))
  const controlRequest = async (path: string, options?: RequestInit) => {
    const reply = await fetch(url + path, {...options, headers: {authorization: 'Bearer ' + managementToken, 'content-type': 'application/json'}, signal: t.signal})
    assert.equal(reply.status, 200)
    return reply.json()
  }
  const names = async (path: string): Promise<string[]> => {
    const page = await controlRequest(path) as {items: {name: string}[]}
    return page.items.map(item => item.name).sort()
  }
  const runtime = new Berry({url, token})
  try {
    for (let i = 0; i < 4; i++) {
      await runtime.startSession({binding: echoDeploy.name, requestId: 'batch-' + i,
        input: {name: 'sample'}, title: 'Batch row ' + i, persist: true}, t.signal)
    }
    await t.waitFor(async () => assert.equal(
      (await runtime.listSessions({status: 'completed'}, t.signal)).items.filter(row => row.title?.startsWith('Batch row ')).length, 4),
      {timeout: 5000})
  } finally {runtime.dispose()}

  await key('\x12') // Ctrl+R refreshes Sessions table
  await see(/Batch row 0/)
  await key('Batch row') // Prefix filter in Sessions table
  await see(/filter: Batch row/)
  // Quick View (Ctrl+Q) previews selected session in Left pane without stealing focus
  // and without creating any durable journal revisions on berry.code!
  const originalChat = (await sessions()).find(row => row.agent === 'berry.code')!
  const readChatRevision = async () => JSON.parse(await cli(['session', 'read', originalChat.id, '--json'])).revision as number
  assert.equal(originalChat.status, 'waiting-for-input')
  const revBefore = await readChatRevision()
  await key('\x11') // Ctrl+Q
  await see(/\[1\] Inspect/)
  await key('\x11') // Ctrl+Q off -> restores Shell on Left
  await see(/\[1\] berry\.code/)

  // Clicking blank space in a list pane must NOT move the selector upward on mouse release.
  await key('\x1b[B') // move down to 2nd Batch row
  await see(/│ ›.*Batch row 2/)
  const beforeClicks = (await term.read()).screen!.lines.find(l => /│ ›/.test(l))!.slice(60)
  await click(90, 22)
  await click(90, 22)
  await new Promise(r => setTimeout(r, 80))
  const afterClicks = (await term.read()).screen!.lines.find(l => /│ ›/.test(l))!.slice(60)
  assert.equal(afterClicks, beforeClicks, 'Clicking empty space must not jump the selector')
  await key('\x1b[A') // back to 1st Batch row
  await see(/│ ›.*Batch row 3/)

  // Mark two filtered sessions with Insert (SSOT highlight, zero asterisk) and bulk delete via centered modal (F8 & Delete).
  await key('\x1b[2~') // Ins marks first & advances
  await key('\x1b[2~') // Ins marks second & advances
  await see(/2 selected/)
  const markedRows = (await term.read()).screen!.styled!
  for (const title of ['Batch row 3', 'Batch row 2']) {
    assert.equal(colorAt(markedRows.find(row => row.includes(title))!, title, 'background'), applied)
  }
  assert.equal(colorAt(markedRows.find(row => row.includes('Batch row 1'))!, 'Batch row 1', 'background'), cursorFill)
  const sessionQuestion = /Delete 2 selected sessions\?/
  await cancelDelete(sessionQuestion)
  assert.equal((await sessions()).filter(row => row.title?.startsWith('Batch row ')).length, 4)
  await openDelete(sessionQuestion, '\x1b[3~')
  await key('\x1b[D\r') // Left selects [ Delete ], Enter confirms
  await see(/Deleted 2 of 2/)
  const revAfter = await readChatRevision()
  assert.equal(revAfter, revBefore, 'Sessions refresh, Quick View, and bulk delete must write zero revisions to the chat journal')
  const remainingBatch = (await sessions()).filter(row => row.title?.startsWith('Batch row '))
  assert.deepEqual(remainingBatch.map(row => row.title).sort(), ['Batch row 0', 'Batch row 1'])

  // 7. Launch a new session directly from F4 (Packages panel) and manage Runtime (models, config, masked secrets) with ZERO chat journal writes!
  await clearFilter('right')
  await key('\x1bOS') // F4 -> Packages panel (direct HTTP, 0 chat journal writes)
  await see(/\[2\] Packages/)
  await see(/berry\.authoring/)
  await key('example.tui-chat\r')
  await see(/│.*Berry Chat/)
  await key('launched once\r')
  await see(/│.*Assistant: launched once/)
  const tuiSessions = (await sessions()).filter(row => row.agent === 'example.tui-chat')
  assert.equal(tuiSessions.length, 2)
  await key('\x1bs')
  await see(/\[2\] Sessions/)

  // Another agent can work in a background terminal while the operator edits the other chat.
  await key('\x1bOS') // F4 -> Packages
  await see(/\[2\] Packages/)
  await key('berry.code\r')
  await see(/│.*minimax\/minimax-m3 \[default\] · ↑0 ↓0/)
  const siblingShell = await see(/\[2\] berry\.code · [a-f0-9]{12}/)
  const rightSibling = siblingShell.map(l => l.slice(60)).join('\n')
  assert.doesNotMatch(rightSibling, /Session [a-f0-9]+ · berry\.code/)
  await key('open a terminal and check size\r\x1b[1;3Dkeep my draft')
  const siblingResult = await see(/│.*Agent terminal size: 24 80/)
  assert.match(siblingResult[0]!, /\[1\] berry\.code [^│]*◆\s*│ \[2\] berry\.code · /)
  assert.match(siblingResult.join('\n'), /› keep my draft.*│/)
  await key('\x03')
  await key('\x1b[1;3C') // Alt+Right -> back to Right second chat
  await key('Which agents are installed?\r')
  await see(/│.*Installed agents: berry\.code/)
  await see(/\[2\] berry\.code · Installed agent inventory/)
  await key('/packages\r')
  await see(/\[1\] berry\.code .*│ \[2\] Packages\s+◆/)
  await choosePanel('Chat')
  await see(/\[2\] berry\.code .*◆/)
  await key('/help\r')
  await see(/Berry Shell:/)
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.map(line => line.slice(60)).join('\n'), /Working · \d+:\d{2}/))
  await choosePanel('Installed packages')
  await see(/\[2\] Packages/)
  await see(/berry\.authoring/)
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions/)
  // Re-open the existing multi-turn sibling berry.code session from Sessions:
  // 1) Must show the real model name (not "Shell") under the composer in BOTH panes.
  // 2) Must replay FULL history from turn 1 (not truncated to last 24 events).
  // 3) Replaying a terminal receipt offers the same explicit attachment without opening a pane.
  await key('Installed agent inventory')
  await see(/filter: Installed agent inventory/)
  await key('\r')
  await term.resize!(120, 18)
  const reopened = await see(/│.*minimax\/minimax-m3/)
  assert.match(reopened.map(l => l.slice(0, 58)).join('\n'), /minimax\/minimax-m3/)
  assert.match(reopened[0]!, /\[1\] berry\.code · Terminal size check.*│ \[2\] berry\.code · Installed agent inventory/)
  await key('\x1b[<64;75;8M'.repeat(64))
  await see(/│.*open a terminal and check size/)
  await key('\x1b[1;5F')
  await see(/│.*Installed agents:/)
  await key('\x1b[1;5H') // Ctrl+Home -> scroll to the very top of replayed history
  await see(/│.*open a terminal and check size/)
  const replay = await see(/│.*▸ 2 tool calls · Typed/)
  const replayGroup = replay.findIndex(line => line.slice(60).includes('▸ 2 tool calls · Typed'))
  await click(replay[replayGroup]!.indexOf('▸', 60) + 1, replayGroup + 1)
  const replayedTerminal = await see(/│.*└ Opened terminal · View /)
  assert.match(replayedTerminal[0]!, /\[1\] berry\.code .*│ \[2\] berry\.code /)
  const scrolled = await see(/│.*↓ Jump to latest/)
  const button = scrolled.findIndex(line => line.includes('↓ Jump to latest'))
  await click(scrolled[button]!.indexOf('│') + 4, button + 1)
  await click(scrolled[button]!.indexOf('↓ Jump') + 1, button + 2)
  await key('draft to copy')
  const history = await see(/│.*› draft to copy/)
  const jump = history.findIndex(line => line.includes('↓ Jump to latest'))
  const draft = history.findIndex(line => line.includes('› draft to copy'))
  assert.ok(jump >= 0)
  assert.equal(jump + 2, draft)
  const frame = (await term.read()).screen!
  const jumpBackground = colorAt(frame.styled![jump]!, '↓ Jump', 'background')
  assert.ok(jumpBackground)
  assert.equal(jumpBackground, colorAt(frame.styled![draft]!, 'draft to copy', 'background'))
  const draftCol = history[draft]!.indexOf('draft to copy') + 1
  await drag(draftCol, draft + 1, draftCol + 5)
  await copied('draft')
  await click(history[jump]!.indexOf('↓ Jump') + 1, jump + 1)
  await see(/│.*Installed agents:/)
  assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Jump to latest/)
  await term.resize!(120, 30)
  await key('\x15') // Clear the preserved draft.
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions/)
  await clearFilter('right')
  await key('launched once')
  await see(/filter: launched once/)
  await key('\x1bOR') // F3 inspects the selected sibling
  await see(/\[2\] Inspect/)
  const inspectScreen = await see(/Agent\s+example\.tui-chat/)
  assert.match(inspectScreen.map(l => l.slice(60)).join('\n'), /Status\s+\[WFI\]/)
  assert.match(inspectScreen.map(l => l.slice(60)).join('\n'), /─+\s*Call Tree\s*─+/)
  assert.match(inspectScreen.map(l => l.slice(60)).join('\n'), /─+\s*Messages\s*─+/)
  await key('\x1b')
  await see(/\[2\] Sessions/)
  // Verify F4 Packages -> F7 Deployment History & Atomic Rollback via centered confirmation modal!
  const echoV2Dir = join(root, 'echo-v2')
  await mkdir(echoV2Dir)
  await writeFile(join(echoV2Dir, 'berry.json'), JSON.stringify({name: 'example.echo', main: 'MAIN.mjs#echo'}))
  await writeFile(join(echoV2Dir, 'MAIN.mjs'), 'export function echo(input) { return {message: "V2:" + (input?.name ?? "")} }\n')
  const v2Info = JSON.parse(await cli(['deploy', echoV2Dir, '--json']))
  assert.equal(v2Info.name, 'example.echo')
  await key('\x1bOS') // F4 -> Packages
  await see(/\[2\] Packages/)
  await key('example.echo')
  await see(/filter: example\.echo/)
  await key('\x1b[18~') // F7 -> Deployments & rollback
  await see(/Deploy\s+Digest\s+State/)
  await see(/active/)
  await key('\x1b[B\r') // move down to prior v1 deployment and press Enter -> Rollback modal
  await see(/Rollback "example\.echo"/)
  await key('\x1b[D\r') // Left selects [ Rollback ], Enter confirms
  await see(/Rolled back example\.echo/)
  // Verify SSOT Ins + F8 deployment deletion (active protected, Ins-marked subset deleted via centered modal)!
  await key('\x1b[18~') // reopen F7 -> Deployments (now has 3 entries: active #3, inactive #2, inactive #1)
  await see(/Deploy\s+Digest\s+State/)
  await key('\x1b[19~') // F8 on active deployment #1 -> blocked cleanly
  await see(/Cannot delete the active deployment/)
  const deploymentIds = async (): Promise<number[]> => {
    const page = await controlRequest('/packages/example.echo/deployments') as {items: {id: number}[]}
    return page.items.map(d => d.id)
  }
  const beforeDelete = await deploymentIds()
  assert.ok(beforeDelete.length >= 3)
  // Start on the protected active row. Insert advances past it and marks the next two.
  await key('\x1b[2~\x1b[2~\x1b[2~')
  await see(/2 selected/)
  const deploymentRows = (await term.read()).screen!.styled!
  for (const id of beforeDelete.slice(1, 3)) {
    const label = '#' + id
    assert.equal(colorAt(deploymentRows.find(row => row.includes(label))!, label, 'background'), applied)
  }
  await key('\x1b[H') // leave the cursor on the protected row
  const deploymentQuestion = /Delete 2 selected deployments/
  await cancelDelete(deploymentQuestion)
  assert.deepEqual(await deploymentIds(), beforeDelete)
  await openDelete(deploymentQuestion, '\x1b[3~')
  await key('\x1b[D\r')
  await see(/Deleted 2 of 2/)
  assert.deepEqual(await deploymentIds(), [beforeDelete[0], ...beforeDelete.slice(3)])
  await key('\x1b') // Esc back from Deployments overlay to Packages
  await see(/\[2\] Packages/)
  await clearFilter('right')
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions/)
  await key('\x1b[17~') // F6 stops only that sibling
  await see(/Stopped 1 of 1/)
  assert.equal((await sessions()).find(row => row.title === 'launched once')?.status, 'cancelled')

  // Stop & Delete an active WFI session via F8 centered modal and mouse click on [ Stop & Delete ].
  await clearFilter('right')
  await key('Start chat about cedar')
  await see(/filter: Start chat about cedar/)
  await key('\x1b[19~') // F8
  const activeModal = await see(/\[\s*Stop & Delete\s*\].*\[\s*Cancel\s*\]/)
  const btnRowIdx = activeModal.findIndex(line => line.includes('[ Stop & Delete ]'))
  assert.ok(btnRowIdx >= 0)
  const btnCol = activeModal[btnRowIdx]!.indexOf('[ Stop & Delete ]') + 4
  await click(btnCol, btnRowIdx + 1)
  await see(/Deleted 1 of 1/)
  assert.equal((await sessions()).some(row => row.title === 'Start chat about cedar'), false)
  await clearFilter('right')

  // Runtime settings belong to the terminal. Both panes remain underneath the modal.
  const beforeUnknown = (await sessions()).map(row => row.id).sort()
  await key('\x1b[1;3D/run example.echo\r')
  await see(/Unknown command: \/run/)
  assert.deepEqual((await sessions()).map(row => row.id).sort(), beforeUnknown)
  await key('\x15/time')
  await see(/›\s+\/runtime\s+Runtime settings/)
  await key('\x15/RUN')
  const runMatches = chatColumn(await see(/› \/RUN\b/)).join('\n')
  assert.match(runMatches, /›\s+\/runtime\s+Runtime settings/)
  assert.doesNotMatch(runMatches, /^\s*(?:›\s+)?\/run\b/m)
  await key('\r')
  function dialogSections(lines: string[], title: string, first: RegExp, footer: RegExp, buttons = false) {
    const top = lines.findIndex(line => line.includes('╔'))
    const bottom = lines.findIndex(line => line.includes('╚'))
    assert.ok(top >= 0 && bottom > top)
    const left = lines[top]!.indexOf('╔'), right = lines[top]!.indexOf('╗')
    const inside = lines.slice(top + 1, bottom).map(line => line.slice(left + 1, right).trim())
    assert.equal(inside[0], title)
    assert.equal(inside[1], '')
    assert.match(inside[2]!, first)
    assert.equal(inside.at(buttons ? -4 : -3), '')
    assert.match(inside.at(buttons ? -3 : -2)!, footer)
    assert.equal(inside.at(-1), '')
    return inside
  }
  const runtimeMenu = await see(/Configuration\s+rev 1/)
  assert.match(runtimeMenu.join('\n'), /Berry Cloud \(TBA\)/)
  const home = dialogSections(runtimeMenu, 'Runtime', /^› Configuration\s+rev 1$/, /Enter edit\/view/)
  assert.doesNotMatch(home.join('\n'), /Resource|─|callsPerInput=/)
  assert.ok(home.some(row => row.trim() === 'Providers'))
  const modalTop = runtimeMenu.findIndex(line => line.includes('╔'))
  const parentScreen = (await term.read()).screen!
  assert.equal(colorAt(parentScreen.styled![modalTop]!, '╔', 'background'), system.surface)
  const clickSetting = (label: string) => {
    const row = runtimeMenu.findIndex(line => line.includes(label))
    return click(runtimeMenu[row]!.indexOf(label) + 1, row + 1)
  }
  await clickSetting('Provider')
  await see(/› Provider/)
  await clickSetting('Configuration')
  await see(/› Configuration/)
  await key('\r')
  const form = await see(/Runtime → Configuration/)
  assert.match(form.join('\n'), /\[ Save \]\s+\[ Cancel \]/)
  assert.match(form.join('\n'), /compaction\.background\s+\[ \]\s+\(experimental\)/)
  assert.deepEqual(form.filter(line => line.includes('╔')), [runtimeMenu[modalTop]])
  dialogSections(form, 'Runtime → Configuration', /^› /, /Type to edit/, true)
  const initial = await controlRequest('/config')
  const paths = (obj: Record<string, unknown>, prefix = ''): string[] => Object.entries(obj).flatMap(([name, value]) =>
    value && typeof value === 'object' ? paths(value as Record<string, unknown>, prefix + name + '.') : [prefix + name])
  const fields = paths(initial.config)
  const firstField = fields[0]!
  const focused = await see(new RegExp('›\\s+' + firstField.replaceAll('.', '\\.')))
  const row = focused.findIndex(line => line.includes(firstField))
  assert.equal(colorAt((await term.read()).screen!.styled![row]!, firstField, 'background'), cursorFill)
  const down = (index: number) => '\x1b[B'.repeat(index)
  await key(down(fields.indexOf('callsPerInput')) + '\x15256\x1b')
  await see(/Configuration\s+rev 1/)
  assert.deepEqual(await controlRequest('/config'), initial)
  await key('\r')
  await see(/Runtime → Configuration/)
  await key(down(fields.indexOf('callsPerInput')) + '\x15256')
  await controlRequest('/config', {method: 'PATCH', body: JSON.stringify({expected: initial.revision, config: {callsPerInput: 255}})})
  await key('\t\r')
  await see(/refused to commit/)
  assert.equal((await controlRequest('/config')).config.callsPerInput, 255)
  await key('\x1b')
  await see(/Configuration\s+rev 2/)
  await key('\r')
  await see(/Runtime → Configuration/)
  await key(down(fields.indexOf('callsPerInput')) + '\x15256'
    + down(fields.indexOf('compaction.enabled') - fields.indexOf('callsPerInput')) + ' '
    + down(fields.indexOf('compaction.background') - fields.indexOf('compaction.enabled')) + ' ' + '\t\r')
  await see(/Configuration\s+rev 3/)
  const liveCfg = await controlRequest('/config')
  assert.equal(liveCfg.revision, 3)
  assert.equal(liveCfg.config.compaction.enabled, false)
  assert.equal(liveCfg.config.compaction.background, true)
  assert.equal(liveCfg.config.callsPerInput, 256)
  const revAfterChatEdit = await readChatRevision()
  assert.equal(revAfterChatEdit, revBefore)
  const clearModalFilter = async () => {
    await see(/filter:/)
    await key('\x1b')
    await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Runtime · filter:|Select .* · filter:|Connections · .*filter:/))
  }
  await key('Model (classification)\r')
  await see(/Select classification model/)
  await see(/typesafe\/jev-1.14/)
  await key('\x1b')
  await see(/Runtime · filter:/)
  await clearModalFilter()

  await key('Model (embedding)\r')
  await see(/Select embedding model/)
  await see(/text-embedding-3-small/)
  await key('\x1b') // Esc back to Runtime
  await see(/Runtime · filter:/)
  await clearModalFilter()

  // Model (generation) fetches ALL configured models (not just the single selected default) and switches live.
  await key('Model (generation)\r')
  await see(/Select generation model/)
  await key('openai/gpt-6-luna\r')
  await see(/generation: openai\/gpt-6-luna/)
  const afterDefaultModel = JSON.parse(await cli(['runtime', 'models', '--json']))
  assert.equal(afterDefaultModel.models.find((m: {kind: string}) => m.kind === 'generation')?.model, 'openai/gpt-6-luna')
  await clearModalFilter()

  await key('Provider\r')
  const providerScreen = await see(/Enter manage connections/)
  dialogSections(providerScreen, 'Runtime → Providers', /anthropic\s+Not connected/, /Enter manage connections/)
  const connected = providerScreen.find(line => /openrouter\s+Connected/.test(line))!
  const disconnected = providerScreen.find(line => /anthropic\s+Not connected/.test(line))!
  assert.equal(connected.indexOf('Connected'), disconnected.indexOf('Not connected'))
  await key('anthropic\r')
  const divider = /[─-]{8,}/
  const emptyConnections = dialogSections(await see(/Connections · anthropic/), 'Runtime → Providers → anthropic',
    /Connections · anthropic/, /Not connected/)
  assert.ok(!emptyConnections.some(line => divider.test(line)))
  await key('\r')
  await see(/Runtime → Providers → anthropic → Add API key/)
  const emptyKeyForm = (await term.read()).screen!
  dialogSections(emptyKeyForm.lines, 'Runtime → Providers → anthropic → Add API key', /› Name/, /Get your key|Type to edit/, true)
  assert.match(emptyKeyForm.lines[emptyKeyForm.y]!.slice(0, emptyKeyForm.x), /› Name\s*$/)
  assert.doesNotMatch(emptyKeyForm.ansi, /\x1b\[\?25l$/)
  await key('Work\r\x1b[200~ \tant-shell-\r\nlive-key \x1b[201~')
  await see(/\*{18,}/)
  await key('\r\r')
  const firstKey = await see(/\* Work\s+Active/)
  const workRow = firstKey.findIndex(line => /\* Work\s+Active/.test(line))
  assert.match(firstKey[workRow + 1]!, divider)
  assert.match(firstKey[workRow + 2]!, /Add API key/)
  await key('\x1b[H')
  await see(/› \* Work\s+Active/)
  await key('\x1b[B')
  await see(/› Add API key/)
  await key('\r')
  await see(/Runtime → Providers → anthropic → Add API key/)
  await key('Secondary\rant-shell-backup\r\r')
  const both = await see(/Secondary\s+Saved/)
  assert.equal(both.find(line => /\* Work\s+Active/.test(line))!.indexOf('Active'),
    both.find(line => /Secondary\s+Saved/.test(line))!.indexOf('Saved'))
  await key('Secondary\r')
  await see(/Use this connection/)
  await key('\r')
  const filtered = dialogSections(await see(/› \* Secondary\s+Active/), 'Runtime → Providers → anthropic',
    /Connections · anthropic · filter: Secondary/, /Connected/)
  assert.ok(!filtered.some(line => divider.test(line)))
  await clearModalFilter()
  await see(/Work\s+Saved/)
  for (const name of ['Work', 'Secondary']) {
    await key(name + '\r')
    await see(/Use this connection/)
    await key('Remove connection\r')
    await see(new RegExp('Remove ' + name + ' from this runtime'))
    await key('\x1b[D\r')
    await see(/Connections · anthropic/)
    await clearModalFilter()
  }
  const emptied = dialogSections(await see(/Not connected/), 'Runtime → Providers → anthropic', /Connections · anthropic/, /Not connected/)
  assert.ok(!emptied.some(line => divider.test(line)))
  await key('\x1b')
  await see(/Enter manage connections/)
  await key('\x1b\x1b')
  await see(/Runtime · filter: Provider/)
  await clearModalFilter()
  await key('Model (generation)\r')
  await see(/Select generation model/)
  await key('claude-haiku')
  await see(/No matches/)
  await clearModalFilter()
  await key('\x1b') // Esc back to Runtime
  await see(/Runtime · filter:/)
  await clearModalFilter()
  // Restore the OpenRouter generation model for subsequent steps.
  await controlRequest('/models/default', {method: 'PUT', body: JSON.stringify({kind: 'generation', provider: 'openrouter', model: 'minimax/minimax-m3'})})
  await controlRequest('/secrets/SHELL_TEST_SECRET_B', {method: 'PUT', body: JSON.stringify({value: 'fixture'})})
  await controlRequest('/secrets/SHELL_KEEP', {method: 'PUT', body: JSON.stringify({value: 'fixture'})})
  await key('Set secret\r')
  await see(/Set runtime secret/)
  await key('SHELL_TEST_SECRET\r')
  await see(/Enter masked value/)
  await key('top-secret-xyz')
  await see(/Value:\s+\*{14}/)
  const masked = (await term.read()).screen!
  assert.match(masked.lines[masked.y]!.slice(0, masked.x), /Value:\s+\*{14}$/)
  assert.equal(colorAt(masked.styled![masked.y]!, '*'.repeat(14), 'background'), system.colors['surface.input'])
  await term.resize!(64, 12)
  await t.waitFor(async () => {
    const compact = (await term.read()).screen!
    assert.equal(compact.lines.length, 12)
    assert.match(compact.lines[compact.y]!.slice(0, compact.x), /Value:\s+\*{14}$/)
    assert.match(compact.lines.join('\n'), /Enter masked value/)
  })
  await term.resize!(120, 30)
  await key('\r')
  await see(/Saved secret SHELL_TEST_SECRET/)
  await key('\x1b') // clear filter to see saved secret row
  await see(/Secret\s+SHELL_TEST_SECRET/)
  await key('\x1b[H\x1b[19~')
  await see(/Select a secret row to remove/)
  await key('Secret SHELL_TEST_SECRET')
  await see(/filter: Secret SHELL_TEST_SECRET/)
  await key('\x1b[2~\x1b[2~')
  await see(/2 selected/)
  const secretQuestion = /Remove 2 selected secrets/
  const secretNames = await names('/secrets')
  assert.ok(['SHELL_KEEP', 'SHELL_TEST_SECRET', 'SHELL_TEST_SECRET_B'].every(name => secretNames.includes(name)))
  await cancelDelete(secretQuestion)
  assert.deepEqual(await names('/secrets'), secretNames)
  await openDelete(secretQuestion, '\x1b[3~')
  await key('\x1b[D\r')
  await see(/Removed 2 of 2 secrets/)
  assert.deepEqual(await names('/secrets'), secretNames.filter(name => !name.startsWith('SHELL_TEST_SECRET')))
  await clearModalFilter()
  await key('\x1b')
  await see(/\[1\] berry\.code [^│]*◆.*\[2\] Sessions/)
  assert.equal(await readChatRevision(), revAfterChatEdit, 'Runtime provider and secret panels must not write to the chat journal')
  const chatExport = join(root, 'chat-history.jsonseq')
  await cli(['session', 'export', originalChat.id, chatExport])
  assert.doesNotMatch(await readFile(chatExport, 'utf8'), /top-secret-xyz/)

  // Verify Shell Chat /model + contract-driven /effort + token usage counters + automatic pruning on model switch!
  await see(/\[1\] berry\.code [^│]*◆/)
  await see(/↑\d+(?:\.\d)?[KMB]?\s+↓\d+(?:\.\d)?[KMB]?/)
  await key('/model openai/gpt-6.2-astra\r')
  await see(/openai\/gpt-6\.2-astra/)
  await key('/effort\r')
  await see(/Select reasoning effort/)
  await key('xhigh')
  const highlighted = await see(/›\s+xhigh/)
  assert.doesNotMatch(highlighted.join('\n'), /gpt-6\.2-astra \[xhigh\]/)
  await key('\r')
  await see(/openai\/gpt-6\.2-astra \[xhigh\]/)
  await key('/model minimax/minimax-m3\r')
  await see(/minimax\/minimax-m3 \[default\] · /)
  await key('/effort high\r')
  await see(/Effort unsupported/)
  await key('\t') // Back to Right ([2] Sessions)
  await see(/\[2\] Sessions\s+◆/)

  // A chat on either side protects the other chat when opening a panel.
  await key('Installed agent inventory\r')
  await see(/\[2\] berry\.code · Installed agent inventory\s+◆/)
  await key('\x1b[1;3D/sessions\r')
  await see(/\[1\] Sessions\s+◆.*│ \[2\] berry\.code/)
  await key('\x1b[1;3C')
  await choosePanel('Browse sessions')
  await see(/\[2\] Sessions\s+◆/)
  await key('\x1b')
  await see(/│.*Agent\s+Status/)
  await key('\x1b[1;3D')
  await key('Async background')
  await see(/filter: Async background/)
  await key('\r') // Open Async background echo in Left pane
  await see(/\[1\] example\.echo · Async background echo/)
  await key('\t') // Focus Right ([2] Sessions)
  await see(/\[2\] Sessions\s+◆/)
  await key('Async background')
  await see(/│.*filter: Async background/)
  await key('\x1b[19~') // F8 -> confirm delete modal
  await see(/Delete session /)
  await key('\x1b[D\r') // Left -> [ Delete ], Enter confirms
  await see(/Deleted 1 of 1/)
  await see(/\[1\] Sessions.*│ \[2\] Sessions/) // Left pane auto-closed the deleted session back to [1] Sessions!
  await clearFilter('right')

  // Open Files from a session, then return its source pane to the list before F5.
  await key('\x1b[1;3D')
  await see(/\[1\] Sessions\s+◆/)
  await clearFilter('left')
  await key('Installed agent inventory\r')
  await see(/\[1\] berry\.code · Installed agent inventory\s+◆/)
  await key('/files\r')
  await see(/\[2\] Files · \.\s+◆/)
  await key('\x1b[1;3D')
  await choosePanel('Browse sessions')
  await see(/\[1\] Sessions\s+◆/)
  await key('\x1b[1;3C')
  await key('\x1b[H\x1b[B\x1b[2~\x1b[2~')
  await see(/2 selected/)
  await key('\x1b[15~')
  await see(/\[1\] keep\.txt/)
  await see(/│ Unrelated\s+│/)
  await key('\x1b[1;3D')
  await see(/\[1\] keep\.txt\s+◆/)
  await key('\x1b')
  await see(/\[1\] Sessions/)
  await clearFilter('left')
  await choosePanel('Chat')
  await see(/\[1\] berry\.code [^│]*◆/)
  // A peer can remove a marked package while the confirmation is open.
  await key('/packages\r')
  await see(/\[2\] Packages/)
  await see(/│.*example\.echo/)
  await key('example.')
  await see(/filter: example\./)
  await key('\x1b[2~\x1b[2~')
  await see(/2 selected/)
  await clearFilter('right')
  await see(/│.*berry\.authoring/)
  await key('berry.authoring')
  await see(/filter: berry\.authoring/)
  await key('\x1b[2~')
  await see(/3 selected/)
  const packageQuestion = /Remove 3 selected packages/
  const installed = await names('/packages')
  await cancelDelete(packageQuestion)
  assert.deepEqual(await names('/packages'), installed)
  await openDelete(packageQuestion, '\x1b[3~')
  await controlRequest('/packages/berry.authoring', {method: 'DELETE'})
  await key('\x1b[D\r')
  await see(/Removed 2 of 3/)
  assert.deepEqual(await names('/packages'), installed.filter(name => !['example.echo', 'example.tui-chat', 'berry.authoring'].includes(name)))
  await key('\x1bs')
  await see(/\[2\] Sessions/)

  // 9. Detach with Ctrl+] and reopen the saved layout cleanly.
  const originalId = originalChat.id
  await cli(['session', 'rename', originalId, 'Original operator chat'])
  await key('\x1d') // Ctrl+] closes the workbench
  await term.done
  assert.equal(term.status.exitCode, 0)

  term = await viewer([])
  await see(/\[1\] berry\.code .*│ \[2\] Sessions/)
  await key('\x1b[1;3D')
  await see(/\[1\] berry\.code [^│]*◆/)
  await choosePanel('Browse sessions')
  await key('Original operator chat\r')
  await see(/\[1\] berry\.code · Original operator chat\s+◆/)
  await key('/theme\r')
  await see(/Color theme/)
  await key('Paper\r')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Enter apply · Esc back/))
  await see(/\[1\] berry\.code [^│]*◆/)
  await key('/files\r')
  await see(/\[2\] Files · \.\s+◆/)
  await key('\x1b[1;3Dunsent draft')
  await see(/› unsent draft/)
  await key('\x1b[5~')
  const parkedChat = (await see(/Jump to latest/)).slice(1, 7).map(line => line.slice(0, 55))
  await key('\x1b[1;3C')
  await key('nested\r')
  await see(/sample\.ts/)
  await key('sample')
  await see(/filter: sample/)
  await key('\x1b[2~') // mark sample.ts
  await see(/1 selected/)
  const filesHeader = /\x1b\[([0-9;]*48;2;[0-9;]+)m\[2\] Files/
  const beforeClose = filesHeader.exec((await term.read()).screen!.ansi)
  assert.ok(beforeClose)
  await key('\x1bt')
  await see(/\[2\] Terminal/)
  const assign = process.platform === 'win32' ? 'set' : 'export'
  const expand = (name: string) => process.platform === 'win32' ? '%' + name + '%' : '$' + name
  await key(assign + ' "BERRY_RESUME_PROBE=restored" && echo probe-set\r')
  await see(/│ probe-set\s*$/)
  await key('\x1bz')
  await see(/\[2\] Terminal.* \[ZOOM\]/)
  await key('\x0f')
  await see(/^Terminal.*◆/)
  await key(assign + ' "BERRY_CONSOLE_PROBE=retained" && echo console-set\r')
  await see(/^console-set\s*$/)
  await key('\x1bq') // end the presentation process, then recreate it
  await term.done
  const beforeReopen = (await sessions()).map(row => row.id).sort()
  term = await viewer([])
  await see(/^Terminal.*◆/)
  await key('echo reopened-' + expand('BERRY_CONSOLE_PROBE') + '\r')
  await see(/^reopened-retained\s*$/)
  await key('\x0f')
  const single = await see(/^\[2\] Terminal.* \[ZOOM\]/)
  assert.deepEqual((await sessions()).map(row => row.id).sort(), beforeReopen)
  assert.doesNotMatch(single[0]!, /\[1\]/)
  await see(/^probe-set\s*$/)
  await key('echo ' + expand('BERRY_RESUME_PROBE') + '\r')
  await see(/^restored\s*$/)
  await key('exit 7\r')
  await see(/Terminal view exited/)
  await choosePanel('Workspace files')
  await see(/Files · nested · 1 selected · filter: sample/)
  await key('\x1bz')
  await see(/\[1\] berry\.code .*│ \[2\] Files · nested\s*◆/)
  await see(/› unsent draft/)
  await t.waitFor(async () => assert.deepEqual((await term.read()).screen!.lines.slice(1, 7).map(line => line.slice(0, 55)), parkedChat))
  assert.equal(filesHeader.exec((await term.read()).screen!.ansi)?.[1], beforeClose[1])
  await key('\x1bq')
  await term.done
  assert.equal(term.status.exitCode, 0)

  // The independent CLI picker uses the same applied fill and commits the visible row.
  term = await viewer(['runtime', 'models', 'generation'])
  await see(/› \* minimax\/minimax-m3\s+openrouter/)
  const cliModel = (await term.read()).screen!.styled!.find(row => row.includes('minimax/minimax-m3 ') && row.includes('openrouter'))
  assert.equal(colorAt(cliModel!, 'minimax/minimax-m3', 'background'), applied)
  await key('\r')
  await term.done
  assert.equal(term.status.exitCode, 0)

  // The standalone session manager accepts Escape.
  const manage = ['session', 'manage']
  term = await viewer(manage)
  await see(/berry\.code/)
  await key('\x1b')
  await term.done
  assert.equal(term.status.exitCode, 0)
  await recordCliExit(manage, term.status.exitCode, process.env)

  // A fresh CLI process reopens the same workspace.
  term = await viewer([])
  await see(/\[1\] berry\.code .*│ \[2\] Files · nested\s*◆/)
  await see(/› unsent draft/)
  await see(/Files · nested · 1 selected · filter: sample/)
  await key('\x1b[1;3D\x1b')
  await see(/Choose panel/)
  await key('\x1bq')
  await term.done
  term = await viewer([])
  const restoredPicker = await see(/Choose panel/)
  assert.match(restoredPicker[0]!, /\[1\] berry\.code .*◆.*│ \[2\] Files · nested/)
  await see(/› unsent draft/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Choose panel/))
  await key('\x1b[1;3C')
  await see(/\[2\] Files · nested\s*◆/)
  await key('\x1bq') // Alt+Q exits cleanly
  await term.done
  assert.equal(term.status.exitCode, 0)

  // A package terminal receives the session's grants, even when opened by the operator.
  const restricted = new Berry({url, token})
  try {
    const {call} = await restricted.readSession(originalId, t.signal)
    const admission = await restricted.startSession({binding: call.binding, input: null, persist: true,
      permissions: [call.binding, 'io_read', 'runtime.models.list']}, t.signal, {ports: 'both'})
    const denied = await fetch(url + LocalEndpoint.terminalPath, {signal: t.signal, headers: {
      authorization: 'Bearer ' + admission.connection.token,
      [LocalEndpoint.workspaceHeader]: encodeURIComponent(workspace),
    }})
    await denied.body?.cancel()
    assert.equal(denied.status, 403)
    const panel = sdk.terminalSession({BERRY_RUNTIME_URL: admission.connection.url, BERRY_SERVER_TOKEN: admission.connection.token, BERRY_SESSION_ID: admission.sessionId})
    try {
      assert.ok((await panel.listRuntimeModels(undefined, t.signal)).kinds.includes('classification'))
      await assert.rejects(panel.selectRuntimeModel({kind: 'generation', provider: 'openrouter', model: 'minimax/minimax-m3'}, t.signal), /no grant/)
      await assert.rejects(panel.readRuntimeConfig(t.signal), /no grant/)
    } finally {panel.dispose()}
  } finally {restricted.dispose()}

  const retainedChats = (await sessions()).filter(row => row.persist && row.agent === 'berry.code').map(row => row.id).sort()
  assert.ok(retainedChats.includes(originalId))
  await cli(['runtime', 'stop'])
  const updatedCode = join(root, 'agents', 'code')
  await cp(resolve('agents/code'), updatedCode, {recursive: true})
  await symlink(resolve('packages'), join(root, 'packages'), 'junction')
  await writeFile(join(updatedCode, 'assistant.md'), '\nRevision witness\n', {flag: 'a'})
  await cli(['runtime', 'start', '--workspace', workspace])
  await cli(['deploy', updatedCode])
  term = await viewer([])
  await see(/› unsent draft/)
  await see(/Files · nested · 1 selected · filter: sample/)
  const recovered = await sessions()
  assert.deepEqual(recovered.filter(row => row.title === 'Original operator chat').map(row => row.id), [originalId])
  assert.deepEqual(recovered.filter(row => row.agent === 'berry.code').map(row => row.id).sort(), retainedChats)
  await key('\x1b[1;3D')
  await see(/\[1\] berry\.code · Original operator chat\s+◆/)
  await see(/› unsent draft/)
  await key('\x03')
  await key('\x1b[F')
  await key('Inspect workspace revision\r')
  await see(/Updated assistant with previous context\./)
  await key('\x1b[1;3C')
  await key('\x1bq')
  await term.done
  term = await viewer([])
  await see(/Alt\+Q Quit/)
  await key('\x1bs')
  await see(/\[2\] Sessions/)
  await key('Original operator chat')
  await see(/filter: Original operator chat/)
  await openDelete(/Stop and delete session/)
  await key('\x1b[D\r')
  // Deletion reveals the filtered session list above the surviving chat.
  await see(/Deleted 1 of 1/)
  assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /unsent draft/)
  const remaining = await sessions()
  assert.equal(remaining.some(row => row.id === originalId), false)
  assert.equal(remaining.filter(row => row.agent === 'berry.code').length, retainedChats.length - 1)
  await clearFilter('right')
  await key('\x1b[1;3D')
  await see(/\[1\] Sessions\s+◆/)
  await clearFilter('left')
  await choosePanel('Chat')
  await see(/\[1\] berry\.code · Installed agent inventory/)
  // Runtime settings continue working even after the initial chat is deleted.
  await key('/runtime\r')
  await see(/Model \(generation\)/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Model \(generation\)/))
  // Explicit /new opens a fresh berry.code agent session without restarting Shell.
  const previousHeader = chatColumn((await term.read()).screen!.lines)[0]!
  await key('/new\r')
  const newHeader = chatColumn(await see(/^\[1\] berry\.code · [a-f0-9]{12}/))[0]!
  const opened = /berry\.code · ([a-f0-9]{12})/.exec(newHeader)![1]!
  assert.ok(!previousHeader.includes(opened))
  await see(idleFooter)
  await key('/help\r')
  await see(/Berry Shell:/)
  const added = (await sessions()).filter(row => !remaining.some(prior => prior.id === row.id))
  assert.equal(added.length, 1)
  assert.ok(added[0]!.persist)
  assert.equal(added[0]!.agent, 'berry.code')
  assert.equal(added[0]!.id.replace(/^sha256:/, '').slice(0, 12), opened)
  await key('Inspect workspace revision\r')
  await see(/Updated assistant with fresh context\./)

  await cli(['deploy', resolve('examples/web-apps/html-word-count')])
  await key('Start word counter\r')
  const panel = chatColumn(await see(/http:\/\//)).join('').replace(/\s/g, '')
  const counter = (await sessions()).find(row => row.agent === 'example.html-word-count')!
  assert.ok(panel.includes(JSON.parse(await cli(['session', 'open', counter.id, '--json'])).url))
  await key('/quit\r')
  await term.done
  assert.equal(term.status.exitCode, 0)

  // The same package accepts interactive CLI input without the workbench.
  term = await viewer(['run', 'berry.code'])
  await see(/Enter send/)
  await key('show code and diff\r')
  const response = await see(/const timeout = 30_000;/)
  assert.doesNotMatch(response.join('\n'), /"event":"turn"|Choose panel/)
  await key('\x04')
  await term.done
  assert.equal(term.status.exitCode, 0)
})

test('bare berry starts a local Shell in the current directory and opens Providers without a configured model', {skip: process.platform === 'win32', timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shell-unconfigured-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const env: Record<string, string> = {
    BERRY_CONFIG_DIR: join(root, 'config'),
    BERRY_DATA_DIR: join(root, 'data'),
    BERRY_STATE_DIR: join(root, 'state'),
    BERRY_CACHE_DIR: join(root, 'cache'),
    BERRY_LOG: '',
    HOME: root,
    SHELL: '/bin/sh',
    OPENAI_API_KEY: '',
    OPENROUTER_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    BERRY_MODEL_PROVIDER: '',
    BERRY_MODEL: '',
    NODE_OPTIONS: '--import=' + new URL('./fixtures/web-chat-model.mjs', import.meta.url).href,
  }
  const computer = new LocalComputerResource('shell-unconfigured-test', env, new SystemClock())
  t.after(async () => {
    try {await runCli(['runtime', 'stop'], env, {cwd: root})}
    finally {
      await computer.close()
      await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
    }
  })

  const [command, argv] = cliInvocation(process.env, [])
  const launch = (cwd: string) => computer.start({command, args: argv, cwd, timeout: 45000, bytes: 262144, terminal: {cols: 120, rows: 30}})
  let term = await launch(workspace)
  const see = async (text: RegExp, timeoutMs = 15000) => {
    try {return await terminalLine(term, text, AbortSignal.any([t.signal, AbortSignal.timeout(timeoutMs)]))}
    catch (error) {throw new Error('Expected ' + text + '\n' + (await term.read()).screen!.lines.join('\n'), {cause: error})}
  }
  const key = (text: string) => term.write(text, false, t.signal)

  // Shell opens directly into the Runtime -> Providers modal without blocking in a pre-launch CLI menu.
  const screen = await see(/Connect a provider to start chatting/)
  const text = screen.join('\n')
  assert.match(text, /Runtime → Providers/)
  assert.doesNotMatch(text, /Choose a generation model/)
  assert.match(text, /openai\s+Not connected/)

  // Esc steps back to Runtime menu, and Esc again enters the Shell workbench cleanly.
  await key('\x1b')
  await see(/Model \(generation\)\s+Unconfigured/)
  await key('\x1b')
  await t.waitFor(async () => {
    const lines = (await term.read()).screen!.lines.join('\n')
    assert.match(lines, /\[1\] New chat/)
    assert.match(lines, /No model configured · ↑0 ↓0/)
    assert.doesNotMatch(lines, /Model \(generation\)/)
  })
  await key('draft in first project')
  await see(/› draft in first project/)
  const other = join(root, 'Second project 🌉')
  await mkdir(other)
  const second = await launch(other)
  await terminalLine(second, /Connect a provider to start chatting/, t.signal)
  assert.doesNotMatch((await second.read()).screen!.lines.join('\n'), /draft in first project/)
  await key('\x1bq')
  await term.done
  assert.equal(term.status.exitCode, 0, (await term.read()).screen!.lines.join('\n'))
  await second.stop()
  const stopped = await runCli(['runtime', 'stop'], env, {cwd: root, signal: t.signal})
  assert.equal(stopped.code, 0, stopped.errors)
  term = await launch(workspace)
  await see(/Connect a provider to start chatting/)
  await key('openrouter\r')
  await see(/Connections · openrouter/)
  await key('\r')
  await see(/› Name/)
  await key('Local\rfixture\r\r')
  await see(/Local\s+Active/)
  await key('\x1b')
  await see(/openrouter\s+Connected/)
  await key('\x1b\x1b')
  const settings = await see(/Model \(generation\)\s+\S+/)
  const model = /Model \(generation\)\s+(\S+)/.exec(settings.join('\n'))![1]!
  assert.notEqual(model, 'Unconfigured')
  await key('\x1b')
  await t.waitFor(async () => assert.ok((await term.read()).screen!.lines.some(line => line.includes(model + ' ['))))
  await see(/› draft in first project/)
  const list = await runCli(['session', 'list', '--json'], env, {cwd: workspace, signal: t.signal})
  assert.deepEqual(JSON.parse(list.output).items, [])
  await term.stop()
})

test('formatCompactCount and formatTokenUsage format token counters with K/M/B suffixes', async () => {
  const {formatCompactCount, formatTokenUsage} = await import(new URL('../cli/shell/messages.mjs', import.meta.url).href)
  assert.equal(formatCompactCount(0), '0')
  assert.equal(formatCompactCount(999), '999')
  assert.equal(formatCompactCount(1000), '1K')
  assert.equal(formatCompactCount(1250), '1.3K')
  assert.equal(formatCompactCount(12400), '12.4K')
  assert.equal(formatCompactCount(125400), '125K')
  assert.equal(formatCompactCount(999500), '1M')
  assert.equal(formatCompactCount(1_250_000), '1.3M')
  assert.equal(formatCompactCount(999_500_000), '1B')
  assert.equal(formatCompactCount(2_500_000_000), '2.5B')
  assert.equal(formatTokenUsage({inputTokens: 12400, outputTokens: 1850, cachedTokens: 0, lastInputTokens: 5000}), '↑12.4K ↓1.9K · ctx 5K')
  assert.equal(formatTokenUsage({inputTokens: 12400, outputTokens: 1850, cachedTokens: 9920, lastInputTokens: 5000}), '↑12.4K ↓1.9K · ctx 5K · 80% cached')
  assert.equal(formatTokenUsage(null), '')
})

test('deleting the last agent session leaves Shell with a new draft and full runtime access', {skip: process.platform === 'win32', timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-shell-delete-all-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  await writeFile(join(workspace, 'hello.txt'), 'world')
  const env: Record<string, string> = {
    BERRY_CONFIG_DIR: join(root, 'config'),
    BERRY_DATA_DIR: join(root, 'data'),
    BERRY_STATE_DIR: join(root, 'state'),
    BERRY_CACHE_DIR: join(root, 'cache'),
    BERRY_LOG: '',
    HOME: root,
    SHELL: '/bin/sh',
    BERRY_MODEL_PROVIDER: 'openrouter',
    BERRY_MODEL: 'minimax/minimax-m3',
    OPENROUTER_API_KEY: 'fixture',
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    OPENAI_API_KEY: '',
    NODE_OPTIONS: '--import=' + new URL('./fixtures/web-chat-model.mjs', import.meta.url).href,
  }
  const computer = new LocalComputerResource('shell-delete-all-test', env, new SystemClock())
  t.after(async () => {
    try {await runCli(['runtime', 'stop'], env, {cwd: root})}
    finally {
      await computer.close()
      await rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
    }
  })

  const [command, argv] = cliInvocation(process.env, [])
  const term = await computer.start({command, args: argv, cwd: workspace, timeout: 45000, bytes: 262144, terminal: {cols: 120, rows: 30}})
  const see = async (text: RegExp, timeoutMs = 15000) => {
    try {return await terminalLine(term, text, AbortSignal.any([t.signal, AbortSignal.timeout(timeoutMs)]))}
    catch (error) {throw new Error('Expected ' + text + '\n' + (await term.read()).screen!.lines.join('\n'), {cause: error})}
  }
  const key = (text: string) => term.write(text, false, t.signal)

  await see(/\[1\] New chat/)
  await key('/new\r')
  await see(/\[1\] berry\.code · [a-f0-9]{12}/)
  await key('\t') // focus Right ([2] Sessions)
  await see(/\[2\] Sessions\s+◆/)
  await see(/berry\.code/)
  await key('\x1b[19~') // F8 -> Stop and delete the sole session
  await see(/Stop and delete session/)
  await key('\x1b[D\r') // confirm Stop & Delete
  await see(/\[1\] New chat/)
  await see(/Deleted 1 of 1/)
  const idleFooter = /^minimax\/minimax-m3 \[default\] · ↑0 ↓0 · /
  await see(idleFooter)

  // Verify zero sessions exist in runtime while Shell remains fully operational.
  const listed = JSON.parse((await runCli(['session', 'list', '--json'], env, {cwd: root, signal: t.signal})).output) as {items: unknown[]}
  assert.equal(listed.items.length, 0)

  // Files and Runtime both work cleanly with 0 sessions!
  await key('\x1b[1;3D/files\r')
  await see(/hello\.txt/)
  await key('\x1b')
  await see(/Choose panel/)
  await key('Chat\r')
  // The left pane already says New chat while the right pane is still choosing.
  await see(/\[2\] New chat\s+◆/)
  await key('/runtime\r')
  await see(/Model \(generation\)/)
  await key('\x1b')
  await t.waitFor(async () => assert.doesNotMatch((await term.read()).screen!.lines.join('\n'), /Model \(generation\)/))

  // Typing directly into New chat lazily launches a fresh berry.code agent session!
  await key('/help\r')
  await see(/Berry Shell:/)
  const before = await runCli(['session', 'list', '--json'], env, {cwd: root, signal: t.signal})
  assert.deepEqual(JSON.parse(before.output).items, [])
  await writeFile(join(workspace, 'note.txt'), 'Original project after deletion')
  await key('Read my note\r')
  await see(/Original project after deletion/)

  await see(idleFooter)
  const afterLazy = JSON.parse((await runCli(['session', 'list', '--json'], env, {cwd: root, signal: t.signal})).output) as {items: {id: string; agent?: string}[]}
  assert.equal(afterLazy.items.length, 1)
  assert.equal(afterLazy.items[0]!.agent, 'berry.code')
  await key('/stop ' + afterLazy.items[0]!.id + '\r')
  await see(/Stop requested for/)
  await key('\x1bq')
  await term.done
  assert.equal(term.status.exitCode, 0)
})
