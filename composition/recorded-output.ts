import type {Machine} from '../machine/machine.ts'
import {address} from '../machine/memory/value.ts'

export type OutputSource = Readonly<{executionId: string; recordId: string}>
type Refusal = (message: string) => Error

// Bounded projections of existing History. No caller-supplied content or root
// membership substitutes for Control's exact recorded output connections.
export async function outputRecords(machine: Machine, id: string, refuse: Refusal = message => new Error(message)) {
  const records: Awaited<ReturnType<Machine['read']>>['records'][number][] = []
  let cursor = 0, bytes = 0
  for (let page = 0; page < 128; page++) {
    const value = await machine.read(id, cursor, 128)
    for (const record of value.records) {
      bytes += Buffer.byteLength(JSON.stringify(record.content))
      if (bytes > 16777216) throw refuse('Recorded output lookup exceeds 16 MiB')
      records.push(record)
    }
    if (!value.more) return records
    if (value.cursor <= cursor) break
    cursor = value.cursor
  }
  throw refuse('Recorded output lookup exceeds its record allowance')
}

export async function recordedOutput(machine: Machine, source: OutputSource, refuse: Refusal = message => new Error(message)) {
  let id = source.executionId, recordId = source.recordId, executionPort = true
  for (let depth = 0; depth < 32; depth++) {
    const record = (await outputRecords(machine, id, refuse)).find(item => item.id === recordId && item.direction === 'output' && item.kind === 'message')
    if (!record) throw refuse('Unknown recorded output')
    if (!executionPort) return {executionId: id, record}
    const match = /^(.+)\/output\/(\d+)$/.exec(record.id)
    if (!match) return {executionId: id, record}
    const execution = machine.inspect(id), port = match[1]!
    const call = execution.calls.find(call => call.output && (call.id === port || call.childId === port))
    if (!call) throw refuse('Recorded output connection is unavailable')
    const original = (await outputRecords(machine, port, refuse)).find(item => item.sequence === Number(match[2]) && item.direction === 'output' && item.kind === 'message')
    if (!original || address(original.content) !== address(record.content)) throw refuse('Forwarded output does not match its recorded source')
    id = port; recordId = original.id; executionPort = call.childId === port
  }
  throw refuse('Recorded output forwarding depth exceeds 32')
}
