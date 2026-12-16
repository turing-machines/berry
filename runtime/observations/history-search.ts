import {defaultSearchLimit, searchContract, type HistorySearch, type SearchResult} from '../control/history-search.ts'
import {readHistory} from './read-history.ts'
import {decodePosition} from '../control/history-page.ts'
import {capture} from '../memory/value.ts'
import {findHistoryText} from './history-text.ts'

export function historyQueries(search?: HistorySearch) {
  return {read: readHistory, ...(search && {search: verifiedSearch(search)})}
}

// A search supplier nominates matches. Only readable evidence at the original
// position can authorize publishing an excerpt, including after source expiry.
function verifiedSearch(search: HistorySearch): HistorySearch {
  return async (reader, query, signal) => {
    const result = capture(await search(reader, query, signal), 1 << 20) as SearchResult
    searchContract.output(result)
    const {coverage, matches} = result
    const boundaries = new Map(coverage.map(source => [source.session, source]))
    if (coverage.length !== query.sessionIds.length || matches.length > (query.limit ?? defaultSearchLimit)) throw new Error('Invalid search result scope')
    for (const id of query.sessionIds) {
      const source = boundaries.get(id)
      if (!source || source.indexedThrough !== null && source.indexedThrough > source.revision)
        throw new Error('Invalid search coverage')
      const head = await reader.readEntries(id, {limit: 1}, signal)
      if (source.revision > head.revision) throw new Error('Search coverage exceeds retained history')
    }
    for (const hit of matches) {
      const through = boundaries.get(hit.session)?.indexedThrough
      if (!through || decodePosition({sessionId: hit.session, from: hit.position}).revision > through) throw new Error('Search match exceeds coverage')
      const page = await reader.readEntries(hit.session, {from: hit.position, limit: 1}, signal)
      const entry = page.entries[0]
      if (entry?.position !== hit.position || !await findHistoryText(reader, hit.session, entry, hit.excerpt, signal))
        throw new Error('Search excerpt is unavailable at its source')
    }
    return result
  }
}
