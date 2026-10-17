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

test('a referenced thread reports whether it works, has answered or ended, when it last changed and its agent', async () => {
  const source = {surface: 'surface:' + 'b'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Thread', fallback: '', active: true, current: true,
    format: 'json-render', instanceId: 'home'}
  const icons = [{src: 'data:image/png;base64,iVBORw0KGgo=', theme: 'dark'}]
  let instance: object = {status: 'running', outcome: null, waitingInput: true, updatedAt: 5, icons}
  const api = {workspace: async () => instance} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => machine, onInstance: undefined, onFile: undefined}
  const describe = () => catalogAction({operation: 'describe_reference', reference: {kind: 'instance', id: 'thread'}}, context)
  // Waiting for input beside its own outstanding work is still work under way.
  assert.deepEqual(await describe(), {status: 'working', updatedAt: 5, icons})
  instance = {status: 'idle', outcome: null, waitingInput: true, updatedAt: 9}
  assert.deepEqual(await describe(), {status: 'ready', updatedAt: 9, icons: null})
  instance = {status: 'terminated', outcome: {status: 'cancelled'}, updatedAt: 9}
  assert.equal((await describe() as {status: string}).status, 'stopped')
  instance = {status: 'terminated', outcome: {status: 'failed'}, updatedAt: 9}
  assert.equal((await describe() as {status: string}).status, 'failed')
  await assert.rejects(catalogAction({operation: 'describe_reference', reference: {kind: 'instance', id: 'thread'}}, {...context, opened: false})!,
    /opened catalog interface/)
})
