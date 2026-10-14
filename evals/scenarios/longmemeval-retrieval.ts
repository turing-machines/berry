import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {downloadLongMemEval, longMemEvalRetrieval, longMemEvalSource, longMemEvalArms} from '../fixtures/longmemeval-retrieval.ts'

export default scenario({id: 'longmemeval-retrieval', version: '1', boundary: 'contract', modelMode: 'none',
  timeoutMs: 600000, evidenceBytes: 33554432,
  description: 'All 500 official cleaned LongMemEval Small full haystacks, hash-pinned. Shared Berry lexical ranking and 2048-byte projection; bare, dated and dated-round ablations under the same top-16 passage bound. Retrieval only: no Home, dense retrieval, answer judge or production-readiness claim.',
  async run(context) {
    const path = join(context.directory, longMemEvalSource.file)
    await context.evidence.json('dataset', await downloadLongMemEval(path, context.signal))
    const result = await longMemEvalRetrieval(path, context.signal, completed => {
      if (completed % 25 === 0) context.log.emit('info', 'evaluation.longmemeval', {count: completed, values: 500})
    })
    await context.evidence.json('result', result)
  },
  graders: [{id: 'complete-independent-retrieval-baseline', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Awaited<ReturnType<typeof longMemEvalRetrieval>>>('result')
    const complete = result.queries === 500 && result.source.sha256 === longMemEvalSource.sha256
      && longMemEvalArms.every(arm => result.results.filter(item => item.arm === arm).length === 500)
      && result.results.every(item => item.returnedBytes <= 32768 && item.hits.length <= 16)
    const metrics: Record<string, number> = {queries: result.queries}
    for (const arm of longMemEvalArms) {
      const rows = result.results.filter(item => item.arm === arm && !item.abstention)
      for (const key of ['sessionRecall', 'turnRecall', 'sessionNdcg', 'turnNdcg'] as const) {
        const observed = rows.flatMap(item => item[key] === null ? [] : [item[key]!])
        metrics[arm + '/' + key] = observed.reduce((a, b) => a + b, 0) / observed.length
      }
      metrics[arm + '/completeTurns'] = rows.filter(item => item.completeTurns).length
      metrics[arm + '/answerableQuestions'] = rows.length
      metrics[arm + '/abstentionQuestions'] = result.results.filter(item => item.arm === arm && item.abstention).length
    }
    return {status: complete ? 'pass' : 'fail', metrics, evidence: ['dataset', 'result'],
      explanation: 'Pass establishes completion, pinned full-history inputs and bounds, not a quality threshold. Recall/nDCG use deduplicated original turn/session identities among the top sixteen spans. A retrieved chunk credits its labeled whole turn; this can overstate exact answer-bearing-span retrieval. Abstention rows are retained separately and cannot establish correct abstention without a reader.'}
  }}],
})
