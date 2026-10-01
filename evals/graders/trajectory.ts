import {History} from '../../machine/history/history.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {readEvent} from '../../machine/control/events.ts'
import type {Call, Outcome} from '../../machine/control/call.ts'
import {tokenUsage} from '../../machine/models/usage.ts'
import {isObject} from '../../utils/object.ts'
import type {Grader, Grade} from '../scenario.ts'

// Read the original journal through its own decoder. This projection neither
// replays a Machine nor treats a failed intermediate call as a failed task.
export function trajectoryGrader(historyName = 'history.bundle'): Grader {
  return {
    id: 'trajectory', version: '1', required: true,
    async assess(evidence, signal) {
      const bytes = await evidence.bytes(historyName)
      const history = await History.open(new MemoryStore(), () => { throw new Error('History evidence has no machine identity') },
        {bundle: bytes, bundleLimits: {bytes: bytes.byteLength, values: 200_000}})
      try {
        const calls = new Map<string, {call: Call; at: number; end?: number; outcome?: Outcome}>()
        let events = 0, first = Infinity, last = -Infinity, executions = 0
        for (const commit of history.commits) for (const value of commit.events) {
          signal.throwIfAborted()
          if (!isObject(value) || typeof value.type !== 'string' || !/^(execution|call|port)\./.test(value.type)) continue
          const event = await readEvent(value, ref => history.value(ref))
          events++; first = Math.min(first, event.at); last = Math.max(last, event.at)
          if (event.type === 'execution.started') executions++
          if (event.type === 'execution.stepped') for (const call of event.calls) calls.set(call.id, {call, at: event.at})
          if (event.type === 'call.completed') {
            const record = calls.get(event.callId)
            if (!record) throw new Error('Call completion has no retained admission: ' + event.callId)
            record.end = event.at; record.outcome = event.outcome
          }
        }
        const metrics: Record<string, number> = {events, executions, calls: calls.size, recordedSpanMs: events ? last - first : 0,
          callsWithUsage: 0, reportedInputTokens: 0, reportedOutputTokens: 0, reportedReasoningTokens: 0,
          callsMissingInputUsage: 0, callsMissingOutputUsage: 0, callsMissingReasoningUsage: 0}
        const findings: NonNullable<Grade['findings']>[number][] = []
        const unsuccessful = new Map<string, string[]>()
        for (const [id, record] of calls) {
          const {call, outcome} = record, status = outcome?.status ?? 'unfinished'
          metrics[status] = (metrics[status] ?? 0) + 1
          if (call.rejected) metrics.rejected = (metrics.rejected ?? 0) + 1
          if (outcome && outcome.status !== 'completed') {
            findings.push({summary: `${id}: ${call.target?.definition.name ?? 'unresolved target'} ended ${status}.`,
              layer: 'unknown', confidence: 'observed', evidence: [historyName]})
            const key = JSON.stringify([call.target, call.args])
            unsuccessful.set(key, [...(unsuccessful.get(key) ?? []), id])
          }
          const usage = outcome?.status === 'completed' && isObject(outcome.content) ? tokenUsage(outcome.content.usage) : undefined
          if (usage) {
            metrics.callsWithUsage!++
            for (const [field, name] of [['input_tokens', 'Input'], ['output_tokens', 'Output'], ['reasoning_tokens', 'Reasoning']] as const) {
              const count = usage[field]
              if (count === null) metrics[`callsMissing${name}Usage`]!++
              else metrics[`reported${name}Tokens`]! += count
            }
          }
        }
        for (const ids of unsuccessful.values()) if (ids.length > 1) findings.push({
          summary: `Repeated unsuccessful calls with the same target and argument reference: ${ids.join(', ')}. Review whether these were justified retries.`,
          layer: 'unknown', confidence: 'hypothesis', evidence: [historyName],
        })
        return {status: 'pass', explanation: 'Complete retained call history was audited. Token totals include only reported counters; reasoning is not added to output. Findings do not infer root causes or task failure.',
          evidence: [historyName], metrics, findings}
      } finally { await history.close() }
    },
  }
}

export const trajectory = trajectoryGrader()
