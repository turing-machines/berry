import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash} from 'node:crypto'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {FileStore} from '../adapters/stores/file.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {encode} from '../machine/memory/value.ts'
import type {Binding} from '../machine/control/step.ts'
import {TestClock, limits} from './helpers.ts'

test('resident execution indexes retain references while original growing outcomes survive reopen and selected reads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-outcome-pages-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite'), clock = new TestClock()
  const payload = Array.from({length: 4096}, (_, i) => createHash('sha256').update(String(i)).digest('hex')).join('')
  let effects = 0, deliveries = 0
  const bindings: Binding[] = [
    {id: 'produce', version: '1', tool: {definition: {name: 'produce', description: 'Original growing body'},
      execute: async n => {effects++; return {isError: false, content: payload.slice(0, Number(n) * 4096)}}}},
    {id: 'driver', version: '1', definition: {name: 'driver', description: 'Consume original results'},
      step({state, results}) {
        const n = Number(state ?? 0)
        if (n) {
          assert.equal(results.length, 1)
          assert.equal(results[0]!.outcome.content, payload.slice(0, n * 4096)); deliveries++
        }
        return {state: n + 1, consume: results.map(result => result.id),
          calls: n === 64 ? [] : [{target: 'produce', args: n + 1}],
          ...(n === 64 ? {result: {status: 'completed' as const, content: 'all original results consumed'}} : {})}
      }},
  ]
  let history = await History.open(new FileStore(path), () => 'resident-outcomes', {cacheBytes: 32768})
  let control = await Control.open(history, new Bindings(bindings), clock, 1)
  try {
    const id = await control.start('driver', null, ['produce'], {...limits, calls: 64, steps: 128})
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'all original results consumed'})
    assert.equal(effects, 64); assert.equal(deliveries, 64)
    const snapshot = control.view(id)
    const residentBytes = Buffer.byteLength(encode(snapshot)), logicalBytes = 4096 * 64 * 65 / 2
    assert.ok(residentBytes < 65536, `${residentBytes} index bytes for ${logicalBytes} result bytes`)
    for (const call of snapshot.calls) assert.deepEqual(Object.keys(call.outcome!).sort(), ['status', 'value'])
    const revision = history.revision
    await control.close()
    history = await History.open(new FileStore(path), () => 'must-not-replace', {cacheBytes: 32768})
    control = await Control.open(history, new Bindings(bindings), clock, 1)
    assert.deepEqual(control.view(id), snapshot)
    for (const index of [0, 31, 63]) assert.equal((await control.outcome(snapshot.calls[index]!.outcome!)).content, payload.slice(0, (index + 1) * 4096))
    const page = await control.queries.observe(id, {signal: AbortSignal.timeout(10000), after: 31, limit: 1, details: true})
    assert.equal(page.calls.length, 1)
    assert.equal(page.calls[0]!.outcome?.content, payload.slice(0, 32 * 4096))
    assert.equal(history.revision, revision); assert.equal(effects, 64); assert.equal(deliveries, 64)
    t.diagnostic(JSON.stringify({calls: effects, logicalOutcomeBytes: logicalBytes, residentIndexBytes: residentBytes, reopened: true}))
  } finally {await control.close()}
})
