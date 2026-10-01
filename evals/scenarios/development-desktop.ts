import {trajectoryGrader} from '../graders/trajectory.ts'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({
  id: 'development-desktop', version: '2', boundary: 'desktop', modelMode: 'live', timeoutMs: 3600000, evidenceBytes: 268435456,
  description: 'A user requests a calorie application, then uploads real photos through its UI and verifies the process/agent chain and restart persistence.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/development.mjs')
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'application-product', version: '2', required: true, async assess(evidence) {
    const report = await evidence.json<{status: string; checks?: string[]}>('desktop/application/report.json')
    const chain = await evidence.json<{uploads: unknown[]; trace: {chains: unknown[]}}>('desktop/application/chain.json')
    return {status: report.status === 'passed' && chain.uploads.length === 2 && chain.trace.chains.length >= 2 ? 'pass' : 'fail',
      explanation: 'User delivery, actual uploaded photo inference, authored process routing and persistence must all have recorded witnesses. Visual polish still requires a separately declared review.',
      evidence: ['desktop/application/report.json', 'desktop/application/chain.json', 'desktop/history.bundle', 'desktop/food-photo.jpg']}
  }}],
})
