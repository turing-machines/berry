import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'website-layout', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Inspect exact retained website HTML at desktop and mobile widths without rerunning authoring or media generation.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/website-layout.ts', context.input)
  },
  graders: [{id: 'visible-sections', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; soundToggle: boolean; observations: {width: number}[]}>('desktop/result')
    return {status: result.passed && result.soundToggle && [1440, 390].every(width => result.observations.filter(item => item.width === width).length === 7) ? 'pass' : 'fail',
      explanation: 'Every heading is visible within its viewport; retained document layout and sound toggle work. Original serving and authoring are separate evidence.', evidence: ['desktop/result', 'desktop/viewport/390/3.png']}
  }}],
})
