import assert from 'node:assert/strict'
import test from 'node:test'
import type { Json } from '../machine/memory/value.ts'
import type { Api } from '../clients/shared/api.ts'
import { openDestination } from '../clients/shared/opening.ts'

const machine = { machineId: 'machine-01', generation: 4, resettable: true, entry: 'assistant', agents: [] }
const instance = { id: 'instance-01/execution/1', target: 'assistant', name: 'Assistant', description: '', conversation: true,
  available: true, executionId: 'instance-01/execution/1', title: undefined, preview: '', acceptsInput: true,
  startedAt: 1, updatedAt: 1, revision: 1, status: 'idle' as const }

function api(overrides: Partial<Record<'info' | 'instances' | 'openAgent' | 'startAgent' | 'invoke', (...args: any[]) => unknown>> = {}) {
  const calls: string[] = []
  const value = {
    info: async () => machine,
    instances: async () => [instance],
    openAgent: async () => { calls.push('open'); return instance.executionId },
    startAgent: async (_id: string, requestId: string, _signal: AbortSignal, _input?: Json) => { calls.push(`start:${requestId}`); return instance.id },
    invoke: async () => { calls.push('invoke'); return 'execution-01' },
    ...overrides,
  } as unknown as Api
  return { value, calls }
}

test('shared opening observes an exact instance without creating work', async () => {
  const fixture = api()
  const result = await openDestination(fixture.value, {kind: 'instance', machineId: machine.machineId, generation: 4, instanceId: instance.id}, AbortSignal.timeout(1000), 'request')
  assert.deepEqual(result, {destination: {kind: 'instance', machineId: machine.machineId, generation: 4, instanceId: instance.id}, target: 'instance', id: instance.id, created: false})
  assert.deepEqual(fixture.calls, [])
})

test('shared opening uses one resolver for existing and new agent instances', async () => {
  const existing = api()
  const opened = await openDestination(existing.value, {kind: 'agent', machineId: machine.machineId, selectionId: 'assistant', action: 'open'}, AbortSignal.timeout(1000), 'open-request')
  assert.equal(opened.id, instance.id)
  assert.deepEqual(existing.calls, ['open'])

  const created = api()
  const started = await openDestination(created.value, {kind: 'agent', machineId: machine.machineId, selectionId: 'assistant', action: 'new'}, AbortSignal.timeout(1000), 'new-request', {task: 'work'})
  assert.equal(started.id, instance.id)
  assert.deepEqual(created.calls, ['start:new-request'])
})

test('shared opening refuses a stale machine before invoking it', async () => {
  const fixture = api()
  await assert.rejects(openDestination(fixture.value, {kind: 'agent', machineId: machine.machineId, selectionId: 'assistant', action: 'new'}, AbortSignal.timeout(1000), 'request', undefined, {machineId: machine.machineId, generation: 3}), /changed while opening/)
  assert.deepEqual(fixture.calls, [])
})
