import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'life-history-windows', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 900000, evidenceBytes: 67108864,
  description: 'Ten thousand originals on the frozen machine implementation and packaged Windows Node: automatic projection, full ranking, current source access, exact original spans, append paging and persistent restart. Independent of unresolved Linux-native failures; no live-model or user-flow claim.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/life-history-platform.ts')
  },
  graders: [{id: 'windows-ten-thousand-record-mechanisms', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    return {status: result.records === 10000 && result.sources === 100 && result.exactProbes === 100
      && result.queries.length === 105 && result.queryProjectionReads === 0 && result.restartOriginalReads === 0
      && result.deniedSourceExcluded && result.incremental && result.changedQueryRefused && result.stableAppendPaging ? 'pass' : 'fail',
      explanation: 'Full Windows mechanism assertions. Latency and natural-question recall are observations; this does not repair or waive retained Linux-native failures.',
      evidence: ['desktop/result']}
  }}],
})
