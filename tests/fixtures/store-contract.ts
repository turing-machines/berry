import assert from 'node:assert/strict'
import {History} from '../../runtime/history/history.ts'
import {readManifest} from '../../runtime/memory/file.ts'
import {Content} from '../../runtime/memory/content.ts'
import {State} from '../../runtime/history/state.ts'
import type {Store} from '../../runtime/history/store.ts'

export async function recordPages(store: Store, narrow: Store, signal: AbortSignal) {
  const history = new History('record-page', store, store.limits), journal = {kind: 'session' as const, id: 'page'}
  const names = ['\u{10000}', '\ue000'], value = new Content('value', 64)
  const states = names.map(namespace => ({namespace, expected: 0, changes: names.map(key => ({key, version: 0, content: value}))}))
  const frame = {entity: 'thread' as const, id: 'one', status: null, deadline: null, content: value}
  await assert.rejects(store.commit({runtime: history.runtimeId, journal, request: 'forged', digest: value.ref,
    expected: 0, generation: 0, claim: true, states: [], content: [value],
    frames: [{...frame, content: {...value, value: 'other'}}]}), /identity mismatch/i)
  assert.equal(await history.receipt(journal, 'forged'), null)
  await history.accept(journal, {request: 'wide', expected: 0, generation: 0, claim: true, states, frames: [frame], content: [value],
    events: [{kind: 'io.output', call: 'c1', thread: 't1', parent: null, primaryIo: true, body: {content: 'one'}}]})
  const [retained] = await store.content({runtime: history.runtimeId, journal}, [value.ref])
  assert.equal(retained!.ref, value.ref)
  assert.ok(Object.isFrozen(retained))
  await history.accept(journal, {request: 'empty', expected: 1, generation: 1, claim: false, states: [], frames: [], content: []})
  const reader = new History(history.runtimeId, narrow, narrow.limits)
  const ordered = ['\ue000', '\u{10000}']
  await history.accept(journal, {request: 'again', expected: 2, generation: 1, claim: false, states: [],
    frames: [{...frame, content: new Content('later', 64)}, ...names.map(id => ({...frame, id}))], content: [],
    events: [
      {kind: 'io.output', call: 'c1', thread: 't1', parent: null, primaryIo: true, body: {content: 'two'}},
      {kind: 'io.output', call: 'c2', thread: 't1', parent: 'c1', body: {content: 'child'}},
    ]})
  const checkpoint = await reader.checkpoint(journal, 2, names.map(id => ({entity: frame.entity, id})), signal)
  assert.deepEqual(checkpoint.frames.map(f => [f.id, f.content.ref]), ordered.map(id => [id, value.ref]))
  for (const descending of [false, true]) {
    const first = await reader.events(journal, {throughRevision: 3, descending, limit: 2}, signal)
    assert.equal(first.events.length, 2)
    assert.equal(first.more, true)
    const second = await reader.events(journal, {throughRevision: 3, descending, limit: 2, afterEvent: first.events.at(-1)!.eventId}, signal)
    assert.equal(second.events.length, 1)
    assert.equal(second.more, false)
    const all = [...first.events, ...second.events]
    if (descending) all.reverse()
    assert.deepEqual(all.map(e => (e.body as {content: string}).content), ['one', 'two', 'child'])
  }
  const primaryOnly = await reader.events(journal, {throughRevision: 3, descending: false, limit: 4, primaryPortsOnly: true}, signal)
  assert.deepEqual(primaryOnly.events.map(e => (e.body as {content: string}).content), ['one', 'two'])
  await history.accept(journal, {request: 'ports', expected: 3, generation: 1, claim: false, states: [], content: [],
    frames: names.map(id => ({...frame, entity: 'port', id}))})
  const single = new History(history.runtimeId, narrow, {...narrow.limits, entries: 1})
  const before = await single.checkpoint(journal, 'complete', undefined, signal, 2)
  assert.deepEqual(before.frames.map(f => [f.id, f.content.value]), [['one', 'value']])
  const after = await single.checkpoint(journal, 'complete', undefined, signal, 3)
  assert.deepEqual(after.frames.map(f => [f.id, f.content.value]), [['one', 'later'], ...ordered.map(id => [id, 'value'])])
  await assert.rejects(single.checkpoint(journal, 'complete', undefined, signal, 5), /unavailable/)
  const ports = await single.checkpoint(journal, 'complete', 'port', signal)
  assert.deepEqual(ports.frames.map(f => [f.entity, f.id]), ordered.map(id => ['port', id]))
}

export async function sessionNames(store: Store, signal: AbortSignal) {
  const history = new History('session-names', store, store.limits)
  const custody = 'host', scope = 'owner'
  const ids = ['\uE000[*?%_literal', '\u{10000}']
  const bindings = ['long'.repeat(850) + '\0', 'long'.repeat(850) + '\ud800']
  const write = {request: 'start', generation: 0, expected: 0, claim: true, states: [], content: []}
  for (const [index, id] of ids.entries()) {
    const session = {entity: 'session' as const, id, status: 'owned', deadline: null,
      content: new Content({custody, access: {scope}}, store.limits.valueBytes)}
    const call = {entity: 'call' as const, id: id + '/call', status: 'ready', deadline: null,
      content: new Content({parent: null, createdAt: 1, binding: bindings[index]}, store.limits.valueBytes)}
    await history.accept({kind: 'session', id}, {...write, frames: [session, call]})
  }
  const first = await history.sessions({scope}, 1, signal)
  assert.deepEqual(first.items.map(row => row.id), [ids[1]])
  assert.equal(first.items[0]?.binding, bindings[1])
  for (const sort of ['created', 'updated'] as const) {
    const page = await history.sessions({scope, sort, bindings: [bindings[0]!, 'absent']}, 1, signal)
    assert.deepEqual(page.items.map(row => row.id), [ids[0]])
    assert.equal(page.items[0]?.binding, bindings[0])
    assert.equal(page.more, false)
    assert.deepEqual(await history.sessions({scope: 'foreign', sort, bindings}, 1, signal), {items: [], more: false})
  }
  const query = {scope, status: 'ready', after: {time: 1, id: first.items[0]!.id}}
  const second = history.sessions(query, 1, signal)
  query.status = 'completed'
  query.after.time = 0
  assert.deepEqual((await second).items.map(row => row.id), [ids[0]])
  const literal = await history.sessions({scope, idPrefix: '\uE000[*?%_'}, 1, signal)
  assert.deepEqual(literal.items.map(row => row.id), [ids[0]])
  assert.deepEqual((await history.owned('', custody, signal)).map(row => row.id), ids)
  await assert.rejects(history.accept({kind: 'session', id: '\uD800'}, {...write, frames: []}), /Invalid storage name/)
  await history.accept({kind: 'session', id: '\uFFFD'}, {...write, frames: []})
}

export async function concurrentState(store: Store, other: Store) {
  const limits = store.limits, history = new History('runtime', store, limits), state = new State(history, 'scope')
  const competing = new State(new History('runtime', other, limits), 'scope')
  const race = await Promise.allSettled([state, competing].map((writer, index) => writer.write({request: `race-${index}`,
    expected: 0, changes: [{key: 'value', version: 0, value: index}]})))
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(race.filter(result => result.status === 'rejected').length, 1)
  const stored = await other.snapshot({runtime: 'runtime', namespace: 'scope'}, {keys: ['absent', 'value']})
  assert.deepEqual([stored.revision, stored.entries.map(row => row.key)], [1, ['value']])
  const disjoint = await Promise.all([state, competing].map((writer, index) => writer.write({request: `disjoint-${index}`,
    expected: null, changes: [{key: `key-${index}`, version: 0, value: {shared: true}}]})))
  assert.deepEqual(disjoint.map(receipt => receipt.revision).sort(), [2, 3])
  const [second, first] = (await competing.read(['key-1', 'key-0'])).entries
  assert.deepEqual([first!.version, second!.version], disjoint.map(receipt => receipt.revision))
  assert.deepEqual(first!.value, {shared: true})
  assert.deepEqual((await competing.list('key-0', 1)).entries, [second])
  const namespace = new State(history, 'independent')
  assert.equal((await namespace.write({request: 'race-0', expected: 0, changes: [{key: 'value', version: 0, value: 'isolated'}]})).revision, 4)
  const foreign = new State(new History('another-runtime', store, limits), 'scope')
  assert.equal((await foreign.read(['value'])).entries[0]!.version, 0)
  assert.equal(await foreign.receipt('race-0'), null)
}

export async function releaseStorage(store: Store, signal: AbortSignal) {
  const history = new History('retention', store, store.limits), shared = new Content('shared state', 128)
  const publish = async (id: string, state: boolean) => {
    const journal = {kind: 'session' as const, id}
    const file = await history.prepareFile(journal, (async function* () {yield Buffer.from('retained bytes')})(),
      {filename: id, mediaType: 'text/plain'}, signal)
    const write = {request: id, expected: 0, generation: 0, claim: true, frames: [], content: [file.content],
      files: [{root: file.content.ref, handle: file.handle!}], states: state
        ? [{namespace: 'independent', expected: 0, changes: [{key: 'value', version: 0, content: shared}]}] : []}
    try {await history.accept(journal, write)} finally {await file.discard()}
    return {journal, root: file.content.ref, digest: readManifest(file.content.value).sha256, write}
  }
  const a = await publish('first', true), b = await publish('second', false)
  await assert.rejects(history.release(a.journal.id, 2, null), /revision conflict/)
  await assert.rejects(history.release(a.journal.id, 1, 'another-owner'), /scope mismatch/)
  await Promise.all([history.release(a.journal.id, 1, null), history.release(a.journal.id, 1, null)])
  await assert.rejects(history.release(a.journal.id, 1, 'another-owner'), /scope mismatch/)
  await assert.rejects(history.accept(a.journal, a.write), /expired/)
  await assert.rejects(history.events(a.journal, {throughRevision: 1, descending: false, limit: 1}), /expired/)
  await assert.rejects(history.file(a.journal, a.root, () => {}), /unavailable/)
  const reader = await history.file(b.journal, b.root, () => {})
  assert.equal(Buffer.concat(await Array.fromAsync(reader.read(0, 14, signal))).toString(), 'retained bytes')
  assert.equal((await history.read('independent', ['value'])).entries[0]?.content?.ref, shared.ref)
  await history.release(b.journal.id, 1, null)
  await assert.rejects(history.checkpoint(b.journal, 1), /expired/)
  return b.digest
}

export async function lostReceipt(store: Store) {
  const limits = store.limits
  let lose = true
  const history = new History('uncertain-runtime', {
    limits: store.limits,
    commit: async proposal => {
      const accepted = await store.commit(proposal)
      if (lose) {lose = false; throw new Error('Lost commit reply')}
      return accepted
    },
    checkpoint: store.checkpoint.bind(store), pending: store.pending.bind(store), sessions: store.sessions.bind(store), owned: store.owned.bind(store), content: store.content.bind(store),
    snapshot: store.snapshot.bind(store), events: store.events.bind(store), admissionReceipt: store.admissionReceipt.bind(store), stateVersion: store.stateVersion.bind(store),
    receipt: store.receipt.bind(store), release: store.release.bind(store),
  }, limits)
  const state = new State(history, 'uncertain')
  const write = {request: 'original', expected: 0, changes: [{key: 'effect', version: 0, value: 42}]}
  await assert.rejects(state.write(write), /Lost commit reply/)
  await assert.rejects(state.write({...write, request: 'replacement'}), /Reconcile/)
  assert.equal(await state.receipt('absent'), null)
  await assert.rejects(state.write({...write, request: 'replacement'}), /Reconcile/)
  assert.deepEqual(await state.receipt('original'), {request: 'original', revision: 1, input: null})
  assert.deepEqual(await state.write(write), {request: 'original', revision: 1, input: null})
  assert.equal((await state.read(['effect'])).entries[0]!.value, 42)
}
