import assert from 'node:assert/strict'
import { test } from 'node:test'

import { build as closures, makeImage } from './closure-objects.js'
import { build as table, manual, REGIONS } from './data-oriented.js'
import { chain, err, fault, match, ok, readArgs, readGrantList, resolve } from './errors.js'
import { build as functional, fold, history } from './functional.js'
import { build as oop } from './oop.js'

/**
 * THE EQUIVALENCE PROOF. One suite, four notations. This is the only
 * honest way to compare styles: identical behaviour, and then talk about
 * cost to write, change, and review.
 */
const IMPLS = { oop, functional, table, closures }

const CELLS = [
  { key: 'system/law', value: 'be brief' },
  { key: 'tools/bash', value: { params: { command: 'the shell line' } }, at: 'text/bash' },
  { key: 'config/model', value: 'anything' }, // inert: remembered, never interpreted
  { key: 'tools/shell', at: 'tools/bash' }, // THE GRANT
  { key: 'tools/bash', at: 'text/bash-v2' }, // a re-aim: the interface must survive
  { key: 'system/law', value: 'be brief, and cite the block' },
  { key: 'tools/gone', value: { params: {} } },
  { key: 'tools/gone', value: null }, // a said absence clears
]

for (const [name, build] of Object.entries(IMPLS)) {
  test(`${name}: a later cell shadows an earlier one`, () => {
    assert.equal(build(CELLS).system.get('system/law'), 'be brief, and cite the block')
  })

  test(`${name}: a said absence clears the key`, () => {
    assert.equal('gone' in build(CELLS).tools, false)
  })

  test(`${name}: an unknown region is inert — remembered, never interpreted`, () => {
    const img = build(CELLS)
    assert.equal(img.system.has('config/model'), false)
    assert.equal('model' in img.tools, false)
  })

  test(`${name}: THE GRANT is a reference — it inherits value and entry point`, () => {
    const shell = build(CELLS).tools.shell
    assert.deepEqual(shell.value, { params: { command: 'the shell line' } })
    assert.equal(shell.at, 'text/bash')
  })

  test(`${name}: AN AMENDMENT KEEPS WHAT IT DOES NOT NAME`, () => {
    const bash = build(CELLS).tools.bash
    assert.deepEqual(bash.value, { params: { command: 'the shell line' } }, 'a re-aim must not amputate the schema')
    assert.equal(bash.at, 'text/bash-v2', 'and it DOES re-aim what runs')
  })
}

test('functional: any prefix of the history is a valid image, for free', () => {
  const steps = history(CELLS.map((c) => ({ key: c.key, value: c.value ?? null, at: c.at ?? null })))
  assert.equal(steps.length, CELLS.length)
  assert.equal(steps[0].system['system/law'], 'be brief')
  assert.equal(fold([]).tools.bash, undefined)
})

test('data-oriented: the table PRINTS ITSELF — docs that cannot drift', () => {
  assert.equal(REGIONS.length, 4)
  assert.match(manual(), /system\/ — standing text/)
  assert.match(manual(), /\(anything else\) — inert/)
})

test('closure objects: privacy is real, and attenuation is one call', () => {
  const img = makeImage().lay('tools/a', { v: 1 })
  assert.equal(Object.keys(img).includes('cells'), false, 'the state is unreachable, not merely private-by-convention')
  const ro = img.readOnly()
  assert.equal(ro.lay, undefined, 'a narrower object, not a permission flag')
  assert.deepEqual(ro.fold().tools.a.value, { v: 1 })
})

test('errors: throw for a broken contract, Result for an expected outcome', () => {
  assert.throws(() => resolve({}, ''), TypeError)
  const missing = resolve({ 'text/a': 1 }, 'ghost')
  assert.equal(missing.ok, false)
  assert.match(missing.fault, /nothing named "ghost" — known: text\/a\. Bind it first/)
  assert.equal(match(resolve({ a: 5 }, 'a'), { ok: (v) => v, err: () => -1 }), 5)
  assert.equal(chain(err('x'), () => ok(1)).ok, false, 'a failure short-circuits the chain')
})

test('errors: a fault states the concept, the world, and the mending act', () => {
  const f = fault({ concept: 'nothing to run', world: 'the cell attaches no address', mend: 'sys_in the file, then bind it' })
  assert.match(f.fault, /nothing to run — the cell attaches no address\. sys_in the file/)
})

test('readers are TOTAL over every shape a model actually emits', () => {
  assert.deepEqual(readArgs('{"a":1}'), { a: 1 })
  assert.deepEqual(readArgs('the task itself'), { _: 'the task itself' }, 'a bare string IS the ask')
  assert.deepEqual(readArgs(''), {})
  assert.deepEqual(readArgs(null), {})
  assert.deepEqual(readArgs([1, 2]), { _: [1, 2] })
  assert.deepEqual(readGrantList('bash, sys_kill'), ['bash', 'sys_kill'])
  assert.deepEqual(readGrantList(['a']), ['a'])
  assert.deepEqual(readGrantList({ a: 1 }), ['a'])
  assert.deepEqual(readGrantList(42), [], 'unreadable becomes a stated absence, never a throw into a dispatcher')
})
