import {defaultSearchLimit, type HistorySearch, type SearchResult} from '../../runtime/control/history-search.ts'
import {HistorySnapshot} from '../../runtime/control/history-snapshot.ts'
import {decodePosition} from '../../runtime/control/history-page.ts'
import {findHistoryText} from '../../runtime/observations/history-text.ts'

// The local supplier scans a bounded snapshot. An incomplete scan cannot
// certify coverage through the last accepted revision.
export const searchHistory: HistorySearch = async (source, query, signal) => {
  const matches: SearchResult['matches'][number][] = [], coverage: SearchResult['coverage'][number][] = []
  for (const session of query.sessionIds) {
    const snapshot = await HistorySnapshot.open(source, {sessionId: session}, signal)
    let pages = 0, through = snapshot.first.revision
    const start = matches.length
    for await (const page of snapshot) {
      for (const entry of page.entries) {
        const text = await findHistoryText(source, session, entry, query.query, signal)
        if (text === undefined || matches.length >= (query.limit ?? defaultSearchLimit)) continue
        const index = text.indexOf(query.query)
        matches.push({session, position: entry.position, excerpt: text.slice(Math.max(0, index - 96), index + query.query.length + 96)})
      }
      if (++pages === 16 && page.next !== null) {
        // A page may end inside a commit. Only complete revisions can be
        // certified by indexedThrough, including for matches on the last page.
        through = decodePosition({sessionId: session, cursor: page.next}).revision - 1
        while (matches.length > start && decodePosition({sessionId: session, from: matches.at(-1)!.position}).revision > through) matches.pop()
        break
      }
    }
    coverage.push({session, revision: snapshot.first.revision, indexedThrough: through || null})
  }
  return {matches, coverage}
}
