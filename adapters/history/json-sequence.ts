import type {HistorySource} from '../../runtime/control/history-page.ts'
import {HistorySnapshot} from '../../runtime/control/history-snapshot.ts'

// RFC 7464 frames each public entry independently. The final count distinguishes
// a complete export from a file truncated between two otherwise valid records.
export const historySequence = {
  mediaType: 'application/json-seq',
  async *encode(source: {readonly history: Pick<HistorySource, 'readEntries'>; readonly url: string}, session: string, signal: AbortSignal) {
    const snapshot = await HistorySnapshot.open(source.history, {sessionId: session}, signal)
    const utf8 = new TextEncoder()
    const record = (value: unknown) => utf8.encode('\x1e' + JSON.stringify(value) + '\n')
    yield record({type: 'history.start', version: 1, runtime: source.url, session, revision: snapshot.first.revision,
      projection: 'public-entries', attachments: 'references'})
    let entries = 0
    for await (const page of snapshot) {
      for (const entry of page.entries) {
        signal.throwIfAborted()
        yield record(entry)
        entries++
      }
    }
    yield record({type: 'history.end', entries})
  },
}
