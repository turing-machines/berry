import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentationFixture} from './fixtures/presentation.ts'
import {Surfaces} from '../machine/ui/surfaces.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {address} from '../machine/memory/value.ts'

test('independent UI records pass former global capacities while old receipts keep their exact identity', async t => {
  const f = await presentationFixture();t.after(f.close)
  const initial = (await f.publish()).sources[0]!, definition = await f.ui.surfaces.resolve(initial)
  let dispatched = 0
  const ui = new Surfaces(f.machine.state!,f.clock,async () => `execution:${++dispatched}`)
  for (let i=0;i<260;i++) await ui.publish('many',String(i),{...definition,actions:[]})
  let source = initial, first
  for (let revision=0;revision<5;revision++) {
    const publication = await ui.publish(definition.owner,`renew-${revision}`,{...definition,actions:definition.actions.map(action => ({...action,uses:128}))},source)
    source = {surface:publication.surface,revision:publication.revision}
    for (let i=0;i<128;i++) {
      const receipt = await ui.accept(source,'save','bounded input',`${revision}:${i}`)
      first ??= receipt
    }
    await assert.rejects(ui.accept(source,'save','bounded input',`${revision}:overflow`),/allowance/)
  }
  assert.equal(dispatched,640)
  assert.equal((await f.machine.state!.get('machine.ui','entries')).version,0)
  assert.equal((await ui.list()).length,261)
  assert.deepEqual(await ui.accept(first!.source,'save','bounded input','0:0'),first)
  assert.equal(dispatched,640)
})

test('pre-partition records remain immutable and recoverable without resetting their old allowance', async t => {
  const f = await presentationFixture();t.after(f.close)
  const source = (await f.publish()).sources[0]!, original = await f.ui.surfaces.resolve(source)
  const publication = {...original,actions:original.actions.map(action => ({...action,uses:1}))}
  const action = await f.ui.surfaces.accept(source,'save','old','old')
  const history = await History.open(new MemoryStore(),()=> 'legacy-ui');t.after(()=>history.close())
  await history.admit(await f.machine.export(address(original)))
  const state = new State(history), legacy = {publications:[publication],interactions:[action]}
  await state.set('machine.ui','entries',0,legacy)
  const ui = new Surfaces(state,f.clock,async () => {throw new Error('Must not redispatch')})
  assert.deepEqual(await ui.resolve(source),publication)
  assert.deepEqual(await ui.accept(source,'save','old','old'),action)
  await assert.rejects(ui.accept(source,'save','new','new'),/allowance/)
  const revised = await ui.publish(publication.owner,'new-document',{...publication,title:'New',allowanceRevision:1},source)
  await assert.rejects(ui.accept({surface:revised.surface,revision:revised.revision},'save','new','new'),/allowance/)
  assert.deepEqual((await state.get('machine.ui','entries')).value,legacy)
})
