import {test} from 'node:test'
import assert from 'node:assert/strict'
import {catalogAction} from '../clients/app/src/ui-catalog-actions.ts'
import type {Api} from '../clients/shared/api.ts'
import type {ResolvedSurface} from '../server/observations.ts'
import type {OpenedReference} from '../clients/app/src/ui-reference.ts'

test('catalog actions only open existing work; agent access is not a catalog operation', async () => {
  const source = {surface: 'surface:' + 'a'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Work', fallback: '', active: true, current: true,
    format: 'json-render', threadId: 'original-conversation'}
  const opened: OpenedReference[] = [], read: string[] = []
  const api = {info: async () => machine, thread: async (id: string) => {read.push('thread ' + id); return {id}},
    status: async (id: string) => {read.push('execution ' + id); return {id}}} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => machine,
    onReference: (reference: OpenedReference) => {opened.push(reference)}, onFile: undefined}
  for (const operation of ['open_conversation_access', 'conversation_settings', 'configure_conversation'])
    assert.equal(catalogAction({operation}, context), undefined)
  assert.deepEqual(await catalogAction({operation: 'open_reference', reference: {kind: 'thread', id: 'original-conversation'}}, context), {opened: true})
  assert.deepEqual(await catalogAction({operation: 'open_reference', reference: {kind: 'execution', id: 'run:2'}}, context), {opened: true})
  assert.deepEqual(opened, [{kind: 'thread', id: 'original-conversation'}, {kind: 'execution', id: 'run:2'}])
  assert.deepEqual(read, ['thread original-conversation', 'execution run:2'], 'Referenced work must exist before anything opens')
})

test('a referenced thread reports its one thread status, when it last changed and its agent', async () => {
  const source = {surface: 'surface:' + 'b'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Thread', fallback: '', active: true, current: true,
    format: 'json-render', threadId: 'home'}
  const icons = [{src: 'data:image/png;base64,iVBORw0KGgo=', theme: 'dark'}]
  const base = {conversation: true, available: true}
  let thread: object = {...base, status: 'running', outcome: null, waitingInput: true, updatedAt: 5, icons}
  const api = {thread: async () => thread} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => machine, onReference: undefined, onFile: undefined}
  const describe = () => catalogAction({operation: 'describe_reference', reference: {kind: 'thread', id: 'thread'}}, context)
  // Waiting for input beside its own outstanding work is still work under way.
  assert.deepEqual(await describe(), {status: {label: 'Working', working: true}, updatedAt: 5, icons})
  thread = {...base, status: 'idle', outcome: null, waitingInput: true, updatedAt: 9}
  assert.deepEqual(await describe(), {status: {label: 'Ready'}, updatedAt: 9, icons: null})
  thread = {...base, status: 'terminated', outcome: {status: 'cancelled'}, waitingInput: false, updatedAt: 9}
  assert.deepEqual((await describe() as {status: object}).status, {label: 'Stopped'})
  thread = {...base, status: 'terminated', outcome: {status: 'failed'}, waitingInput: false, updatedAt: 9}
  assert.deepEqual((await describe() as {status: object}).status, {label: 'Failed', problem: true})
  thread = {...base, status: 'terminated', outcome: {status: 'cancelled'}, waitingInput: false, closed: true, updatedAt: 9}
  assert.deepEqual((await describe() as {status: object}).status, {label: 'Closed'})
  await assert.rejects(catalogAction({operation: 'describe_reference', reference: {kind: 'thread', id: 'thread'}}, {...context, opened: false})!,
    /opened catalog interface/)
})

test('referenced technical work reports its execution state without time or icons of its own', async () => {
  const source = {surface: 'surface:' + 'c'.repeat(64), revision: 1}
  const machine = {machineId: 'machine', generation: 7}
  const value: ResolvedSurface = {...source, title: 'Run', fallback: '', active: true, current: true, format: 'json-render', threadId: 'home'}
  const api = {status: async (id: string) => ({id, status: 'running', outcome: null, waitingInput: false, port: {input: false, output: false}})} as unknown as Api
  const context = {api, source, opened: true, value, machine, current: () => machine, onReference: undefined, onFile: undefined}
  assert.deepEqual(await catalogAction({operation: 'describe_reference', reference: {kind: 'execution', id: 'run:2'}}, context),
    {status: {label: 'Working', working: true}, updatedAt: null, icons: null})
})
