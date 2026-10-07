import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'presentation-foundation', version: '2', boundary: 'desktop', modelMode: 'controlled',
  description: 'Optional Conversation, graphical and finite output share the packaged frame and exact work across independent windows and renderer switches.',
  timeoutMs: 360000, evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/presentation-foundation.ts')
  },
  graders: [{id: 'owners', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{sameWork: boolean; independentDrafts: boolean; graphicsOnly: boolean; finiteOutput: boolean;
      inputCount: number; narrowDraft: boolean}>('desktop/result')
    return {status: result.sameWork && result.independentDrafts && result.graphicsOnly && result.finiteOutput && result.inputCount === 1 && result.narrowDraft ? 'pass' : 'fail',
      explanation: 'One admitted conversation input, retained work and independent drafts while changing views; graphics and finite output need no composer. Controlled providers do not establish external harness attachment or live model quality.',
      evidence: ['desktop/result', 'desktop/dual.png', 'desktop/independent.png', 'desktop/graphics.png', 'desktop/finite.png', 'desktop/narrow.png', 'desktop/controlled-history.bundle']}
  }}],
})
