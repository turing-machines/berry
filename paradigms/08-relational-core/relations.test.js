import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cached, Relation, World } from './relations.js'

/** The machine's state, stated relationally: what is essential, what is derived. */
const makeWorld = () => {
  const blocks = new Relation('blocks', (r) => r.hash)
  const lines = new Relation('lines', (r) => r.name)
  const cells = new Relation('cells', (r) => `${r.line}:${r.key}`)

  return new World({ blocks, lines, cells })
    // DERIVED: the newest block authored by each line. Not state.
    .view('heads', (w) => {
      const out = new Map()
      for (const b of w.relations.blocks.rows) out.set(b.by, b.hash)
      return out
    })
    // DERIVED: a line is stepped when it holds a system cell.
    .view('stepped', (w) => new Set(w.relations.cells.where((c) => c.key.startsWith('system/')).map((c) => c.line)))
    // DERIVED: closed lines — a ref a line laid binding its own name.
    .view('closed', (w) => new Set(w.relations.blocks.where((b) => b.type === 'ref' && b.name === b.by).map((b) => b.by)))
    .view('alive', (w) => new Set([...w.read('heads').keys()].filter((n) => !w.read('closed').has(n))))
    // CONSTRAINTS: one declaration each, checked everywhere, forever.
    .constraint('a line has a birth site', (w) =>
      w.relations.lines.rows.every((l) => typeof l.birth === 'string' && l.birth.length > 0),
    )
    .constraint('every block belongs to a known line', (w) =>
      w.relations.blocks.rows.every((b) => w.relations.lines.find(b.by) !== undefined),
    )
    .constraint('a name is never both a live head and a durable content name', (w) => {
      const live = w.read('alive')
      return !w.relations.blocks.rows.some((b) => b.type === 'ref' && b.name !== b.by && live.has(b.name))
    })
}

test('derived state is not state — heads is computed, never assigned', () => {
  const w = makeWorld()
  w.transact((r) => {
    r.lines._insert({ name: 'root', birth: 'boot' })
    r.blocks._insert({ hash: 'h1', type: 'said', by: 'root' })
    r.blocks._insert({ hash: 'h2', type: 'said', by: 'root' })
  })
  assert.equal(w.read('heads').get('root'), 'h2')
  assert.equal(Object.keys(w.relations).includes('heads'), false, 'there is no heads RELATION to drift')
})

test('a constraint refuses the whole transaction — an illegal world is never observable', () => {
  const w = makeWorld()
  assert.throws(
    () =>
      w.transact((r) => {
        r.blocks._insert({ hash: 'h1', type: 'said', by: 'ghost' })
      }),
    /every block belongs to a known line/,
  )
  assert.equal(w.relations.blocks.rows.length, 0, 'and the world rolled back whole')
})

test('the cross-namespace rule is ONE declaration, not a guard per gesture', () => {
  const w = makeWorld()
  w.transact((r) => {
    r.lines._insert({ name: 'root', birth: 'boot' })
    r.lines._insert({ name: 'bridge', birth: 'site1' })
    r.blocks._insert({ hash: 'h1', type: 'said', by: 'bridge' })
  })
  // Binding a durable content name over a live line is refused once, here,
  // regardless of which operation attempted it.
  assert.throws(
    () =>
      w.transact((r) => {
        r.blocks._insert({ hash: 'h2', type: 'ref', by: 'root', name: 'bridge' })
      }),
    /never both a live head and a durable content name/,
  )
})

test('a closed line leaves the alive view by itself', () => {
  const w = makeWorld()
  w.transact((r) => {
    r.lines._insert({ name: 'a', birth: 's' })
    r.blocks._insert({ hash: 'h1', type: 'said', by: 'a' })
  })
  assert.ok(w.read('alive').has('a'))
  w.transact((r) => r.blocks._insert({ hash: 'h2', type: 'ref', by: 'a', name: 'a' }))
  assert.equal(w.read('alive').has('a'), false, 'no bookkeeping, no drop call — the definition did it')
})

test('ACCIDENTAL STATE: a cache must agree with its own rebuild', () => {
  const w = makeWorld()
  w.transact((r) => {
    r.lines._insert({ name: 'a', birth: 's' })
    r.blocks._insert({ hash: 'h1', type: 'said', by: 'a' })
  })
  const heads = cached(w, 'heads')
  assert.ok(heads.agrees())
  w.transact((r) => r.blocks._insert({ hash: 'h2', type: 'said', by: 'a' }))
  assert.equal(heads.agrees(), false, 'a stale cache is DETECTABLE — that is the whole discipline')
  heads.invalidate()
  assert.ok(heads.agrees())
})
