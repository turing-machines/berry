import {createReadStream} from 'node:fs'
import {parseLog, type LogFields} from '../../utils/log.ts'

// Read original JSONL only. A report cannot reopen a runtime, dispatch work or
// mistake repeated cumulative summaries for additional operations.
export async function logReport(paths: readonly string[], executionId?: string) {
  if (!paths.length || paths.length > 32) throw new Error('Read between one and 32 log files, oldest first')
  const events = new Map<string, {count: number; warnings: number; errors: number}>()
  const runs = new Map<string, {sequence: number; artifactId?: string}>()
  const summaries = new Map<string, {sequence: number; runId: string; fields: LogFields}>()
  const outputs = new Map<string, {sequence: number; runId: string; fields: LogFields}>()
  let bytes = 0, records = 0, invalid = 0, oversized = 0, outOfOrder = 0, overflow = 0
  let first: string | undefined, last: string | undefined
  const accept = (line: Buffer) => {
    const record = parseLog(line.toString('utf8'))
    if (!record) {invalid++; return}
    const {attributes, timestamp, scope, name, sequence} = record
    if (executionId !== undefined && attributes.executionId !== executionId) return
    const runId = typeof attributes.runId === 'string' ? attributes.runId : 'unspecified'
    let run = runs.get(runId)
    if (!run) {
      if (runs.size >= 128) {overflow++; return}
      run = {sequence: 0, ...(typeof attributes.artifactId === 'string' ? {artifactId: attributes.artifactId} : {})}
      runs.set(runId, run)
    }
    if (sequence <= run.sequence) {outOfOrder++; return}
    run.sequence = sequence
    records++
    if (first === undefined || timestamp < first) first = timestamp
    if (last === undefined || timestamp > last) last = timestamp
    const key = scope + ':' + name
    let event = events.get(key)
    if (!event && events.size < 256) {event = {count: 0, warnings: 0, errors: 0}; events.set(key, event)}
    if (event) {event.count++; event.warnings += Number(record.severityNumber >= 13 && record.severityNumber < 17); event.errors += Number(record.severityNumber >= 17)}
    else overflow++
    if (scope === 'logging' && ['operation.summary', 'logging.output', 'logging.producer'].includes(name)) {
      const collection = name === 'operation.summary' ? summaries : outputs
      const key = JSON.stringify([runId, name, attributes.category, attributes.operation, attributes.phase, attributes.route])
      if (collection.has(key) || collection.size < 512) collection.set(key, {sequence, runId, fields: attributes})
      else overflow++
    }
  }
  for (const path of paths) {
    let pending: Buffer = Buffer.alloc(0), discarding = false
    for await (const input of createReadStream(path, {highWaterMark: 16 * 1024})) {
      const chunk = input as Buffer
      bytes += chunk.length
      if (bytes > 256 * 1024 * 1024) throw new Error('Diagnostic analysis input exceeds 256 MiB; select a smaller window')
      let offset = 0
      while (offset < chunk.length) {
        const newline = chunk.indexOf(10, offset), end = newline < 0 ? chunk.length : newline
        const part = chunk.subarray(offset, end)
        if (!discarding) {
          if (pending.length + part.length > 8192) {oversized++; discarding = true; pending = Buffer.alloc(0)}
          else pending = pending.length ? Buffer.concat([pending, part]) : part
        }
        if (newline >= 0) {
          if (!discarding && pending.length) accept(pending)
          pending = Buffer.alloc(0); discarding = false
        }
        offset = newline < 0 ? chunk.length : newline + 1
      }
    }
    // A crash can leave a partial final line. It is missing evidence, not a
    // complete record simply because a JSON parser happens to accept the tail.
    if (pending.length || discarding) invalid++
  }
  return {schemaVersion: 1, bytes, records, first, last, invalid, oversized, outOfOrder, overflow,
    interpretation: 'Observed records from one destination, oldest files first. Summaries are the latest cumulative snapshot per process run, not totals to add over time. Percentiles are bucket upper bounds; omitted bounds with overflow exceed the producing histogram\'s last finite boundary. Missing summaries, filtered detail or dropped output prevent complete-operation claims.',
    runs: [...runs].map(([runId, run]) => ({runId, ...run})),
    events: [...events].map(([event, value]) => ({event, ...value})),
    measurements: [...summaries.values()], outputs: [...outputs.values()]}
}
