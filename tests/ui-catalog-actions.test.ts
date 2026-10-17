import {test} from 'node:test'
import assert from 'node:assert/strict'
import {catalogAction} from '../clients/app/src/ui-catalog-actions.ts'
import type {Api} from '../clients/shared/api.ts'
import type {ResolvedSurface} from '../server/observations.ts'

test('catalog actions only open existing work; agent access is not a catalog operation', async () => {
  const source = {surface: 'surface:' + 'a'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Work', fallback: '', active: true, current: true,
    format: 'json-render', instanceId: 'original-conversation'}
  const opened: string[] = []
  const api = {info: async () => machine, instances: async () => [{id: 'original-conversation'}]} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => machine,
    onInstance: (id: string) => {opened.push(id)}, onFile: undefined}
  for (const operation of ['open_conversation_access', 'conversation_settings', 'configure_conversation'])
    assert.equal(catalogAction({operation}, context), undefined)
  assert.deepEqual(await catalogAction({operation: 'open_reference', reference: {kind: 'instance', id: 'original-conversation'}}, context), {opened: true})
  assert.deepEqual(opened, ['original-conversation'])
})

test('a referenced thread reports whether it works, has answered or ended', async () => {
  const source = {surface: 'surface:' + 'b'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Thread', fallback: '', active: true, current: true,
    format: 'json-render', instanceId: 'home'}
  let instance: object = {status: 'running', outcome: null}
  const api = {workspace: async () => instance} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => machine, onInstance: undefined, onFile: undefined}
  const describe = () => catalogAction({operation: 'describe_reference', reference: {kind: 'instance', id: 'thread'}}, context)
  assert.deepEqual(await describe(), {status: 'working'})
  instance = {status: 'idle', outcome: null}
  assert.deepEqual(await describe(), {status: 'ready'})
  instance = {status: 'terminated', outcome: {status: 'cancelled'}}
  assert.deepEqual(await describe(), {status: 'stopped'})
  instance = {status: 'terminated', outcome: {status: 'failed'}}
  assert.deepEqual(await describe(), {status: 'failed'})
  await assert.rejects(catalogAction({operation: 'describe_reference', reference: {kind: 'instance', id: 'thread'}}, {...context, opened: false})!,
    /opened catalog interface/)
})
