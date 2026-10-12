import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentationFixture} from './fixtures/presentation.ts'
import {UIOutbox, type UIStorage} from '../clients/app/src/ui-outbox.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

const storage = (): UIStorage => {
  const values = new Map<string,string>()
  return {change: async (key,update) => {const value = update(values.get(key)??null);values.set(key,value);return value}}
}

test('queued form edits survive their view and refuse overwriting a concurrent editor', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const source = (await f.publish()).sources[0]!
  const scope = {machineId:f.machine.id,generation:f.machine.generation,source}
  const send = (command: any) => f.ui.resource.send(command,new AbortController().signal)
  let release!: () => void
  const barrier = new Promise<void>(resolve => {release=resolve})
  const a = new UIOutbox(storage(),scope,async command => {
    if ((command as any).operation==='write_draft') await barrier
    return send(command)
  }), b = new UIOutbox(storage(),scope,send)
  await assert.rejects(a.handle({operation:'save_draft',name:'form',value:{note:'unread'}}),/Read/)
  await a.handle({operation:'read_draft',name:'form'})
  const calls = f.machine.executions.length
  // These writes are already owned by the host. The frame need not survive or
  // await their acknowledgements for the last keystroke to reach the same draft.
  const first = a.handle({operation:'save_draft',name:'form',value:{note:'first'}})
  const last = a.handle({operation:'save_draft',name:'form',value:{note:'last'}})
  release(); await Promise.all([first,last])
  assert.deepEqual((await b.handle({operation:'read_draft',name:'form'}) as any).value,{note:'last'})
  await b.handle({operation:'save_draft',name:'form',value:{note:'other editor'}})
  await assert.rejects(a.handle({operation:'save_draft',name:'form',value:{note:'stale'}}),/conflict/)
  await assert.rejects(a.handle({operation:'save_draft',name:'form',value:{note:'still stale'}}),/conflict/)
  assert.deepEqual((await a.handle({operation:'read_draft',name:'form'}) as any).value,{note:'other editor'})
  await a.handle({operation:'save_draft',name:'form',value:{note:'reviewed'}})
  assert.equal(f.machine.executions.length,calls,'Draft edits admit no domain effects or inference')
  assert.deepEqual((await f.ui.surfaces.draft(source,'form')).value,{note:'reviewed'})
})

test('drafts and accepted action discovery cross clients without cross-source access, overwrite or implicit execution', async t => {
  const f = await presentationFixture();t.after(f.close)
  const [source,other] = (await f.publish(2)).sources
  assert.ok(source && other)
  const scope = {machineId:f.machine.id,generation:f.machine.generation,source}
  const send = (command: any) => f.ui.resource.send(command,new AbortController().signal)
  const a = new UIOutbox(storage(),scope,send), b = new UIOutbox(storage(),scope,send)
  const empty = await a.handle({operation:'read_draft',name:'form'}) as any
  assert.deepEqual(empty,{version:0,value:null})
  const saved = await a.handle({operation:'write_draft',name:'form',version:0,value:{note:'unfinished'}}) as any
  assert.deepEqual(await b.handle({operation:'read_draft',name:'form'}),saved)
  await assert.rejects(b.handle({operation:'write_draft',name:'form',version:0,value:'overwrite'}),/conflict/)
  await assert.rejects(b.handle({operation:'read_draft',name:'form',source:other}),/Unknown/)
  await assert.rejects(b.handle({operation:'renew_actions',requestId:'forged'}),/Unknown/)
  const accepted = await a.submit('save','submitted','one')
  assert.ok('executionId' in accepted)
  const count = f.machine.executions.length
  assert.deepEqual(await b.list(),[],'A different client has no unsent local outbox')
  const page = await b.handle({operation:'interactions',after:''}) as any
  assert.equal(page.items.length,1);assert.equal(page.items[0].interactionId,accepted.interactionId)
  assert.equal(page.items[0].permissions,undefined)
  assert.equal(f.machine.executions.length,count,'Discovery is inert')
  await f.machine.run(accepted.executionId)
  const result = await b.handle({operation:'inspect_interaction',interactionId:accepted.interactionId}) as any
  assert.equal(result.outcome.status,'completed')
  const different = new UIOutbox(storage(),{...scope,source:other},send)
  assert.deepEqual(await different.handle({operation:'read_draft',name:'form'}),empty)
  await assert.rejects(different.handle({operation:'inspect_interaction',interactionId:accepted.interactionId}),/outside/)
  const publication = await f.ui.surfaces.resolve(source)
  const next = await f.ui.surfaces.publish(publication.owner,'retire',{...publication,active:false},source)
  await assert.rejects(a.handle({operation:'write_draft',name:'form',version:saved.version,value:null}),/read-only/)
  assert.deepEqual(await b.handle({operation:'read_draft',name:'form'}),saved)
  await f.close()
  const reopened = await presentationFixture(new MemoryStore(await Array.fromAsync(f.store.read())));t.after(reopened.close)
  assert.deepEqual(await reopened.ui.surfaces.draft(source,'form'),saved)
  assert.equal((await reopened.ui.surfaces.interactions(source)).items.length,1)
  assert.equal((await reopened.ui.surfaces.head(source)).revision,next.revision)
})

test('only the owner API renews finite action allowances, leaving old requests and drafts pinned', async t => {
  const f = await presentationFixture();t.after(f.close)
  const source = (await f.publish()).sources[0]!, publication = await f.ui.surfaces.resolve(source)
  const one = await f.ui.surfaces.publish(publication.owner,'one',{...publication,actions:publication.actions.map(action => ({...action,uses:1}))},source)
  const current = {surface:one.surface,revision:one.revision}
  const accepted = await f.ui.surfaces.accept(current,'save','once','once')
  await assert.rejects(f.ui.surfaces.accept(current,'save','next','next'),/allowance/)
  const command = {operation:'renew_actions',source:current,requestId:'intentional'}
  const renewed = await f.ui.resource.send(command,new AbortController().signal) as typeof source
  assert.deepEqual(await f.ui.resource.send(command,new AbortController().signal),renewed)
  assert.equal((await f.ui.surfaces.accept(current,'save','once','once')).executionId,accepted.executionId)
  assert.ok((await f.ui.surfaces.accept(renewed,'save','next','next')).executionId)
  await assert.rejects(f.ui.surfaces.accept(renewed,'save','third','third'),/allowance/)
})
