import {createReadStream} from 'node:fs'
import {createInterface} from 'node:readline'
import type {Segment} from './development-time.ts'

// Rollouts contain private prompts, outputs and reasoning. Only explicit timing
// fields and allowlisted identifiers leave this adapter.
export async function codexTiming(path: string, sessionId: string, since: number, until: number) {
  const segments = new Map<string, Segment>(), tasks = new Map<string, Segment>(), calls = new Map<string, Segment>()
  let observedUntil = -Infinity, malformed = 0, records = 0
  let currentTask: Segment | undefined
  for await (const line of createInterface({input: createReadStream(path), crlfDelay: Infinity})) {
    records++
    let row
    try {row = JSON.parse(line)} catch {malformed++; continue}
    const time = Date.parse(row.timestamp)
    if (!Number.isFinite(time) || time > until) continue
    const previousObservation = observedUntil
    observedUntil = Math.max(observedUntil, time)
    const p = row.payload
    if (!p || typeof p !== 'object') continue
    if (row.type === 'event_msg' && p.type === 'task_started') {
      if (typeof p.turn_id === 'string' && !tasks.has(p.turn_id)) {
        if (currentTask?.status === 'open') {
          currentTask.end = Math.max(currentTask.start, previousObservation); currentTask.status = 'unknown'
          currentTask.args = {endEvidence: 'last-observation-before-next-turn'}
        }
        for (const call of calls.values()) if (call.status === 'open') {
          call.end = Math.max(call.start, previousObservation); call.status = 'unknown'
        }
        currentTask = {id: p.turn_id, sessionId, name: 'Agent turn', category: 'turn', start: time, end: time, source: path, status: 'open'}
        tasks.set(p.turn_id, currentTask)
      }
    } else if (row.type === 'event_msg' && ['task_complete', 'turn_aborted'].includes(p.type)) {
      const task = tasks.get(p.turn_id)
      if (task) {task.end = time; task.status = p.type === 'turn_aborted' ? 'aborted' : 'complete';
        task.args = {reportedDurationMs: p.duration_ms ?? 0, firstTokenMs: p.time_to_first_token_ms ?? 0}}
      for (const call of calls.values()) if (call.status === 'open') {call.end = Math.max(call.start, time); call.status = 'unknown'}
    } else if (row.type === 'event_msg' && p.type === 'item_completed') {
      const item = p.item, start = p.started_at_ms, end = p.completed_at_ms
      if (!item || !Number.isFinite(start) || !Number.isFinite(end) || end < start || typeof item.id !== 'string') continue
      const categories: Record<string, string> = {CommandExecution: 'command', ContextCompaction: 'compaction',
        FileChange: 'edit', McpToolCall: 'mcp', Extension: 'extension', ImageView: 'image', AgentMessage: 'output'}
      const category = categories[item.type]
      if (!category) continue
      segments.set(item.id, {id: item.id, sessionId, name: item.type, category, start, end, source: path,
        status: typeof item.status === 'string' ? item.status : 'complete',
        args: {turnId: typeof p.turn_id === 'string' ? p.turn_id : '', ...(typeof item.exit_code === 'number' ? {exitCode: item.exit_code} : {})}})
    } else if (row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type)) {
      if (typeof p.call_id !== 'string' || typeof p.name !== 'string') continue
      calls.set(p.call_id, {id: p.call_id, sessionId, name: /^[\w.:-]{1,100}$/.test(p.name) ? p.name : 'tool',
        category: 'tool', start: time, end: time, source: path, status: 'open'})
    } else if (row.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(p.type)) {
      const call = calls.get(p.call_id)
      if (call && call.status === 'open') {call.end = Math.max(call.start, time); call.status = 'complete'}
    }
  }
  for (const item of [...tasks.values(), ...calls.values()]) {
    if (item.status === 'open') item.end = Math.max(item.start, observedUntil)
    segments.set(item.id, item)
  }
  return {segments: [...segments.values()].filter(item => item.end >= since && item.start <= until)
    .map(item => ({...item, start: Math.max(since, item.start), end: Math.min(until, item.end)})),
    observedUntil, malformed, records}
}
