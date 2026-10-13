import {scenario} from '../scenario.ts'
import {lifeRetrieval} from '../fixtures/life-history-retrieval.ts'
import {lifeHistory, lifeHistoryVersion, lifeSources} from '../fixtures/life-history.ts'
import {lifeCases} from '../fixtures/life-history-cases.ts'

export default scenario({id: 'life-history', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 180000,
  evidenceBytes: 16777216, description: 'One thousand fictional original notes across 25 life areas: automatic projection, bounded retrieval, original provenance, permission filtering, incremental updates and restart. Natural-question BM25 quality is reported separately from mechanism assertions.',
  async run(context) {
    await context.evidence.json('dataset', {version: lifeHistoryVersion, sources: lifeSources, records: lifeHistory()})
    await context.evidence.json('oracle', lifeCases)
    await context.evidence.json('result', await lifeRetrieval(context.signal))
  },
  graders: [{id: 'automatic-thousand-record-mechanisms', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result')
    return {status: result.records === 1000 && result.exactProbes === 100 && result.restartOriginalReads === 0 && result.deniedSourceExcluded && result.incremental ? 'pass' : 'fail',
      explanation: 'Mechanism grade only. Natural-question recall is an observed baseline, not guaranteed semantic understanding.', evidence: ['dataset', 'oracle', 'result']}
  }}],
})
