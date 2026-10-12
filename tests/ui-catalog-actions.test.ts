import {test} from 'node:test'
import assert from 'node:assert/strict'
import {catalogAction} from '../clients/app/src/ui-catalog-actions.ts'
import type {Api} from '../clients/shared/api.ts'
import type {ResolvedSurface} from '../server/observations.ts'

test('the shared tool chooser uses the revalidated publication instance without granting access', async () => {
  const source = {surface: 'surface:' + 'a'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Access', fallback: '', active: true, current: true,
    format: 'json-render', instanceId: 'original-conversation'}
  let observed = machine, resolved = value, current: typeof machine | undefined = machine
  const opened: unknown[] = []
  const api = {info: async () => observed, resource: async () => resolved,
    configureConversation: () => {throw new Error('Opening must not change access')},
    conversationSettings: () => {throw new Error('The shared chooser owns its settings observation')}} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => current,
    onInstance: undefined, onFile: undefined, onConversationAccess: (target: unknown) => {opened.push(target)}}
  const command = {operation: 'open_conversation_access'}
  assert.deepEqual(await catalogAction(command, context), {opened: true})
  assert.deepEqual(opened, [{...machine, kind: 'instance', id: 'original-conversation'}])
  await assert.rejects(catalogAction({...command, instanceId: 'another'}, context)!, /opened current catalog/)
  await assert.rejects(catalogAction(command, {...context, opened: false})!, /opened current catalog/)
  await assert.rejects(catalogAction(command, {...context, value: {...value, format: 'html'}})!, /opened current catalog/)
  resolved = {...value, instanceId: 'another'}
  await assert.rejects(catalogAction(command, context)!, /no longer belongs/)
  resolved = {...value, current: false}
  await assert.rejects(catalogAction(command, context)!, /no longer belongs/)
  resolved = value; observed = {...machine, generation: 8}
  await assert.rejects(catalogAction(command, context)!, /no longer belongs/)
  observed = machine; current = undefined
  await assert.rejects(catalogAction(command, context)!, /no longer belongs/)
  assert.equal(opened.length, 1)
})
