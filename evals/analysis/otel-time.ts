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
  const candidates: {segment: Segment; owner?: string; span?: string; parent?: string}[] = []
  const owners = new Map<string, {owner?: string; parent?: string}>()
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
          // Native Codex uses UUID thread IDs; ordinary OTel thread.id values
          // identify OS threads and cannot override a conversation's parent.
          const thread = fields['thread.id']
          const logicalThread = typeof thread === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread) ? thread : undefined
          const id = fields['gen_ai.conversation.id'] ?? fields['conversation.id'] ?? logicalThread
          const owner = typeof id === 'string' ? id : undefined
          const span = item.traceId && item.spanId ? item.traceId + ':' + item.spanId : undefined
          const parent = item.traceId && item.parentSpanId ? item.traceId + ':' + item.parentSpanId : undefined
          if (item.startTimeUnixNano !== undefined && span) owners.set(span,
            {...(owner ? {owner} : {}), ...(parent ? {parent} : {})})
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
          const modelOperation = name === 'codex.sampling' || ['chat', 'generate_content', 'text_completion'].includes(String(fields['gen_ai.operation.name']))
          const segment: Segment = {id: item.startTimeUnixNano !== undefined && item.spanId ? item.traceId + ':' + item.spanId : source + ':' + record,
            sessionId, name, category: marker ? 'native-event' : modelOperation || /api_request|sse_event|websocket_request|websocket_event|websocket_connect/.test(name) ? 'model-transport'
              : item.startTimeUnixNano !== undefined ? 'native-scope' : name === 'codex.startup_phase' ? 'startup' : 'native-duration',
            start: Math.max(start, since), end: Math.min(end, until), source, status: marker ? 'observed' : 'complete',
            args: {endTimestamp: item.endTimeUnixNano ? 'endTimeUnixNano' : item.timeUnixNano ? 'timeUnixNano' : 'observedTimeUnixNano'},
            ...(parent ? {parentId: parent} : {})}
          candidates.push({segment, ...(owner ? {owner} : {}), ...(span ? {span} : {}), ...(parent ? {parent} : {})})
        }
      }
    }
  }
  // Parent context is explicit OTLP evidence. A sibling's conversation ID and
  // temporal proximity cannot assign ownership; unresolved/cyclic graphs stay so.
  const resolved = new Map<string, string | undefined>()
  const resolveOwner = (start: string) => {
    const path: string[] = [], visited = new Set<string>()
    let current: string | undefined = start, owner: string | undefined
    while (current && !visited.has(current)) {
      if (resolved.has(current)) {owner = resolved.get(current); break}
      visited.add(current); path.push(current)
      const node = owners.get(current)
      if (node?.owner) {owner = node.owner; break}
      current = node?.parent
    }
    for (const id of path) resolved.set(id, owner)
    return owner
  }
  for (const candidate of candidates) {
    const id = candidate.owner ?? (candidate.span ? resolveOwner(candidate.span) : candidate.parent ? resolveOwner(candidate.parent) : undefined)
    if (id === sessionId) segments.push(candidate.segment)
    else unassociated++
  }
  return {segments, unassociated, malformed}
}
