import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Machine} from '../machine/machine.ts'
import {State} from '../machine/history/state.ts'
import {HistorySearch} from '../machine/history-search.ts'
import {historySourceKey} from '../machine/history-projection.ts'
import type {HistorySource} from '../machine/history-source.ts'
import {reference} from '../machine/memory/reference.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {setup, limits, TestClock} from './helpers.ts'
import {TranscriptWriter, appendTranscript} from '../components/acp/transcript.ts'

const source: Binding = {id: 'conversation', version: '1', definition: {name: 'conversation', description: 'Original conversation'},
  port: {input: true, output: true, limits: {messages: 256, bytes: 4 * 1048576, pending: 128}},
  step: ({state}) => ({state, consume: [], calls: [], wait: true})}
const permitted = async (source: {history: Record<string, Json>}) => source.history
const signal = () => AbortSignal.timeout(10000)
async function fixture(store = new MemoryStore(), sources: () => readonly HistorySource[] = () => [],
  options: Readonly<{cacheBytes?: number; cacheEntries?: number}> = {}) {
  const clock = new TestClock(), f = await setup([source], store, clock)
  const machine = new Machine(f.control, undefined, new State(f.history)), search = new HistorySearch(machine, clock, sources, options)
  return {...f, machine, search, close: async () => {await search.close(); await machine.close()}}
}
async function eventually(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {if (await check()) return; await delay(5)}
  assert.fail('Automatic background work did not settle')
}
async function capture(machine: Machine, text: string) {
  const chunk = reference(await machine.retain([{ordinal: 0, role: 'assistant', text}]))
  return reference(await machine.retain({type: 'conversation.transcript', version: 1, source: 'native', capture: text,
    coverage: 'complete', entries: 1, chunks: [chunk]}))
}

test('unchanged native replays retain projection rows and cursors while original activity changes replace them', async t => {
  let owner: HistorySource, captures = 0, status: 'in_progress' | 'completed' = 'in_progress'
  const f = await fixture(new MemoryStore(), () => [owner]); t.after(f.close)
  const session = reference(await f.machine.retain('same native conversation'))
  owner = {id: 'any-harness', identity: 'native-profile',
    list: async () => ({supported: true, complete: true, items: [{session, cwd: '/project'}]}),
    capture: async () => {
      const writer = new TranscriptWriter(value => f.machine.retain(value), session, 'capture-' + ++captures, '/workspace')
      for (const text of ['First orchid decision', 'Second orchid decision', 'Third orchid decision'])
        await appendTranscript(writer, {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}})
      await appendTranscript(writer, {sessionUpdate: 'tool_call', toolCallId: 'original-job', title: 'Inspect project', status})
      return {transcript: await writer.finish('complete'), coverage: 'complete'}
    }}
  await f.search.caughtUp()
  const first = await f.search.search('orchid', 1, permitted, signal())
  assert.ok(first.cursor)
  const rowsVersion = f.machine.state!.version('machine.history-search.rows')
  f.clock.time += 300001
  await f.search.caughtUp()
  assert.equal(captures, 2, 'A timestamp-free source still gets its automatic fresh observation')
  assert.equal(f.machine.state!.version('machine.history-search.rows'), rowsVersion, 'Capture/report IDs must not rewrite every unchanged original row')
  const next = await f.search.search(undefined, 1, permitted, signal(), first.cursor!)
  assert.equal(next.hits.length, 1); assert.notEqual(next.hits[0]!.text, first.hits[0]!.text)
  status = 'completed'; f.clock.time += 300001
  await f.search.caughtUp()
  assert.equal(captures, 3)
  assert.ok(f.machine.state!.version('machine.history-search.rows') > rowsVersion, 'A real original activity change replaces the source even if public words are unchanged')
  await assert.rejects(() => f.search.search(undefined, 1, permitted, signal(), first.cursor!), /source changed/)
})

test('startup and new messages index automatically; idle and restart do not rewrite or reread original messages', async t => {
  const f = await fixture(); t.after(f.close)
  const id = await f.machine.start('conversation', null, [], limits)
  await f.machine.send(id, {id: 'old', content: 'original juniper decision'})
  const before = await f.search.search('juniper', 4, permitted, signal())
  assert.equal(before.coverage.complete, false); assert.equal(before.hits.length, 0)
  f.search.open()
  await eventually(async () => (await f.search.search('juniper', 4, permitted, signal())).hits.length === 1)
  await f.search.caughtUp()
  const settled = f.machine.revision
  await f.search.caughtUp(); assert.equal(f.machine.revision, settled, 'An idle wake must not append maintenance records')
  await f.machine.send(id, {id: 'new', content: 'subsequent hazelnut choice'})
  await eventually(async () => (await f.search.search('hazelnut', 4, permitted, signal())).hits.length === 1)
  await f.search.caughtUp(); await f.search.close()
  const records = await Array.fromAsync(f.store.read())
  const restarted = await fixture(new MemoryStore(records)); t.after(restarted.close)
  const revision = restarted.machine.revision
  const original = restarted.machine.queries.messageReferences(id).records.map(item => item.record.content)
  const read = restarted.machine.value.bind(restarted.machine); let sourceReads = 0
  restarted.machine.value = async ref => {if (original.includes(ref)) sourceReads++; return read(ref)}
  await restarted.search.caughtUp()
  assert.equal(restarted.machine.revision, revision); assert.equal(sourceReads, 0, 'Restart reuses covered original positions')
  assert.equal((await restarted.search.search('juniper', 4, permitted, signal())).hits.length, 1)
  await restarted.machine.send(id, {id: 'later', content: 'later blueberry choice'})
  await restarted.search.caughtUp()
  assert.equal(sourceReads, 1, 'Only the preceding explicit search reread the old matching original')
  assert.equal((await restarted.search.search('blueberry', 4, permitted, signal())).hits.length, 1)
})

test('interrupted projection resumes its atomic rows without duplicate text or UTF-8 damage', async t => {
  const f = await fixture(); t.after(f.close)
  const id = await f.machine.start('conversation', null, [], limits)
  const text = 'цель 🌱 '.repeat(7000)
  await f.machine.send(id, {id: 'long', content: text})
  let closing: Promise<void> | undefined
  const unwatch = f.machine.watch(() => {
    if (!closing && f.machine.state!.keys('machine.history-search.rows').length) closing = f.search.close()
  })
  await f.search.caughtUp(); await closing; unwatch()
  const key = f.machine.state!.keys('machine.history-search.sources')[0]!
  assert.ok((await f.machine.state!.get('machine.history-search.sources', key)).value)
  const restarted = await fixture(new MemoryStore(await Array.fromAsync(f.store.read()))); t.after(restarted.close)
  await restarted.search.caughtUp()
  const state = restarted.machine.state!, head = (await state.get('machine.history-search.sources', key)).value as any
  assert.equal(head.after, 1); assert.equal(head.progress, 0)
  const projected: any[] = []
  for (const row of state.keys('machine.history-search.rows', '', '', 256)) projected.push(...((await state.get('machine.history-search.rows', row)).value as any).items)
  assert.equal(projected.map(item => item.text).join(''), text)
  assert.equal(new Set(projected.map(item => item.source.startByte)).size, projected.length)
  assert.ok(projected.every(item => !item.text.includes('�')))
})

test('slow native IO does not block local indexing, and unavailable inventory never means an empty complete archive', async t => {
  let listed = false
  const native: HistorySource = {id: 'acp', identity: 'slow', list: async (_cursor, signal) => {
    listed = true; await delay(60000, undefined, {signal}); throw new Error('unreachable')
  }, capture: async () => {throw new Error('unreachable')}}
  const f = await fixture(new MemoryStore(), () => [native]); t.after(f.close)
  f.search.open(); await eventually(async () => listed)
  const id = await f.machine.start('conversation', null, [], limits)
  await f.machine.send(id, {id: 'during-native', content: 'local apricot decision'})
  await eventually(async () => (await f.search.search('apricot', 4, permitted, signal())).hits.length === 1)
  const result = await f.search.search('absent', 4, permitted, signal())
  assert.equal(result.coverage.complete, false); assert.equal(result.coverage.pending, true)
  await eventually(async () => (await f.search.search('apricot', 4, permitted, signal(), undefined, {execution: id})).coverage.complete)
  const hidden = await f.search.search('apricot', 4, async () => undefined, signal())
  assert.equal(hidden.hits.length, 0)
  assert.equal(hidden.coverage.complete, true, 'Denied native archives are not disclosed through coverage')
})

test('native failure recovers, unchanged scans do not reload, changed archives replace their projection and complete removal retires it', async t => {
  let f: Awaited<ReturnType<typeof fixture>>, fails = true, captures = 0, present = true, complete = true, enabled = true, stamp = '1'
  const native: HistorySource = {id: 'acp', identity: 'profile', list: async () => {
    if (fails) throw new Error('Temporarily offline')
    return {items: present ? [{session: reference(await f.machine.retain('native-session')), title: 'Project', cwd: '/project', updatedAt: stamp}] : [], supported: true, complete}
  }, capture: async () => {captures++; return {transcript: await capture(f.machine, stamp === '1' ? 'old kumquat' : 'new pomelo'), coverage: 'complete'}}}
  f = await fixture(new MemoryStore(), () => enabled ? [native] : []); t.after(() => f.close())
  await f.search.caughtUp()
  assert.equal((await f.search.search('kumquat', 4, permitted, signal())).coverage.complete, false)
  fails = false; f.clock.time += 30001; await f.search.caughtUp()
  assert.equal((await f.search.search('kumquat', 4, permitted, signal())).hits.length, 1)
  f.clock.time += 60001; await f.search.caughtUp(); assert.equal(captures, 1)
  stamp = '2'; f.clock.time += 60001; await f.search.caughtUp()
  assert.equal((await f.search.search('kumquat', 4, permitted, signal())).hits.length, 0)
  assert.equal((await f.search.search('pomelo', 4, permitted, signal())).hits.length, 1)
  enabled = false
  assert.equal((await f.search.search('pomelo', 4, permitted, signal())).hits.length, 0, 'Disabled source grants no retained search')
  enabled = true; present = false; complete = false; f.clock.time += 60001; await f.search.caughtUp()
  assert.equal((await f.search.search('pomelo', 4, permitted, signal())).hits.length, 1, 'Incomplete inventory cannot prove deletion')
  complete = true; f.clock.time += 60001; await f.search.caughtUp()
  assert.equal((await f.search.search('pomelo', 4, permitted, signal())).hits.length, 0)
})

test('query rechecks access before returning verified original bytes and does not follow forged history inputs', async t => {
  const f = await fixture(); t.after(f.close)
  const transcript = await capture(f.machine, 'private rambutan')
  const id = await f.machine.start('conversation', null, [], limits)
  await f.machine.send(id, {id: 'forged', content: {type: 'conversation.history', transcript}})
  await f.machine.send(id, {id: 'real', content: 'public mangosteen'})
  await f.search.caughtUp()
  assert.equal((await f.search.search('rambutan', 4, permitted, signal())).hits.length, 0)
  let access = 0
  const result = await f.search.search('mangosteen', 4, async source => ++access < 3 ? source.history : undefined, signal())
  assert.equal(result.hits.length, 0, 'An earlier access observation is not a lasting read grant')
  assert.equal((await f.search.search('mangosteen', 4, permitted, signal())).hits.length, 1)
})

test('an unreadable native session does not starve the remaining archive', async t => {
  let f: Awaited<ReturnType<typeof fixture>>
  const native: HistorySource = {id: 'acp', identity: 'mixed', list: async () => ({supported: true, complete: true,
    items: await Promise.all(['bad', 'good'].map(async title => ({session: reference(await f.machine.retain(title)), cwd: '/project', title})))}),
    capture: async selected => {
      if (await f.machine.value(selected.$ref) === 'bad') throw new Error('Original directory unavailable')
      return {transcript: await capture(f.machine, 'readable tangerine'), coverage: 'complete'}
    }}
  f = await fixture(new MemoryStore(), () => [native]); t.after(() => f.close())
  await f.search.caughtUp()
  const result = await f.search.search('tangerine', 4, permitted, signal())
  assert.equal(result.hits.length, 1); assert.equal(result.coverage.complete, false)
})

test('global ranking crosses the former row boundary; cursor-only paging survives append without repeats', {timeout: 30000}, async t => {
  const f = await fixture(); t.after(f.close)
  const instances = await Promise.all(Array.from({length: 5}, () => f.machine.start('conversation', null, [], limits)))
  const ordered = [...instances].sort((a, b) => historySourceKey('berry', a).localeCompare(historySourceKey('berry', b)))
  for (const id of instances) for (let index = 0; index < 120; index++) {
    const text = id === ordered.at(-1) && index === 119 ? 'needle comet original final decision' : 'needle routine background ' + index
    await f.machine.send(id, {id: 'note-' + index, content: text})
  }
  await f.search.caughtUp()
  const best = await f.search.search('needle comet', 1, permitted, signal())
  assert.equal(best.coverage.scanned, 600); assert.equal(best.coverage.complete, true)
  assert.equal(best.hits[0]!.text, 'needle comet original final decision')
  assert.ok(best.cursor, 'More ranked matches can coexist with complete archive coverage')
  const first = await f.search.search('needle', 3, permitted, signal())
  assert.ok(first.cursor)
  await f.machine.send(ordered[0]!, {id: 'append', content: 'needle comet new current decision'})
  await f.search.caughtUp()
  const next = await f.search.search(undefined, 3, permitted, signal(), first.cursor)
  assert.equal(next.coverage.newer, true); assert.equal(next.coverage.complete, false)
  assert.equal(next.coverage.scanned, 600, 'Continuation observes its original prefix')
  const identity = (hit: typeof first.hits[number]) => JSON.stringify(hit.metadata.source)
  assert.ok(next.hits.every(hit => !first.hits.some(original => identity(original) === identity(hit))))
  assert.ok(!next.hits.some(hit => hit.text.includes('new current')))
  await assert.rejects(() => f.search.search('changed', 3, permitted, signal(), first.cursor!), /another query/)
  await assert.rejects(() => f.search.search(undefined, 3, async source => source.history.execution === ordered[0] ? undefined : source.history, signal(), first.cursor!), /access changed/)
  const forged = {...await f.machine.value(first.cursor.snapshot.$ref) as Record<string, Json>, generation: f.machine.generation + 1}
  const forgedReference = reference(await f.machine.retain(forged))
  await assert.rejects(() => f.search.search(undefined, 3, permitted, signal(), {...first.cursor!, snapshot: forgedReference}), /generation/)
  const fresh = await f.search.search('new current decision', 1, permitted, signal())
  assert.equal(fresh.hits[0]!.text, 'needle comet new current decision')
  assert.equal(fresh.coverage.scanned, 601)
})

test('cursor cannot continue a replaced or withdrawn native capture', async t => {
  let f: Awaited<ReturnType<typeof fixture>>, stamp = '1', enabled = true
  const native: HistorySource = {id: 'acp', identity: 'replaceable', list: async () => ({supported: true, complete: true,
    items: [{session: reference(await f.machine.retain('native-session')), cwd: '/project', updatedAt: stamp}]}),
    capture: async () => ({transcript: await capture(f.machine, ('apricot ' + stamp + ' ').repeat(1000)), coverage: 'complete'})}
  f = await fixture(new MemoryStore(), () => enabled ? [native] : []); t.after(() => f.close())
  await f.search.caughtUp()
  const first = await f.search.search('apricot', 1, permitted, signal()); assert.ok(first.cursor)
  stamp = '2'; f.clock.time += 60001; await f.search.caughtUp()
  await assert.rejects(() => f.search.search(undefined, 1, permitted, signal(), first.cursor!), /changed or was withdrawn/)
  const second = await f.search.search('apricot', 1, permitted, signal()); assert.ok(second.cursor)
  enabled = false
  await assert.rejects(() => f.search.search(undefined, 1, permitted, signal(), second.cursor!), /changed or was withdrawn/)
})

test('warm search avoids projection IO, invalidates changed State and still verifies original bytes', async t => {
  const f = await fixture(); t.after(f.close)
  const id = await f.machine.start('conversation', null, [], limits)
  await f.machine.send(id, {id: 'original', content: 'original grapefruit agreement'})
  await f.search.caughtUp()
  const state = f.machine.state!, get = state.get.bind(state); let rowReads = 0
  state.get = async (...args) => {if (args[0] === 'machine.history-search.rows') rowReads++; return get(...args)}
  assert.equal((await f.search.search('grapefruit', 1, permitted, signal())).hits.length, 1)
  assert.equal(rowReads, 0, 'Accepted projection writes warm the parsed cache')
  const key = state.keys('machine.history-search.rows')[0]!, held = await state.get('machine.history-search.rows', key)
  const row = held.value as any
  await state.set('machine.history-search.rows', key, held.version, {...row,
    items: row.items.map((item: any) => ({...item, text: 'forged blackberry agreement'}))})
  rowReads = 0
  assert.equal((await f.search.search('grapefruit', 1, permitted, signal())).hits.length, 0)
  assert.equal(rowReads, 1, 'The cache observes a changed accepted row version')
  await assert.rejects(() => f.search.search('blackberry', 1, permitted, signal()), /does not match its original/)
  await f.search.close(); assert.equal(f.search.cache.entries, 0); assert.equal(f.search.cache.bytes, 0)
})

test('cache eviction and disabled caching preserve full ranking and original-source coverage', async t => {
  for (const options of [{cacheBytes: 8000, cacheEntries: 2}, {cacheBytes: 0}]) {
    const f = await fixture(new MemoryStore(), () => [], options); t.after(f.close)
    const id = await f.machine.start('conversation', null, [], limits)
    for (const [index, text] of ['needle plum decision', 'needle routine background', 'needle nectarine decision'].entries())
      await f.machine.send(id, {id: 'record-' + index, content: text})
    await f.search.caughtUp()
    const result = await f.search.search('needle plum nectarine', 2, permitted, signal())
    assert.equal(result.coverage.scanned, 3); assert.equal(result.coverage.complete, true)
    assert.deepEqual(new Set(result.hits.map(hit => hit.text)), new Set(['needle plum decision', 'needle nectarine decision']))
    assert.ok(f.search.cache.bytes <= (options.cacheBytes ?? 0))
    assert.ok(f.search.cache.entries <= (options.cacheEntries ?? 0))
  }
})

test('conversation-scoped search binds its ranking and cursor without granting source access', async t => {
  const f = await fixture(); t.after(f.close)
  const one = await f.machine.start('conversation', null, [], limits), two = await f.machine.start('conversation', null, [], limits)
  for (const [id, prefix] of [[one, 'one'], [two, 'two']] as const) for (let index = 0; index < 3; index++)
    await f.machine.send(id!, {id: prefix + index, content: prefix + ' melon agreement ' + index})
  await f.search.caughtUp()
  const history = {execution: one}
  const first = await f.search.search('melon', 1, permitted, signal(), undefined, history)
  assert.equal(first.coverage.scanned, 3); assert.equal(first.coverage.complete, true)
  assert.deepEqual(first.coverage.history, history); assert.ok(first.cursor)
  assert.ok(first.hits.every(hit => hit.text.startsWith('one ')))
  await f.machine.send(two, {id: 'elsewhere', content: 'two melon newly appended'})
  await f.search.caughtUp()
  const next = await f.search.search(undefined, 1, permitted, signal(), first.cursor)
  assert.equal(next.coverage.newer, false); assert.equal(next.coverage.complete, true)
  assert.ok(next.hits.every(hit => hit.text.startsWith('one ') && hit.text !== first.hits[0]!.text))
  await assert.rejects(() => f.search.search(undefined, 1, permitted, signal(), first.cursor!, {execution: two}), /another history selection/)
  const denied = await f.search.search('melon', 3, async source => source.history.execution === one ? undefined : source.history, signal(), undefined, history)
  assert.equal(denied.hits.length, 0); assert.equal(denied.coverage.scanned, 0)
  await assert.rejects(() => f.search.search('melon', 1, permitted, signal(), undefined, {execution: one, source: 'forged'} as any), /History selection/)
})

test('native conversation selection does not include sibling sessions or denied sources', async t => {
  let f: Awaited<ReturnType<typeof fixture>>, first: ReturnType<typeof reference>, second: ReturnType<typeof reference>
  const native: HistorySource = {id: 'acp', identity: 'scoped-profile', list: async () => ({supported: true, complete: true,
    items: [{session: first, cwd: '/one', title: 'First'}, {session: second, cwd: '/two', title: 'Second'}]}),
    capture: async session => ({transcript: await capture(f.machine, session.$ref === first.$ref ? 'native melon first' : 'native melon second'), coverage: 'complete'})}
  f = await fixture(new MemoryStore(), () => [native]); t.after(() => f.close())
  first = reference(await f.machine.retain('first')); second = reference(await f.machine.retain('second'))
  const local = await f.machine.start('conversation', null, [], limits)
  await f.machine.send(local, {id: 'local', content: 'local melon'})
  await f.search.caughtUp()
  const result = await f.search.search('melon', 4, permitted, signal(), undefined, {source: 'acp', session: first, agent: 'navigation-label'})
  const scan = await f.machine.state!.get('machine.history-search.scans', historySourceKey('native-owner', native.identity))
  const head = await f.machine.state!.get('machine.history-search.sources', historySourceKey('native', native.identity + ':' + first.$ref))
  assert.equal(result.coverage.scanned, 1); assert.equal(result.coverage.complete, true, JSON.stringify({coverage: result.coverage, status: f.search.status, scan, head}))
  assert.deepEqual(result.hits.map(hit => hit.text), ['native melon first'])
  await f.machine.send(local, {id: 'pending', content: 'local melon not projected yet'})
  const scoped = await f.search.search('melon', 4, permitted, signal(), undefined, {source: 'acp', session: first})
  assert.equal(scoped.coverage.complete, true); assert.equal(scoped.coverage.pending, false)
  const hidden = await f.search.search('melon', 4, async source => source.kind === 'native' ? undefined : source.history, signal(), undefined, {source: 'acp', session: first})
  assert.equal(hidden.hits.length, 0); assert.equal(hidden.coverage.scanned, 0)
})
