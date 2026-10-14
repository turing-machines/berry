import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {DatabaseSync} from 'node:sqlite'
import {lexicalDocument, lexicalScore, lexicalTokens} from '../../machine/retrieval.ts'
import {largeLifeHistory, largeLifeHistoryVersion, largeLifeCases, largeLifeSources} from './life-history-large.ts'

const distribution = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const quantile = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!
  return {samples: values.length, minimum: sorted[0]!, p50: quantile(.5), p95: quantile(.95), p99: quantile(.99), maximum: sorted.at(-1)!}
}

// Engine-only research. This does not instantiate Berry's projection, caller
// authority, original verification, Content cursors or background lifecycle.
export async function historySearchResearch(signal: AbortSignal) {
  const records = largeLifeHistory(), cases = largeLifeCases, limit = 16
  const directory = await mkdtemp(join(tmpdir(), 'berry-search-research-')), path = join(directory, 'search.sqlite')
  let db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE documents(rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, source TEXT NOT NULL, text TEXT NOT NULL);
      CREATE VIRTUAL TABLE search USING fts5(text, content='documents', content_rowid='rowid', tokenize='unicode61 tokenchars _');
      CREATE TRIGGER documents_insert AFTER INSERT ON documents BEGIN
        INSERT INTO search(rowid, text) VALUES(new.rowid, new.text);
      END;`)
    const insert = db.prepare('INSERT INTO documents(id, source, text) VALUES(?, ?, ?)')
    const began = performance.now()
    for (let start = 0; start < records.length; start += 64) {
      signal.throwIfAborted()
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const record of records.slice(start, start + 64)) insert.run(record.id, record.source, record.text)
        db.exec('COMMIT')
      } catch (error) {db.exec('ROLLBACK'); throw error}
    }
    const indexMs = performance.now() - began
    db.exec("INSERT INTO search(search, rank) VALUES('integrity-check', 1); PRAGMA wal_checkpoint(TRUNCATE)")
    const databaseBytes = (await stat(path)).size
    assert.equal(Number(db.prepare('SELECT count(*) AS count FROM documents').get()!.count), 10000)
    const sql = `SELECT documents.id AS id, -search.rank AS score FROM search
      JOIN documents ON documents.rowid=search.rowid WHERE search MATCH ? ORDER BY search.rank, documents.id LIMIT ?`
    const statement = db.prepare(sql)
    const expression = (query: string) => [...new Set(lexicalTokens(query))].map(term => '"' + term.replaceAll('"', '""') + '"').join(' OR ')
    const fts = (query: string) => statement.all(expression(query), limit) as {id: string; score: number}[]
    const firstBegan = performance.now(), firstHits = fts(cases[0]!.question), firstQueryMs = performance.now() - firstBegan
    assert.ok(firstHits.length)

    // Comparison baseline: one pre-tokenized JS document set; exact scoring
    // still scans it on each query. This is a measurement, not a product cache.
    const parseBegan = performance.now(), documents = records.map(record => lexicalDocument(record.text))
    const parseMs = performance.now() - parseBegan, observedRss = process.memoryUsage().rss
    const totalTokens = documents.reduce((sum, document) => sum + document.length, 0)
    const js = (query: string) => {
      const terms = [...new Set(lexicalTokens(query))], frequency = new Map<string, number>()
      for (const term of terms) frequency.set(term, documents.reduce((count, document) => count + Number(document.counts.has(term)), 0))
      const statistics = {documents: documents.length, tokens: totalTokens, frequency}
      return documents.map((document, index) => ({id: records[index]!.id, score: lexicalScore(document, terms, statistics)}))
        .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, limit)
    }
    const run = (query: (text: string) => {id: string; score: number}[]) => {
      const times: number[] = [], questions = cases.map(item => {
        signal.throwIfAborted()
        const started = performance.now(), hits = query(item.question)
        times.push(performance.now() - started)
        const retrieved = new Set(hits.map(hit => hit.id)), found = item.relevant.filter(id => retrieved.has(id)).length
        const dcg = hits.reduce((sum, hit, index) => sum + (item.relevant.includes(hit.id) ? 1 / Math.log2(index + 2) : 0), 0)
        const ideal = item.relevant.slice(0, limit).reduce((sum, _, index) => sum + 1 / Math.log2(index + 2), 0)
        return {id: item.id, group: item.group, recall: found / item.relevant.length, ndcg: dcg / ideal, hits}
      })
      const summarize = (selection: typeof questions) => ({questions: selection.length,
        recall: selection.reduce((sum, item) => sum + item.recall, 0) / selection.length,
        ndcg: selection.reduce((sum, item) => sum + item.ndcg, 0) / selection.length,
        complete: selection.filter(item => item.recall === 1).length})
      return {queryMs: distribution(times), core: summarize(questions.filter(item => !item.id.startsWith('archive-'))),
        archive: summarize(questions.filter(item => item.id.startsWith('archive-'))), questions}
    }
    const ftsResult = run(fts), jsResult = run(js)
    const repeated: number[] = []
    for (let repeat = 0; repeat < 4; repeat++) for (const item of cases) {
      signal.throwIfAborted()
      const started = performance.now(); fts(item.question); repeated.push(performance.now() - started)
    }
    const probes = largeLifeSources.map(source => records.find(record => record.source === source.id)!)
    for (const probe of probes) assert.ok(fts(probe.text).some(hit => hit.id === probe.id), probe.id)
    // Filter before LIMIT, using SQL parameters. BM25 statistics remain global;
    // this checks result exclusion, not permission-isolated scoring.
    const denied = largeLifeSources.filter(source => source.base === 'travel').map(source => source.id)
    const filtered = db.prepare(`SELECT documents.id AS id, documents.source AS source FROM search
      JOIN documents ON documents.rowid=search.rowid WHERE search MATCH ?
      AND documents.source NOT IN (${denied.map(() => '?').join(',')}) ORDER BY search.rank, documents.id LIMIT ?`)
      .all(expression('cycle final'), ...denied, limit) as {id: string; source: string}[]
    assert.equal(filtered.length, limit); assert.ok(filtered.every(hit => !denied.includes(hit.source)))
    const appendBegan = performance.now()
    insert.run('research-append', 'reflection', 'A new original orchid followup remains discoverable after incremental indexing.')
    const appendMs = performance.now() - appendBegan
    assert.equal(fts('orchid followup')[0]!.id, 'research-append')
    db.close(); db = new DatabaseSync(path)
    const reopenBegan = performance.now(), reopened = db.prepare(sql).all(expression('orchid followup'), limit)
    const firstAfterReopenMs = performance.now() - reopenBegan
    assert.equal(reopened[0]!.id, 'research-append')
    return {scope: 'engine-only', dataset: {version: largeLifeHistoryVersion, records: records.length, sources: largeLifeSources.length,
      sha256: createHash('sha256').update(records.map(record => JSON.stringify(record)).join('\n') + '\n').digest('hex')},
      environment: {node: process.version, sqlite: String(db.prepare('SELECT sqlite_version() AS version').get()!.version),
        platform: process.platform, architecture: process.arch}, limit, indexMs, databaseBytes, firstQueryMs, appendMs,
      firstAfterReopenMs, exactProbes: probes.length, filteredHits: filtered.length,
      fts5: {...ftsResult, repeatedQueryMs: distribution(repeated)}, pretokenizedJsBm25: {...jsResult, parseMs, observedRss},
      limitations: ['Synthetic English corpus; 75 archive questions explicitly identify source/topic/year.',
        'SQLite unicode61 and its IDF formula differ from the JS BM25 formula.',
        'FTS5 corpus statistics include denied documents even when SQL excludes their results.',
        'Reopening is not an OS-cache-cold measurement. RSS is one observation, not a measured peak.',
        'No platform ingestion, authorization lifecycle, source-byte verification, stable cursor, live model or vector retrieval is exercised.']}
  } finally {db.close(); await rm(directory, {recursive: true, force: true})}
}
