import assert from 'node:assert/strict'
import type {Json} from '../../machine/memory/value.ts'
import {readContent} from '../../machine/ports/content.ts'

// Semantic text is authored by the caller; attachment bytes are transport data.
// Compare each against its own retained source, not against the last utterance.
export function assertSemanticDelivery(actual: Json | undefined, message: unknown, original: Json): asserts message is string {
  assert.equal(typeof message, 'string', 'The caller must formulate a self-contained message')
  assert.ok((message as string).trim())
  const originals = Array.isArray(original) ? original : [original]
  const parts = originals.flatMap(value => readContent(value)?.parts ?? [])
  if (parts.some(part => !('text' in part))) {
    const content = readContent(actual)
    assert.ok(content, 'Attachments require the ordinary Content envelope')
    assert.deepEqual(content.parts[0], {text: message})
    assert.deepEqual(content.parts.slice(1), parts, 'All original attachment parts and surrounding text stay exact')
  } else assert.equal(actual, message, 'Deliver the accepted semantic message, not the latest user fragment')
}

type RoutingCall = {id: string; childId?: string | null; target?: {definition: {name: string}} | null;
  outcome?: {status: string; content?: unknown} | null}

// A model may re-enter the Tool after losing track of its acknowledgment. The
// original route owns selection and delivery; re-entry may only read its receipt.
export function assertRoutingOwnership(executions: readonly {id: string; calls: readonly RoutingCall[]}[], calls: readonly RoutingCall[]) {
  const owners = new Map(executions.flatMap(execution => execution.calls.map(call => [call.id, execution.id])))
  const deliveries = calls.filter(call => ["machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? ''))
  assert.equal(deliveries.length, 1, 'One original delivery, including failed attempts')
  const routes = calls.filter(call => call.target?.definition.name === 'route_request')
  const admitted = routes.filter(call => call.childId === owners.get(deliveries[0]!.id))
  assert.equal(admitted.length, 1, 'One authored route owns the actual delivery')
  const original = admitted[0]!
  assert.equal(original.outcome?.status, 'completed')
  const choices = calls.filter(call => call.target?.definition.name === 'route_choice')
  assert.ok(choices.length > 0, 'Semantic selection must use its authored classifier')
  assert.ok(choices.every(call => owners.get(call.id) === original.childId), 'Only the original route may classify')
  for (const repeated of routes.filter(call => call !== original)) {
    assert.deepEqual(repeated.outcome, original.outcome, 'Re-entry must retain the original exact receipt')
    const observation = executions.find(execution => execution.id === repeated.childId)
    assert.ok(observation && observation.calls.length > 0
      && observation.calls.every(call => call.target?.definition.name === "machine.context.read"),
    'Re-entry may only observe the original routing result')
  }
}
