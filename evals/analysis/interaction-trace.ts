import {createHash} from 'node:crypto'
import {importBundle} from '../../machine/memory/bundle.ts'
import type {Commit} from '../../machine/history/store.ts'
import {readEvent} from '../../machine/control/events.ts'
import {readCall, type CallDetails as Call, type Outcome} from '../../machine/control/call.ts'

// References and lifecycle facts only. Private provider continuations, reasoning,
// credentials, user content and Tool payloads are not copied into the report.
// The original bundle remains the evidence owner; analysis never opens a runtime.
export async function analyseInteractionTrace(bytes: Uint8Array, since: number) {
  if (!Number.isFinite(since)) throw new Error('An explicit observation start time is required')
  const {memory, root} = importBundle(bytes)
  const commits: Commit[] = []
  for (let ref: string | null = root; ref;) {
    const commit = memory.get(ref) as unknown as Commit
    commits.push(commit); ref = commit.previous?.$ref ?? null
  }
  const calls = new Map<string, Call & {executionId: string; at: number}>()
  const executions = new Map<string, {id: string; target: string; rootId: string; parentCallId: string | null;
    at: number; outcome?: Outcome['status']}>()
  const failures: {callId: string; executionId: string; target: string | null; at: number; status: Outcome['status']; input: string | null}[] = []
  const interruptions: {revision: number; at: number; calls: {id: string; name: string | null; async: boolean; executionId: string}[]; executions: string[]}[] = []
  const reads: {callId: string; executionId: string; target: string; at: number; input: string | null; status: Outcome['status']}[] = []
  for (const commit of commits.reverse()) {
    const cancelled: (typeof interruptions)[number] = {revision: commit.sequence, at: 0, calls: [], executions: []}
    for (const value of commit.events) {
      if (!value || typeof value !== 'object' || !('type' in value) || typeof value.type !== 'string'
        || !/^(execution|call|port)\./.test(value.type)) continue
      const event = await readEvent(value, async ref => memory.get(ref))
      if (event.type === 'execution.started') executions.set(event.executionId, {id: event.executionId,
        target: event.target.definition.name, rootId: event.rootId, parentCallId: event.parentCallId, at: event.at})
      if (event.type === 'execution.stepped') for (const call of event.calls)
        calls.set(call.id, {...await readCall(call, async ref => memory.get(ref)), executionId: event.executionId, at: event.at})
      if (event.type === 'execution.completed') {
        const execution = executions.get(event.executionId)
        if (execution) execution.outcome = event.outcome.status
        if (event.at >= since && event.outcome.status === 'cancelled') {cancelled.at = event.at; cancelled.executions.push(event.executionId)}
      }
      if (event.type !== 'call.completed') continue
      const call = calls.get(event.callId)
      if (!call) throw new Error('Completion without an original call: ' + event.callId)
      calls.set(call.id, {...call, outcome: event.outcome})
      if (event.at < since) continue
      const name = call.target?.definition.name ?? null
      if (event.outcome.status !== 'completed') failures.push({callId: call.id, executionId: call.executionId,
        target: name, at: event.at, status: event.outcome.status, input: call.args})
      if (name && ["machine.catalog.read", "machine.execution.list", "machine.execution.inspect", "machine.context.read"].includes(name))
        reads.push({callId: call.id, executionId: call.executionId, target: name, at: call.at, input: call.args, status: event.outcome.status})
      if (event.outcome.status === 'cancelled') {
        cancelled.at = event.at
        cancelled.calls.push({id: call.id, name, async: call.async === true, executionId: call.executionId})
      }
    }
    if (cancelled.calls.length || cancelled.executions.length) interruptions.push(cancelled)
  }
  return {source: {sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength, root},
    since: new Date(since).toISOString(), failures, interruptions, reads,
    executions: [...executions.values()].filter(execution => execution.at >= since),
    nonterminal: [...executions.values()].filter(execution => !execution.outcome).map(execution => ({...execution,
      openCalls: [...calls.values()].filter(call => call.executionId === execution.id && !call.outcome)
        .map(call => ({id: call.id, target: call.target?.definition.name ?? null, async: call.async === true, childId: call.childId}))}))}
}
