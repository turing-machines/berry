import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {describeModels} from '../../composition/models.ts'
import {History} from '../../machine/history/history.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {readEvent} from '../../machine/control/events.ts'
import type {Call, Outcome} from '../../machine/control/call.ts'
import {tokenUsage} from '../../machine/models/usage.ts'
import {isObject} from '../../utils/object.ts'
import type {Grader, Grade} from '../scenario.ts'

// Read the original journal through its own decoder. This projection neither
// replays a Machine nor treats a failed intermediate call as a failed task.
export function trajectoryGrader(historyName = 'history.bundle', modelProfile?: readonly string[]): Grader {
  return {
    id: 'trajectory', version: modelProfile ? '4-configured-model-resource-attempts' : '2-resource-attempts', required: true,
    async assess(evidence, signal) {
      const entry = evidence.index.entries.find(entry => entry.name === historyName)
      if (!entry) throw new Error('History evidence is missing')
      const store = await BundleStore.open(evidence.stream(historyName, signal), {bytes: entry.bytes, values: 200_000}, signal)
      const history = await History.open(store, () => { throw new Error('History evidence has no machine identity') })
      try {
        const calls = new Map<string, {call: Call; at: number; end?: number; outcome?: Outcome}>()
        const attempts: {callId: string; outcome: Outcome; mode: string; delay: number}[] = []
        let events = 0, first = Infinity, last = -Infinity, executions = 0
        for (const commit of history.commits) for (const value of commit.events) {
          signal.throwIfAborted()
          if (!isObject(value) || typeof value.type !== 'string' || !/^(execution|call|port)\./.test(value.type)) continue
          const event = await readEvent(value, ref => history.value(ref))
          events++; first = Math.min(first, event.at); last = Math.max(last, event.at)
          if (event.type === 'execution.started') executions++
          if (event.type === 'execution.stepped') for (const call of event.calls) calls.set(call.id, {call, at: event.at})
          if (event.type === 'call.retrying') {
            if (!calls.has(event.callId)) throw new Error('Resource retry has no original call admission: ' + event.callId)
            attempts.push({callId: event.callId, outcome: event.outcome, mode: event.mode ?? 'repeat', delay: event.delay_ms})
          }
          if (event.type === 'call.completed') {
            const record = calls.get(event.callId)
            if (!record) throw new Error('Call completion has no retained admission: ' + event.callId)
            record.end = event.at; record.outcome = event.outcome
          }
        }
        const metrics: Record<string, number> = {events, executions, calls: calls.size, resourceRetries: attempts.length, recordedSpanMs: events ? last - first : 0,
          callsWithUsage: 0, reportedInputTokens: 0, reportedOutputTokens: 0, reportedReasoningTokens: 0,
          callsMissingInputUsage: 0, callsMissingOutputUsage: 0, callsMissingReasoningUsage: 0}
        const findings: NonNullable<Grade['findings']>[number][] = []
        const unsuccessful = new Map<string, string[]>()
        let mismatches = 0
        const observedModels = new Set<string>()
        for (const attempt of attempts) findings.push({summary: `${attempt.callId}: original failed resource attempt retained; ${attempt.mode} admitted after ${attempt.delay}ms.`,
          layer: 'unknown', confidence: 'observed', evidence: [historyName]})
        for (const [id, record] of calls) {
          const {call, outcome} = record, status = outcome?.status ?? 'unfinished'
          metrics[status] = (metrics[status] ?? 0) + 1
          if (call.rejected) metrics.rejected = (metrics.rejected ?? 0) + 1
          if (modelProfile && call.target?.kind === 'tool' && ['generate', 'classify'].includes(call.target.definition.name)) {
            const content = outcome?.status === 'completed' && isObject(outcome.content) ? outcome.content : undefined
            const reported = content && isObject(content.metadata) ? content.metadata.model : undefined
            if (!modelProfile.includes(call.target.id)) mismatches++
            const descriptor = describeModels([new OpenRouterComponent(), new AnthropicComponent()]).models.find(item => item.connection === call.target!.id)
            if (content && (!descriptor || typeof reported !== 'string' || !(reported === descriptor.id
              || reported.startsWith(descriptor.id + '-') && /^\d{8}$/.test(reported.slice(descriptor.id.length + 1))))) mismatches++
            observedModels.add(`${call.target.id}: ${typeof reported === 'string' ? reported : 'no completed provider model observation'}`)
          }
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
        if (modelProfile) {
          metrics.modelProfileMismatches = mismatches
          for (const observed of observedModels) findings.push({summary: 'Model observation: ' + observed, layer: 'provider', confidence: 'observed', evidence: [historyName]})
        }
        return {status: mismatches ? 'fail' : 'pass', explanation: 'Complete retained call history was audited. Token totals include only reported counters; reasoning is not added to output. Findings do not infer root causes or task failure.'
          + (modelProfile ? ` The configured generation / classification profile has ${mismatches} mismatched connection or completed model observations.` : ''),
          evidence: [historyName], metrics, findings}
      } finally { await history.close() }
    },
  }
}

export const trajectory = trajectoryGrader()
