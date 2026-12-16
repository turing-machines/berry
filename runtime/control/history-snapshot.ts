import type {HistoryEntry} from './history-entry.ts'
import type {HistoryPage, HistoryQuery, HistorySource} from './history-page.ts'

// The first page pins the revision. Each iteration borrows the authorized
// reader and fetches only the next bounded page that the caller requests.
export type HistorySnapshot = AsyncIterable<HistoryPage> & Readonly<{first: HistoryPage}>
export const HistorySnapshot = {
  async *follow(client: {history: Pick<HistorySource, 'readEntries'>; readSession(id: string, signal: AbortSignal): Promise<{revision: number; call: {release: string}}>},
    query: Pick<HistoryQuery, 'sessionId' | 'from' | 'published'>, signal: AbortSignal,
    wait: (ms: number, signal: AbortSignal) => Promise<void>): AsyncGenerator<HistoryEntry> {
    const {sessionId, published} = query
    let revision: number | undefined
    for (;;) {
      const view = await client.readSession(sessionId, signal)
      if (revision !== view.revision) {
        const snapshot = await HistorySnapshot.open(client.history, revision === undefined ? query
          : {sessionId, ...(published && {published}), afterRevision: revision}, signal)
        for await (const page of snapshot) yield* page.entries
        revision = snapshot.first.revision
      }
      if (view.call.release !== 'pending') return
      await wait(250, signal)
    }
  },
  async open(source: Pick<HistorySource, 'readEntries'>, query: HistoryQuery, signal: AbortSignal): Promise<HistorySnapshot> {
    signal.throwIfAborted()
    const {sessionId: session, limit = 100, ...pageOptions} = query
    const {from, cursor, afterRevision, ...filters} = pageOptions
    const first = Object.freeze({...await source.readEntries(session, {...pageOptions, limit}, signal)})
    signal.throwIfAborted()
    if (first.session !== session) throw new Error('History page belongs to another session')
    return Object.freeze({first, async *[Symbol.asyncIterator]() {
      for (let page = first;;) {
        signal.throwIfAborted()
        const cursor = page.next
        yield page
        signal.throwIfAborted()
        if (cursor === null) return
        page = await source.readEntries(session, {...filters, cursor, limit}, signal)
        if (page.session !== session || page.revision !== first.revision || page.next === cursor)
          throw new Error('Invalid history snapshot continuation')
      }
    }})
  }
}
