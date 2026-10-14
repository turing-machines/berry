import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'consumer-presentation', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'The same code and long-answer consumer in an ordinary native conversation, with complete copying and passive call inspection. Private profile and controlled provider.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/consumer-presentation.ts')
  },
  graders: [{id: 'presentation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{native: boolean; code: boolean; answer: boolean; privateModelDetails: boolean; requests: number}>('desktop/presentation-result')
    return {status: result.native && result.code && result.answer && result.privateModelDetails && result.requests === 1 ? 'pass' : 'fail',
      explanation: 'An ordinary native agent and controlled model reach the same code and prose components as ACP. Full clipboard bytes survive a folded preview; private model input/results remain filtered by the public observation owner.',
      evidence: ['desktop/presentation-result', 'desktop/native-presentation.png', 'desktop/native-call.png', 'desktop/controlled-history.bundle']}
  }}],
})
