import type {Client} from '../../runtime/control/client.ts'
import {HistorySnapshot} from '../../runtime/control/history-snapshot.ts'
import type {HistoryEntry} from '../../runtime/control/history-entry.ts'

// Follow the session's public cursor under the observer's grant and deadline.
export async function* sessionHistory(client: {history: Pick<Client['history'], 'readEntries'>}, session: string, signal: AbortSignal): AsyncGenerator<HistoryEntry> {
  for await (const page of await HistorySnapshot.open(client.history, {sessionId: session}, signal)) yield* page.entries
}
