import {scenario} from '../scenario.ts'
import {historySearchResearch} from '../fixtures/history-search-research.ts'

export default scenario({id: 'history-search-research', version: '1', boundary: 'contract', modelMode: 'controlled',
  timeoutMs: 120000, evidenceBytes: 2097152,
  description: 'Isolated standard SQLite FTS5 versus pre-tokenized JavaScript BM25 on ten thousand synthetic originals. Engine measurements only; no platform, semantic or production qualification.',
  async run(context) {await context.evidence.json('result', await historySearchResearch(context.signal))},
  graders: [{id: 'engine-mechanisms', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result')
    return {status: result.dataset.records === 10000 && result.exactProbes === 100 && result.filteredHits === 16 ? 'pass' : 'fail',
      explanation: 'Import, exact-text probes, result filtering, incremental indexing and reopen assertions only. Relevance and latency are observations.', evidence: ['result']}
  }}],
})
