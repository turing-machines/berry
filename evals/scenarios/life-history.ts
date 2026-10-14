import {scenario} from '../scenario.ts'
import {lifeRetrieval} from '../fixtures/life-history-retrieval.ts'
import {largeLifeHistory as lifeHistory, largeLifeHistoryVersion as lifeHistoryVersion, largeLifeSources as lifeSources, largeLifeCases as lifeCases} from '../fixtures/life-history-large.ts'

export default scenario({id: 'life-history', version: '2', boundary: 'contract', modelMode: 'controlled', timeoutMs: 900000,
  evidenceBytes: 33554432, description: 'Ten thousand fictional original notes across 100 conversations and 25 life areas: automatic projection, global retrieval, original provenance, permission filtering, incremental updates and restart. Natural-question BM25 quality is reported separately from mechanism assertions.',
  async run(context) {
    await context.evidence.json('dataset', {version: lifeHistoryVersion, sources: lifeSources, records: lifeHistory()})
    await context.evidence.json('oracle', lifeCases)
    await context.evidence.json('result', await lifeRetrieval(context.signal))
  },
  graders: [{id: 'automatic-ten-thousand-record-mechanisms', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result')
    return {status: result.records === 10000 && result.exactProbes === 100 && result.restartOriginalReads === 0 && result.deniedSourceExcluded && result.incremental && result.stableAppendPaging ? 'pass' : 'fail',
      explanation: 'Mechanism grade only. Natural-question recall is an observed baseline, not guaranteed semantic understanding.', evidence: ['dataset', 'oracle', 'result']}
  }}],
})
