import {textOf} from '../adapters/content/parts.ts'
import {readResponseMessage} from '../adapters/content/response.ts'
import {HistorySnapshot, historyValues, primaryCallId, primaryMessage, type Berry} from '../sdk/node/index.ts'
import {isObject} from '../utils/object.ts'

export async function sessionMessages(history: Berry['history'], session: string, last: number, signal: AbortSignal) {
  const primary = primaryCallId(session)
  const snapshot = await HistorySnapshot.open(history, {sessionId: session, order: 'desc'}, signal)
  const content = historyValues(session, query => history.readValue(query, signal))
  const messages: {position: string; role: 'user' | 'assistant'; text: string}[] = []
  pages: for await (const page of snapshot) {
    for (const entry of page.entries) {
      const message = primaryMessage(entry, primary)
      if (!message) continue
      const value = await content(entry, message.field)
      const response = message.type === 'output' ? readResponseMessage(value) : undefined
      if (response?.type === 'response.completed') {
        messages.push({position: entry.position, role: response.response.role ?? 'assistant', text: textOf(response.response.content)})
      } else if (typeof value === 'string' || isObject(value) && Array.isArray(value.parts)) {
        messages.push({position: entry.position, role: message.type === 'input' ? 'user' : 'assistant', text: textOf(value)})
      }
      if (messages.length === last) break pages
    }
  }
  return messages.reverse()
}
