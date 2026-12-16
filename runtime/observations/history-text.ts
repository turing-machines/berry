import type {HistorySource} from '../control/history-page.ts'
import {historyValues, type HistoryEntry} from '../control/history-entry.ts'
import type {Outcome} from '../control/outcome.ts'
import type {Value} from '../memory/value.ts'

export async function findHistoryText(reader: HistorySource, session: string, entry: HistoryEntry, needle: string, signal: AbortSignal) {
  const field = ['message', 'io.input', 'io.output'].includes(entry.type) ? 'content'
    : ['tool.call', 'call.input'].includes(entry.type) ? 'input' : ['tool.result', 'call.outcome'].includes(entry.type) ? 'outcome' : undefined
  if (!field) return
  const visit = (value: Value): string | undefined => {
    signal.throwIfAborted()
    if (typeof value === 'string') return value.includes(needle) ? value : undefined
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) {
        const match = visit(item)
        if (match !== undefined) return match
      }
    }
  }
  const visible = historyValues(session, query => reader.readValue(query, signal))
  if (field === 'outcome') {
    const outcome = entry.outcome as Outcome
    return visit(outcome.status) ?? visit(await visible(entry, 'outcome.value'))
  }
  return visit(await visible(entry, field))
}
