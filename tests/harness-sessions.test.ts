import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {discoverRuntimes, inspectRuntime} from '../adapters/discovery/executables.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {ACPResource} from '../components/acp/resource.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {readACPConfiguration} from '../components/acp/configuration.ts'
import {readTranscript, readTranscriptChunk} from '../machine/ports/transcript.ts'
import {address} from '../machine/memory/value.ts'
import type {Reference} from '../machine/memory/memory.ts'
import type {Tool} from '../machine/control/tool.ts'
import type {Port, Message, Update} from '../machine/ports/port.ts'
import {errorDiagnostic} from '../utils/error.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {Host} from '../composition/host.ts'
import {harnessSessionMachine} from './fixtures/harness-session-machine.ts'
import {readFile as readRetainedFile, fileBytes} from '../machine/files.ts'
import {ACPReports} from '../components/acp/presentation.ts'
import {TranscriptWriter, appendTranscript} from '../components/acp/transcript.ts'
import type {SessionUpdate} from '@agentclientprotocol/sdk'
import {validateInput} from '../machine/control/tool-definition.ts'

const signal = () => AbortSignal.timeout(60000)
function channel(signal: AbortSignal) {
  const events: (Message & Update)[] = []
  const pending = Promise.withResolvers<Message>()
  signal.addEventListener('abort', () => pending.reject(signal.reason), {once: true})
  void pending.promise.catch(() => {})
  const port: Port = {emit: async event => {events.push(event); return events.length}, emitBatch: async values => Promise.all(values.map(port.emit)), receive: () => pending.promise}
  return {events, port}
}
const tool = (binding: ACPResource['sessionsBinding']): Tool => {assert.ok('tool' in binding); return binding.tool}

test('automatic native reader pages retained inventory without a phantom process and recovers from a prelaunch directory refusal', {timeout: 60000}, async t => {
  const f = await fixture(t, 64), resource = f.open(false)
  const source = resource.historySource({get: ref => f.history.value(ref)})
  const first = await source.list(undefined, signal())
  assert.equal(first.items.length, 32); assert.ok(first.cursor)
  const second = await source.list(first.cursor, signal())
  assert.equal(second.items.length, 32); assert.equal(second.complete, true)
  await assert.rejects(source.capture(first.items[0]!.session, signal()))
  const retried = await source.list(undefined, signal())
  assert.equal(retried.items.length, 32, 'A known prelaunch refusal leaves no unknown owner that blocks automatic retry')
  assert.equal((await f.trace()).some(item => ['session/load', 'session/new', 'session/prompt'].includes(item.method)), false)
})

test('foreground original reading cancels and joins only its background native inventory', {timeout: 60000}, async t => {
  const f = await fixture(t), source = f.resource.historySource(f.memory)
  const first = await source.list(undefined, signal())
  await writeFile(join(f.home, 'hold-inventory'), '')
  let refused = false
  const background = source.list(undefined, signal()).catch(() => {refused = true})
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await f.trace()).filter(item => item.method === 'session/list').length === 2) break
    await delay(20)
  }
  assert.equal((await f.trace()).filter(item => item.method === 'session/list').length, 2)
  const result = await tool(f.resource.historyBinding).execute({native: first.items[0]!.session},
    {id: 'foreground-history', signal: signal(), memory: f.memory})
  await background
  assert.equal(refused, true); assert.equal(result.isError, false)
  assert.equal((await f.state.get('history-worker', 'operation')).value, null)
  assert.equal((await f.trace()).some(item => ['session/new', 'session/prompt'].includes(item.method)), false)
})

test('automatic inventory retains one native scan across its pages and survives resource replacement', {timeout: 60000}, async t => {
  const f = await fixture(t, 75), source = f.resource.historySource(f.memory)
  const first = await source.list(undefined, signal())
  assert.equal(first.items.length, 32); assert.ok(first.cursor)
  await f.resource.close()
  const replacement = f.open().historySource(f.memory)
  const second = await replacement.list(first.cursor, signal())
  assert.equal(second.items.length, 32); assert.ok(second.cursor)
  const third = await replacement.list(second.cursor, signal())
  assert.equal(third.items.length, 11); assert.equal(third.complete, true); assert.equal(third.cursor, undefined)
  assert.equal(new Set([...first.items, ...second.items, ...third.items].map(item => item.session.$ref)).size, 75)
  const trace = await f.trace()
  assert.equal(trace.filter(item => item.method === 'initialize').length, 1)
  assert.equal(trace.filter(item => item.method === 'session/list').length, 2)
  assert.equal(trace.some(item => ['session/load', 'session/new', 'session/prompt'].includes(item.method)), false)
})
async function fixture(t: TestContext, count = 2, attachments = true) {
  const root = await mkdtemp(join(tmpdir(), 'berry-native-sessions-')), workspace = join(root, 'workspace'), home = join(root, 'profile'), project = join(root, 'project')
  await Promise.all([mkdir(workspace), mkdir(home), mkdir(project)])
  const script = join(root, 'peer.mjs')
  await writeFile(script, await readFile('tests/fixtures/acp-sessions-peer.mjs'))
  const entries = Array.from({length: count}, (_, index) => ({id: 'native-' + index, cwd: project, title: 'Project ' + index,
    updatedAt: new Date(1700000000000 + index * 1000).toISOString(), messages: [{role: 'user', text: 'Same original question'}, {role: 'assistant', text: 'Same original answer'}]}))
  await writeFile(join(home, 'sessions.json'), JSON.stringify(entries))
  const profiles = [{id: 'controlled-sessions', title: 'Native sessions', commands: {[process.platform]: [basename(process.execPath)]}, args: [script]}]
  const scope = {platform: process.platform, paths: [dirname(process.execPath)], workspace}, discovery = await discoverRuntimes(profiles, scope, signal())
  const runtime = await inspectRuntime(discovery.candidates[0]!, scope, profiles, signal())
  const configuration = readACPConfiguration({runtime, cwd: workspace, home, session: {interaction: true, authentication: true, workspace: true, tools: true, attachments}, timeouts: {setup: 30, work: 30, human: 30}})
  const history = await History.open(new MemoryStore(), () => 'native-sessions'), state = new State(history), files = new Workspace(workspace), clock = new SystemClock()
  const computers: LocalComputerResource[] = [], resources: ACPResource[] = []
  const open = (approved = true, component = 'acp', sessions = true, instance = 'instance:opening') => {
    const computer = new LocalComputerResource('computer', Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && ['PATH', 'SystemRoot', 'TEMP', 'TMP'].includes(key))) as Record<string, string>,
      clock, undefined, undefined, join(root, 'owners'), files, approved ? [project] : [])
    const resource = new ACPResource(component, computer, configuration, workspace, state, undefined, clock, files, history.retain.bind(history),
      {scope: address({profile: home}), sessions, origin: async call => ({instance, execution: 'execution:' + call})})
    computers.push(computer); resources.push(resource); return resource
  }
  const resource = open(), memory = {get: history.value.bind(history)}
  const list = (id = 'list', cursor?: Reference) => tool(resource.sessionsBinding).execute({operation: 'list', ...(cursor ? {cursor} : {})}, {id, signal: signal(), memory})
  const trace = async () => (await readFile(join(home, 'sessions.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  t.after(async () => {for (const item of resources) await item.close(); for (const item of computers) await item.close(); await files.close(); await history.close(); await rm(root, {recursive: true, force: true})})
  return {root, home, project, workspace, entries, state, history, resource, open, memory, list, trace}
}
type Page = {items: {session: Reference; cwd: string}[]; cursor?: Reference; complete: boolean; supported: boolean}

test('native history captures are inert, scoped, bounded and readable after resource replacement', async t => {
  const f = await fixture(t), page = (await f.list()).content as Page, native = page.items[0]!.session
  const result = await tool(f.resource.historyBinding).execute({native}, {id: 'capture-history', signal: signal(), memory: f.memory})
  assert.equal(result.isError, false)
  const captured = result.content as {transcript: Reference; coverage: string}
  assert.equal(captured.coverage, 'complete')
  const manifest = readTranscript(await f.memory.get(captured.transcript.$ref))
  const chunk = manifest.chunks[0]!
  await f.resource.close()
  const replacement = f.open(), reader = tool(replacement.historyBinding)
  const original = await reader.execute({native, transcript: captured.transcript, read: {value: chunk, path: [1, 'text'], limit: 8}}, {id: 'page-history', signal: signal(), memory: f.memory})
  assert.equal(original.isError, false); assert.equal((original.content as {text: string}).text, 'Same ori')
  const secret = {$ref: await f.history.retain('Unrelated private value')}
  await assert.rejects(reader.execute({native, transcript: captured.transcript, read: {value: secret}}, {id: 'wrong-value', signal: signal(), memory: f.memory}), /outside this original/)
  const forged = {$ref: await f.history.retain({...manifest, chunks: [secret]})}
  await assert.rejects(reader.execute({native, transcript: forged, read: {value: secret}}, {id: 'forged-capture', signal: signal(), memory: f.memory}), /not captured by this source/)
  await assert.rejects(reader.execute({native: page.items[1]!.session, transcript: captured.transcript, read: {value: chunk}}, {id: 'wrong-session', signal: signal(), memory: f.memory}), /not captured by this source/)
  assert.equal(f.state.keys('sessions').length, 0, 'Capture creates no native conversation association')
  const trace = await f.trace()
  assert.equal(trace.filter(item => item.method === 'session/load').length, 1)
  assert.equal(trace.some(item => ['session/new', 'session/resume', 'session/prompt'].includes(item.method)), false)
  assert.ok(trace.filter(item => item.method === 'initialize').every(item => JSON.stringify(item.params.clientCapabilities) === '{}'))
  await writeFile(join(f.home, 'resume-only'), '')
  const unsupported = await reader.execute({native}, {id: 'unsupported-history', signal: signal(), memory: f.memory})
  assert.equal((unsupported.content as {coverage: string}).coverage, 'unavailable')
})

test('independent history capture preserves Unicode boundaries and partial replay evidence', async t => {
  const f = await fixture(t), text = 'A'.repeat(16383) + '🫐' + 'B'.repeat(40000)
  f.entries[0]!.messages = Array.from({length: 6}, (_, i) => ({role: 'assistant', text: i === 0 ? text : 'original-' + i}))
  await writeFile(join(f.home, 'sessions.json'), JSON.stringify(f.entries))
  const native = ((await f.list()).content as Page).items[0]!.session
  const read = async (id: string) => {
    const result = await tool(f.resource.historyBinding).execute({native}, {id, signal: signal(), memory: f.memory})
    const transcript = readTranscript(await f.memory.get((result.content as {transcript: Reference}).transcript.$ref))
    const entries = (await Promise.all(transcript.chunks.map(chunk => f.memory.get(chunk.$ref).then(readTranscriptChunk)))).flat()
    assert.ok(entries.every(entry => entry.text.isWellFormed()))
    return {transcript, text: entries.map(entry => entry.text).join('')}
  }
  const complete = await read('unicode-history')
  assert.equal(complete.transcript.coverage, 'complete'); assert.equal(complete.text, text + 'original-1original-2original-3original-4original-5')
  await writeFile(join(f.home, 'lose-load'), '')
  const partial = await read('partial-history')
  assert.equal(partial.transcript.coverage, 'partial'); assert.ok(partial.text.startsWith(text)); assert.ok(!partial.text.endsWith('original-5'))
})

test('native replay chunks preserve Unicode without optional message identifiers', async t => {
  const history = await History.open(new MemoryStore(), () => 'unicode-replay')
  t.after(() => history.close())
  const writer = new TranscriptWriter(history.retain.bind(history), {source: 'any-peer'}, 'unicode-capture', '/workspace')
  const text = 'x'.repeat(16383) + '🍓tail'
  await appendTranscript(writer, {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}})
  const manifest = readTranscript(await history.value((await writer.finish('complete')).$ref))
  const entries = (await Promise.all(manifest.chunks.map(chunk => history.value(chunk.$ref).then(readTranscriptChunk)))).flat()
  assert.equal(entries.length, 2); assert.equal(entries.map(entry => entry.text).join(''), text)
  assert.equal(entries[1]!.text, '🍓tail')
  assert.ok(entries.every(entry => Buffer.from(entry.text, 'utf8').toString('utf8') === entry.text))
})

test('live and imported native activity reduce the same partial patches and retain original evidence', async t => {
  const history = await History.open(new MemoryStore(), () => 'activity-projection')
  t.after(() => history.close())
  const writer = new TranscriptWriter(history.retain.bind(history), {source: 'any-ACP-peer'}, 'same-prefix', '/workspace')
  const live = new ACPReports('same-prefix', 4, '/workspace')
  const updates: SessionUpdate[] = [
    {sessionUpdate: 'tool_call', toolCallId: 'opaque', title: 'Inspect project', status: 'in_progress',
      content: [{type: 'content', content: {type: 'text', text: 'Original output'}}], rawInput: {privateObservation: 'retained'}},
    {sessionUpdate: 'tool_call_update', toolCallId: 'opaque', title: null, content: null, status: 'completed'},
    {sessionUpdate: 'tool_call_update', toolCallId: 'opaque', content: []},
    {sessionUpdate: 'plan', entries: [{content: 'Inspect project', priority: 'medium', status: 'completed'}]},
  ]
  const reports = []
  for (const update of updates) {reports.push(live.update(update)); await appendTranscript(writer, update)}
  const manifest = readTranscript(await history.value((await writer.finish('complete')).$ref))
  const imported = (await Promise.all(manifest.chunks.map(chunk => history.value(chunk.$ref).then(readTranscriptChunk)))).flat()
  assert.deepEqual(imported.map(entry => entry.report), reports)
  assert.equal(reports[1]!.title, 'Inspect project'); assert.equal(reports[1]!.text, 'Original output')
  assert.equal(reports[1]!.status, 'completed'); assert.equal(reports[2]!.text, '')
  assert.deepEqual((await Promise.all(manifest.updates!.map(chunk => history.value(chunk.$ref)))).flat(), updates)
})

test('native discovery pages preserve every reference and never create/load/prompt a session or advertise callbacks', async t => {
  const f = await fixture(t, 75), items: Page['items'] = []
  let cursor: Reference | undefined, page: Page, index = 0
  do {page = (await f.list('list-' + index++, cursor)).content as Page; assert.ok(page.items.length <= 32); items.push(...page.items); cursor = page.cursor} while (cursor)
  assert.equal(items.length, 75); assert.equal(new Set(items.map(item => item.session.$ref)).size, 75); assert.equal(page.complete, true)
  const trace = await f.trace()
  assert.equal(trace.filter(item => item.method === 'session/list').length, 2)
  assert.equal(trace.filter(item => item.method === 'initialize').length, 1, 'Opaque cursors stay on the original connection')
  assert.equal(trace.some(item => ['session/new', 'session/load', 'session/resume', 'session/prompt'].includes(item.method)), false)
  assert.ok(trace.filter(item => item.method === 'initialize').every(item => JSON.stringify(item.params.clientCapabilities) === '{}'))
  const second = (await f.list('again')).content as Page
  assert.equal(second.items[0]!.session.$ref, items[0]!.session.$ref)
  await writeFile(join(f.home, 'no-list'), '')
  const unsupported = (await f.list('unsupported')).content as Page
  assert.equal(unsupported.supported, false); assert.equal(unsupported.complete, false)
})

test('a discovery cursor cannot restart a lost connection or retire another active scan', async t => {
  const f = await fixture(t, 75), first = (await f.list()).content as Page
  assert.ok(first.cursor)
  const second = (await f.list('replacement')).content as Page
  const before = await f.trace()
  await assert.rejects(f.list('expired', first.cursor), /cursor expired/)
  assert.equal((await f.trace()).length, before.length, 'Expiry never relaunches a native process')
  assert.equal(((await f.list('valid', second.cursor)).content as Page).items.length, 32)
  await f.resource.close()
  const reopened = f.open()
  await assert.rejects(tool(reopened.sessionsBinding).execute({operation: 'list', cursor: second.cursor},
    {id: 'after-restart', signal: signal(), memory: f.memory}), /cursor expired/)
  assert.equal((await f.trace()).filter(item => item.method === 'process').length, 2)
})

test('another caller cannot prompt an opened conversation; known refusal leaves its original owner usable', async t => {
  const f = await fixture(t), original = ((await f.list()).content as Page).items[0]!.session, end = signal()
  await tool(f.resource.sessionBinding).execute({operation: 'open', native: original, tools: []},
    {id: 'original-owner', signal: end, port: channel(end).port, memory: f.memory})
  const state = await f.state.get('sessions', 'original-owner'), foreign = f.open(true, 'acp', true, 'another-instance')
  const refused = await tool(foreign.binding).execute({text: 'Do not dispatch', session: 'original-owner'},
    {id: 'foreign-prompt', signal: end, port: channel(end).port})
  assert.equal(refused.isError, true)
  assert.equal((refused.content as any).error.type, 'acp_continuation_refused')
  assert.deepEqual(await f.state.get('sessions', 'original-owner'), state)
  assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false)
  const continued = await tool(f.resource.sessionBinding).execute({operation: 'prompt', session: 'original-owner', content: 'Continue through the owner', tools: []},
    {id: 'proper-input', signal: end, port: channel(end).port})
  assert.equal(continued.isError, false)
  assert.equal((await f.trace()).filter(item => item.method === 'session/prompt').length, 1)
})

test('selected native conversation loads inert history and continues the original cwd/context across a closed resource', async t => {
  const f = await fixture(t), page = (await f.list()).content as Page, original = page.items[0]!.session, end = signal(), port = channel(end)
  const opened = await tool(f.resource.sessionBinding).execute({operation: 'open', native: original, tools: []}, {id: 'opening', signal: end, port: port.port, memory: f.memory})
  assert.equal(opened.isError, false)
  const publication = port.events.find(event => (event.content as {type: string}).type === 'conversation.history')!.content as {transcript: Reference}
  const transcript = readTranscript(await f.memory.get(publication.transcript.$ref))
  assert.equal(transcript.coverage, 'complete')
  const entries = (await Promise.all(transcript.chunks.map(chunk => f.memory.get(chunk.$ref).then(readTranscriptChunk)))).flat()
  assert.deepEqual(entries.map(entry => [entry.role, entry.text]), [['user', 'Same original question'], ['assistant', 'Same original answer']])
  assert.equal((await f.trace()).some(item => ['session/new', 'session/prompt'].includes(item.method)), false)
  const resolved = await tool(f.resource.sessionsBinding).execute({operation: 'resolve', native: original}, {id: 'resolve', signal: end, memory: f.memory})
  assert.equal((resolved.content as {instance: string}).instance, 'instance:opening')
  await f.resource.close()
  const next = f.open(), resumed = await tool(next.sessionBinding).execute({operation: 'prompt', session: 'opening', content: 'Next task', tools: []}, {id: 'next', signal: end, port: channel(end).port})
  assert.match((resumed.content as {text: string}).text, /after 2 retained messages: Next task/)
  assert.ok((await f.trace()).filter(item => item.method === 'session/load' || item.method === 'session/resume').every(item => item.params.cwd === f.project && item.params.sessionId === 'native-0'))
  assert.equal((await f.trace()).some(item => item.method === 'session/new'), false)
})

test('native history loading is independent of the attachment capability', async t => {
  const f = await fixture(t, 2, false), native = ((await f.list()).content as Page).items[0]!.session, end = signal(), port = channel(end)
  validateInput(tool(f.resource.sessionBinding).definition, {operation: 'open', native, tools: []})
  const opened = await tool(f.resource.sessionBinding).execute({operation: 'open', native, tools: []},
    {id: 'without-attachments', signal: end, port: port.port, memory: f.memory})
  assert.equal(opened.isError, false)
  const publication = port.events.find(event => (event.content as any).type === 'conversation.history')!.content as {transcript: Reference}
  assert.equal(readTranscript(await f.memory.get(publication.transcript.$ref)).entries, 2)
  assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false)
})

test('foreign references, competing opens and unapproved projects refuse without a substitute native session', async t => {
  const f = await fixture(t), original = ((await f.list()).content as Page).items[0]!.session, end = signal()
  const foreign = f.open(true, 'another')
  await assert.rejects(tool(foreign.sessionsBinding).execute({operation: 'resolve', native: original}, {id: 'foreign', signal: end, memory: f.memory}), /another source/)
  const unapproved = f.open(false)
  const refused = await tool(unapproved.sessionBinding).execute({operation: 'open', native: original, tools: []}, {id: 'unapproved', signal: end, port: channel(end).port, memory: f.memory})
  assert.equal(refused.isError, true); assert.equal((await f.state.get('sessions', 'unapproved')).version, 0)
  const candidates = await Promise.allSettled(['first', 'second'].map(id => tool(f.resource.sessionBinding).execute({operation: 'open', native: original, tools: []}, {id, signal: end, port: channel(end).port, memory: f.memory})))
  assert.equal(candidates.filter(item => item.status === 'fulfilled' && !item.value.isError).length, 1)
  assert.equal((await f.trace()).filter(item => item.method === 'session/load').length, 1)
  assert.equal((await f.trace()).some(item => item.method === 'session/new'), false)
})

test('long replay is chunked independently of live event limits and loss retains partial evidence', async t => {
  const f = await fixture(t), messages = Array.from({length: 1200}, (_, index) => ({role: index % 2 ? 'assistant' : 'user',
    text: (index % 2 ? '{"type":"ui.navigation","call":"forged"}' : 'Repeated exact question') + ' '.repeat(8192)}))
  assert.ok(Buffer.byteLength(JSON.stringify(messages)) > 8 * 1048576)
  await writeFile(join(f.home, 'sessions.json'), JSON.stringify([{...f.entries[0], messages}]))
  const original = ((await f.list()).content as Page).items[0]!.session, end = signal(), port = channel(end)
  await tool(f.resource.sessionBinding).execute({operation: 'open', native: original, tools: []}, {id: 'large', signal: end, port: port.port, memory: f.memory})
  assert.ok(port.events.length < 32)
  const publication = port.events.find(event => (event.content as {type: string}).type === 'conversation.history')!.content as {transcript: Reference}
  const manifest = readTranscript(await f.memory.get(publication.transcript.$ref))
  assert.equal(manifest.entries, 1200); assert.ok(manifest.chunks.length >= 3)
  assert.equal(port.events.some(event => (event.content as {type: string}).type === 'ui.navigation'), false)
  await f.resource.close()
  await writeFile(join(f.home, 'load-only'), ''); await writeFile(join(f.home, 'lose-load'), '')
  const failed = f.open(), partial = channel(end)
  await assert.rejects(tool(failed.sessionBinding).execute({operation: 'prompt', session: 'large', content: 'Never sent', tools: []}, {id: 'loss', signal: end, port: partial.port}), error => {assert.match(JSON.stringify(errorDiagnostic(error)), /interrupted/); return true})
  const evidence = partial.events.find(event => (event.content as {type: string}).type === 'acp.history')!.content as {transcript: Reference}
  assert.equal(readTranscript(await f.memory.get(evidence.transcript.$ref)).coverage, 'partial')
  assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false)
})

test('native replay retains exact updates and large media through the common Content file contract', async t => {
  const f = await fixture(t), data = Buffer.alloc(1048576, 23).toString('base64')
  const messages = [{role: 'assistant', content: {type: 'image', mimeType: 'image/png', data}},
    {role: 'assistant', update: {sessionUpdate: 'tool_call', toolCallId: 'reported-only', title: 'Native operation', status: 'completed',
      rawOutput: {original: 'preserve this exact result'}, _meta: {supplier: 'independent'}}}]
  await writeFile(join(f.home, 'sessions.json'), JSON.stringify([{...f.entries[0], messages}]))
  const native = ((await f.list()).content as Page).items[0]!.session, end = signal(), port = channel(end)
  await tool(f.resource.sessionBinding).execute({operation: 'open', native, tools: []}, {id: 'media-history', signal: end, port: port.port, memory: f.memory})
  const publication = port.events.find(event => (event.content as any).type === 'conversation.history')!.content as {transcript: Reference}
  const manifest = readTranscript(await f.memory.get(publication.transcript.$ref))
  const entries = (await Promise.all(manifest.chunks.map(chunk => f.memory.get(chunk.$ref).then(readTranscriptChunk)))).flat()
  const part = entries[0]!.content!.parts[0]!
  assert.ok('file' in part)
  const file = readRetainedFile(await f.memory.get(part.file.$ref))
  assert.equal(file.mediaType, 'image/png'); assert.equal(file.bytes, 1048576)
  assert.equal(Buffer.concat(await Array.fromAsync(fileBytes(f.memory, file))).toString('base64'), data)
  const updates = (await Promise.all(manifest.updates!.map(chunk => f.memory.get(chunk.$ref)))).flat()
  assert.deepEqual(updates, [{sessionUpdate: 'agent_message_chunk', messageId: '0', content: messages[0]!.content}, messages[1]!.update])
  assert.equal(port.events.some(event => (event.content as any).type === 'ui.navigation'), false)
  assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false)
})

test('authored Home routines discover, open and present one exact original native session through real component provenance', async t => {
  const f = await harnessSessionMachine(), host = new Host(f.machine, {token: 'controlled-session-token-'.repeat(2), entry: f.entry, executionId: f.id, limits: f.limits}, f.clock, [f.ui.resource])
  t.after(async () => {await host.close(); await f.close()})
  await host.listen()
  const wait = async (ready: () => boolean | Promise<boolean>) => {
    const end = Date.now() + 45000
    while (!await ready()) {assert.ok(Date.now() < end, JSON.stringify(f.machine.executions.map(item => ({id: item.id, outcome: item.outcome})))); await delay(20)}
  }
  await f.machine.send(f.id, {id: 'list-user', content: 'List recent'})
  await wait(() => f.requests.length === 2 && f.machine.inspect(f.id).status === 'idle')
  assert.equal((await f.trace()).some(item => item.method === 'session/new'), false)
  await f.machine.send(f.id, {id: 'open-user', content: 'Open the selected one'})
  await wait(() => f.openings.length === 1)
  const opened = f.openings[0] as {instance: string; presentation: {published: boolean}}
  assert.equal(opened.presentation.published, true)
  await wait(async () => (await f.machine.read(opened.instance)).records.some(item => item.direction === 'output' && (item.content as any)?.type === 'conversation.history'))
  const presentation = f.machine.executions.flatMap(item => item.calls).find(item => item.target?.id === 'machine.instance.present')!
  const output = (await f.machine.read(presentation.id)).records.find(item => item.direction === 'output')!.content as any
  assert.equal(output.trigger.instance, f.id); assert.equal(output.trigger.message, 'open-user'); assert.equal(output.destination.id, opened.instance)
  await f.machine.send(f.id, {id: 'reopen-user', content: 'Open the selected one again'})
  await wait(() => f.openings.length === 2)
  assert.equal((f.openings[1] as any).instance, opened.instance)
  assert.equal((await f.trace()).filter(item => item.method === 'session/load').length, 1)
  assert.equal((await f.trace()).some(item => ['session/new', 'session/prompt'].includes(item.method)), false)
  await f.machine.send(opened.instance, {id: 'continue-native', content: 'Keep working'})
  await wait(async () => (await f.machine.read(opened.instance)).records.some(item => JSON.stringify(item.content).includes('after 3 retained messages: Keep working')))
  const prompts = (await f.trace()).filter(item => item.method === 'session/prompt')
  assert.equal(prompts.length, 1); assert.equal(prompts[0].params.sessionId, 'outside-berry')
})

test('Home continuation delivers the task to the selected instance and its original native session once', async t => {
  const f = await harnessSessionMachine()
  const host = new Host(f.machine, {token: 'controlled-session-token-'.repeat(2), entry: f.entry, executionId: f.id, limits: f.limits}, f.clock, [f.ui.resource])
  t.after(async () => {await host.close(); await f.close()})
  await host.listen()
  const wait = async (ready: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 45000
    while (!await ready()) {assert.ok(Date.now() < deadline, JSON.stringify({requests: f.requests.length,
      executions: f.machine.executions.map(execution => ({id: execution.id, outcome: execution.outcome,
        calls: execution.calls.map(call => ({name: call.target?.definition.name, outcome: call.outcome}))}))})); await delay(20)}
  }
  await f.machine.send(f.id, {id: 'list-user', content: 'List recent'})
  await wait(() => f.requests.length === 2 && f.machine.inspect(f.id).status === 'idle')
  await f.machine.send(f.id, {id: 'continue-user', content: 'Continue selected'})
  await wait(() => f.openings.length === 1)
  const opened = f.openings[0] as {instance: string; delivery: {accepted: boolean; messageId: string}}
  assert.equal(opened.delivery.accepted, true)
  await wait(async () => (await f.trace()).some(item => item.method === 'session/prompt'))
  await wait(() => f.machine.inspect(opened.instance).status === 'idle')
  const input = (await f.machine.read(opened.instance)).records.find(item => item.id === opened.delivery.messageId)
  assert.equal(input?.content, 'Finish the original task')
  const prompts = (await f.trace()).filter(item => item.method === 'session/prompt')
  assert.equal(prompts.length, 1); assert.equal(prompts[0].params.sessionId, 'outside-berry')
  assert.equal((await f.trace()).some(item => item.method === 'session/new'), false)
})

test('reviewed fresh source continuation resumes its original native session without prompting with handoff metadata', async t => {
  const f = await harnessSessionMachine()
  const host = new Host(f.machine, {token: 'controlled-session-token-'.repeat(2), entry: f.entry, executionId: f.id, limits: f.limits}, f.clock, [f.ui.resource])
  t.after(async () => {await host.close(); await f.close()})
  await host.listen()
  const wait = async (ready: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 45000
    while (!await ready()) {assert.ok(Date.now() < deadline); await delay(20)}
  }
  await f.machine.send(f.id, {id: 'list', content: 'List recent'})
  await wait(() => f.requests.length === 2 && f.machine.inspect(f.id).status === 'idle')
  await f.machine.send(f.id, {id: 'open', content: 'Open the selected one'})
  await wait(() => f.openings.length === 1)
  const instance = (f.openings[0] as {instance: string}).instance
  await wait(() => f.machine.inspect(instance).status === 'idle')
  const call = f.machine.executions.find(execution => execution.id === instance)!.calls.find(call => call.target?.id === 'acp.session')!
  const input = {resume: {session: call.id}}
  const reviewed = f.agents.reviewContinuation(instance, instance, f.harness, true, input)
  const updated = await f.agents.updateContinuation(instance, instance, f.harness, reviewed.review, true, input)
  assert.equal((await f.trace()).some(item => item.method === 'session/prompt'), false)
  await f.machine.send(updated, {id: 'after-update', content: 'Only this new user message'})
  await wait(async () => (await f.trace()).some(item => item.method === 'session/prompt')
    && f.machine.inspect(updated).status === 'idle' && f.machine.inspect(updated).waitingInput)
  const trace = await f.trace(), prompts = trace.filter(item => item.method === 'session/prompt')
  assert.equal(trace.some(item => item.method === 'session/new'), false)
  assert.equal(prompts.length, 1)
  assert.deepEqual(prompts[0].params.prompt, [{type: 'text', text: 'Only this new user message'}])
  assert.equal(f.machine.queries.first(updated), instance)
  const continued = f.machine.executions.find(execution => execution.id === updated)!.calls.filter(call => call.target?.id === 'acp.session')
  assert.equal(continued.length, 2)
  assert.equal((await f.machine.value(continued[0]!.args!) as any).operation, 'inspect')
})

test('resume-only sessions expose unavailable history; after an unknown prompt the same native session resumes without a new session or a repeated prompt', async t => {
  const f = await fixture(t), native = ((await f.list()).content as Page).items[0]!.session, end = signal()
  await writeFile(join(f.home, 'resume-only'), '')
  const port = channel(end)
  await tool(f.resource.sessionBinding).execute({operation: 'open', native, tools: []}, {id: 'resume-open', signal: end, memory: f.memory, port: port.port})
  const publication = port.events.find(event => (event.content as any).type === 'conversation.history')!.content as {transcript: Reference}
  assert.equal(readTranscript(await f.memory.get(publication.transcript.$ref)).coverage, 'unavailable')
  await assert.rejects(tool(f.resource.sessionBinding).execute({operation: 'prompt', session: 'resume-open', content: 'lose outcome', tools: []},
    {id: 'unknown-prompt', signal: end, port: channel(end).port}))
  await f.resource.close()
  const next = f.open()
  const resumed = await tool(next.sessionBinding).execute({operation: 'prompt', session: 'resume-open', content: 'After the unknown turn', tools: []},
    {id: 'after-unknown', signal: end, port: channel(end).port})
  assert.equal(resumed.isError, false, JSON.stringify(resumed.content))
  const trace = await f.trace()
  assert.equal(trace.filter(item => item.method === 'session/prompt').length, 2, 'Only the new explicit prompt follows the lost one')
  assert.equal(trace.some(item => item.method === 'session/new'), false)
  const resolved = await tool(next.sessionsBinding).execute({operation: 'resolve', native}, {id: 'read-unknown', signal: end, memory: f.memory})
  assert.equal((resolved.content as any).pending, false); assert.equal((resolved.content as any).session, 'resume-open')
})

test('load-only replay retains one unchanged snapshot and pre-discovery associations resolve through original call provenance', async t => {
  const f = await fixture(t), end = signal()
  f.entries[0]!.cwd = f.workspace
  await writeFile(join(f.home, 'sessions.json'), JSON.stringify(f.entries))
  await writeFile(join(f.home, 'load-only'), '')
  const native = ((await f.list()).content as Page).items[0]!.session
  await f.state.set('sessions', 'historical-call', 0, {implementation: f.resource.sessionBinding.version, native: 'native-0', pending: null, owner: 'historical-call', processes: []})
  const resolved = await tool(f.resource.sessionsBinding).execute({operation: 'resolve', native}, {id: 'old-lookup', signal: end, memory: f.memory})
  assert.equal((resolved.content as any).session, 'historical-call'); assert.equal((resolved.content as any).instance, 'instance:opening')
  assert.equal((await tool(f.resource.sessionBinding).execute({operation: 'open', native, tools: []}, {id: 'duplicate-old', signal: end, memory: f.memory, port: channel(end).port})).isError, true)
  const observed = await tool(f.resource.sessionBinding).execute({operation: 'inspect', session: 'historical-call', tools: []}, {id: 'old-inspect', signal: end, port: channel(end).port})
  assert.equal(observed.isError, false)
  assert.equal((await f.trace()).some(item => item.method === 'session/new'), false)
  // A different native conversation is imported normally. Repeated load-only
  // restores retain exact evidence but do not duplicate its unchanged UI row.
  const second = ((await f.list('next-list')).content as Page).items[1]!.session
  await tool(f.resource.sessionBinding).execute({operation: 'open', native: second, tools: []}, {id: 'imported', signal: end, memory: f.memory, port: channel(end).port})
  await f.resource.close()
  const next = f.open(), replay = channel(end)
  await tool(next.sessionBinding).execute({operation: 'inspect', session: 'imported', tools: []}, {id: 'import-inspect', signal: end, port: replay.port})
  assert.equal(replay.events.some(event => (event.content as any).type === 'conversation.history'), false)
  assert.equal(replay.events.some(event => (event.content as any).type === 'acp.history'), true)
  await next.close()
  f.entries[1]!.messages.push({role: 'assistant', text: 'A later native observation already represented by Berry'})
  await writeFile(join(f.home, 'sessions.json'), JSON.stringify(f.entries))
  const changed = f.open(), later = channel(end)
  await tool(changed.sessionBinding).execute({operation: 'inspect', session: 'imported', tools: []}, {id: 'changed-import-inspect', signal: end, port: later.port})
  assert.equal(later.events.some(event => (event.content as any).type === 'conversation.history'), false, 'Later load-only snapshots never duplicate the opening history')
  const gap = later.events.find(event => (event.content as any).type === 'activity.report')!.content as any
  assert.equal(gap.status, 'unknown'); assert.match(gap.text, /original imported snapshot/)
  assert.match(gap.text, /outside Berry/)
})


test('retained ACP release keeps its original conversation contract until an explicit component update', async t => {
  const f = await fixture(t), old = f.open(true, 'acp', false)
  const definition = tool(old.sessionBinding).definition
  assert.deepEqual(definition.input!.oneOf!.map(schema => schema.properties!.operation!.const), ['inspect', 'prompt', 'configure'])
  assert.equal(tool(f.resource.sessionBinding).definition.input!.oneOf![0]!.properties!.operation!.const, 'open')
  assert.equal((await f.trace()).length, 0)
})
