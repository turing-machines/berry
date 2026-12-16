import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ResidentSessions} from './resident-sessions.ts'
import {sessionPosition, type SessionFilter} from '../history/store.ts'
import {Session} from './session/session.ts'

test('withdrawing an activation observer also ends its wait for the saved outcome', {timeout: 3000}, async () => {
  const sessions = new ResidentSessions(), probe = Promise.withResolvers<boolean>()
  const stop = new AbortController()
  const observing = sessions.observe('parked', stop.signal, () => probe.promise)
  stop.abort(new Error('Observer detached'))
  try {await assert.rejects(observing, error => error === stop.signal.reason)}
  finally {probe.resolve(false)}
})

test('live pages seek by creation and status through insertions, transitions and removals', () => {
  const index = new ResidentSessions()
  const owner = 'owner'
  const peer = 'other'
  const make = (id: string, createdAt: number, scope?: string) => ({id, access: {scope}, primaryCall: {binding: 'binding-' + createdAt % 3}, createdAt, updatedAt: createdAt, status: 'ready'} as Session)
  const sessions = Array.from({length: 1000}, (_, i) => make(String(i), i, owner))
  for (const session of sessions) index.add(session)
  const other = make('peer-session', 2000, peer)
  index.add(other)
  const internal = make('internal', 3000)
  index.add(internal)
  assert.equal(index.get(internal.id), internal)
  assert.equal(Object.hasOwn(internal, 'onChange'), false)
  index.delete(internal.id)
  assert.throws(() => index.add(sessions[500]!), /already resident/)
  const matching = (filter: SessionFilter) => Array.from(index.matching(filter) ?? [], row => row.session)
  assert.deepEqual(matching({scope: owner}), sessions.toReversed())
  const after = sessionPosition(sessions[501]!)
  for (const session of sessions.slice(400, 600)) index.delete(session.id)
  const tail = matching({scope: owner, after, since: 300})
  assert.deepEqual(tail, sessions.slice(300, 400).reverse())
  Object.assign(sessions[350]!, {status: 'waiting-for-input', updatedAt: 3000})
  assert.equal(matching({scope: owner, sort: 'updated'})[0], sessions[350])
  assert.equal(matching({scope: owner, sort: 'updated', since: 600})[0], sessions[999])
  assert.deepEqual(matching({scope: owner, status: 'waiting-for-input'}), [sessions[350]])
  assert.deepEqual(matching({scope: owner, sort: 'updated', status: 'waiting-for-input', bindings: ['binding-1', 'binding-2']}), [sessions[350]])
  assert.deepEqual(matching({scope: owner, status: 'waiting-for-input', bindings: ['binding-0']}), [])
  assert.equal(index.get(after.id), undefined)
  for (const session of sessions) index.delete(session.id)
  assert.deepEqual(matching({scope: owner}), [])
  assert.equal(index.size, 1)
  assert.deepEqual([...index.values()], [other])
})
