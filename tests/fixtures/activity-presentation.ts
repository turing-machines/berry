import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {compose} from '../../composition/compose.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import {ACPReports} from '../../components/acp/presentation.ts'
import {hostAgentLoader, installHostAgent} from './host-agent.ts'

export const activityCommand = "cd \"C:/fixture/workspace\" && cat > style.css <<'EOF'\n"
  + Array.from({length: 70}, (_, i) => `.line-${i + 1} { color: #5fe3f5; margin: ${i}px; }`).join('\n')
  + '\n/* Literal ``` and <script> stay source. */\nEOF'

// Exact retained contract from the reported defect: activity has literal text
// and a native ID, with no structured report. The stored bytes stay unchanged.
export async function activityPresentationFixture() {
  let transcript = ''
  const reports = new ACPReports('controlled-acp', 4)
  reports.update({sessionUpdate: 'tool_call', toolCallId: 'write', title: activityCommand,
    kind: 'execute', status: 'in_progress', rawInput: {command: activityCommand}})
  const report = reports.update({sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed', title: null, content: null})!
  const binding: Binding = {id: 'activity_fixture', version: '1',
    definition: {name: 'activity_fixture', title: 'Activity presentation', description: 'Passive retained and current activity observations.'},
    port: {input: true, output: true, limits: {messages: 32, bytes: 1048576, pending: 8}}, resume: ({state}) => state,
    step: ({state, messages}) => ({state: true, consume: [], calls: [], wait: true,
      consumeMessages: messages.map(message => message.id), updates: state === null ? [
        {kind: 'message', content: {type: 'conversation.history', transcript: {$ref: transcript}}},
        {kind: 'message', content: report as Json},
      ] : []})}
  const clock = new SystemClock(), machine = await compose(new MemoryStore(), [binding], 1, {clock, load: hostAgentLoader})
  const chunk = await machine.retain([{ordinal: 0, role: 'activity', nativeId: 'original-tool', text: activityCommand},
    {ordinal: 1, role: 'activity', nativeId: 'original-tool', text: 'completed'}])
  transcript = await machine.retain({type: 'conversation.transcript', version: 1, source: 'retained-observation',
    capture: 'original-capture', coverage: 'complete', entries: 2, chunks: [{$ref: chunk}]})
  const entry = {target: 'activity_fixture', permissions: [], conversation: true as const}
  await installHostAgent(machine, entry)
  return {machine, clock, entry, chunk, transcript, report}
}
