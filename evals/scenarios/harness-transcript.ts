import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-transcript', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 300000, evidenceBytes: 134217728,
  description: 'Actual packaged feed presents 1203 original ACP messages in the shared style, pages automatically in both directions and continues the same native session once. No native model inference.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/harness-transcript.ts')
  },
  graders: [{id: 'shared-native-history', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{messages: number; commonStyle: boolean; automaticPaging: boolean; noReplay: boolean; errors: string[]}>('desktop/result')
    return {status: result.messages === 1203 && result.commonStyle && result.automaticPaging && result.noReplay && !result.errors.length ? 'pass' : 'fail',
      explanation: 'Original native ordinals, shared message bubbles and roles, automatic scroll paging, and exactly one later explicit prompt on the original session.',
      evidence: ['desktop/result', 'desktop/scroll-samples', 'desktop/first-message.png', 'desktop/fixture-history.bundle']}
  }}],
})
