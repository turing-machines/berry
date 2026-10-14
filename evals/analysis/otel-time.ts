import {createReadStream} from 'node:fs'
import {readdir} from 'node:fs/promises'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import type {Segment} from './development-time.ts'

type Attribute = {key: string; value: {stringValue?: string; intValue?: string; doubleValue?: number; boolValue?: boolean}}
const attributes = (items: Attribute[] = []) => Object.fromEntries(items.map(item =>
  [item.key, item.value.stringValue ?? item.value.intValue ?? item.value.doubleValue ?? item.value.boolValue]))

// Collector files retain standard OTLP JSON. A transport interval includes both
// network and provider waiting; it is not a measurement of GPU inference alone.
export async function otelTiming(directory: string, sessionId: string, since: number, until: number) {
  const segments: Segment[] = []
  let unassociated = 0, malformed = 0
  const files = await readdir(directory).catch(error => {if (error.code === 'ENOENT') return []; throw error})
  for (const file of files.filter(name => /^(logs|traces)-.+\.jsonl$/.test(name))) {
    const source = join(directory, file)
    let record = 0
    for await (const line of createInterface({input: createReadStream(source), crlfDelay: Infinity})) {
      let row
      try {row = JSON.parse(line)} catch {malformed++; continue}
      for (const resource of row.resourceSpans ?? row.resourceLogs ?? []) {
        const common = attributes(resource.resource?.attributes)
        for (const scope of resource.scopeSpans ?? resource.scopeLogs ?? []) for (const item of scope.spans ?? scope.logRecords ?? []) {
          record++
          const fields = {...common, ...attributes(item.attributes)}
          const id = fields['conversation.id'] ?? fields['thread.id'] ?? fields['session.id']
            ?? fields.conversation_id ?? fields.thread_id ?? fields.session_id
          if (id !== sessionId) {unassociated++; continue}
          const rawName = item.name ?? fields['event.name'] ?? item.eventName ?? item.body?.stringValue ?? 'native-operation'
          const name = typeof rawName === 'string' && /^[\w.: -]{1,100}$/.test(rawName) ? rawName : 'native-operation'
          const end = Number(item.endTimeUnixNano ?? item.timeUnixNano ?? item.observedTimeUnixNano) / 1e6
          let start = Number(item.startTimeUnixNano) / 1e6
          let marker = false
          if (!Number.isFinite(start)) {
            const raw = fields.duration_ms ?? fields['duration.ms']
            const duration = typeof raw === 'number' || typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN
            if (raw === undefined) {start = end; marker = true}
            else {
              if (!Number.isFinite(duration) || duration < 0) continue
              start = end - duration
            }
          }
          if (!Number.isFinite(end) || end < start || start > until || end < since) continue
          segments.push({id: item.startTimeUnixNano !== undefined && item.spanId ? item.traceId + ':' + item.spanId : source + ':' + record,
            sessionId, name, category: marker ? 'native-event' : /api_request|sse_event|websocket_request|websocket_event/.test(name) ? 'model-transport'
              : item.startTimeUnixNano !== undefined ? 'native-scope' : name === 'codex.startup_phase' ? 'startup' : 'native-duration',
            start: Math.max(start, since), end: Math.min(end, until), source, status: marker ? 'observed' : 'complete',
            args: {endTimestamp: item.endTimeUnixNano ? 'endTimeUnixNano' : item.timeUnixNano ? 'timeUnixNano' : 'observedTimeUnixNano'},
            ...(item.parentSpanId ? {parentId: item.traceId + ':' + item.parentSpanId} : {})})
        }
      }
    }
  }
  return {segments, unassociated, malformed}
}
