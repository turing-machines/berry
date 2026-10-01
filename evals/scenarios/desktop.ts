import {trajectoryGrader} from '../graders/trajectory.ts'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

// Arbitrary user journeys share this lifecycle, but must provide their own
// acceptance criteria. This preset only checks a basic visible conversation.
export default scenario({
  id: 'desktop-conversation', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'First setup and a user conversation in an isolated packaged Windows machine.',
  async run(context) {
    const {prompt, expected, agent = 'assistant'} = context.input
    if (typeof prompt !== 'string' || !prompt || typeof expected !== 'string' || !expected || typeof agent !== 'string') throw new Error('Desktop conversation requires prompt, expected and agent')
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/conversation.ts', {prompt, expected, agent})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'visible-answer', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{expected: string; text: string}>('desktop/result')
    const restart = await evidence.json<{before: string; after: string}>('desktop/restart')
    const errors = await evidence.json<unknown[]>('desktop/diagnostics')
    return {status: result.text.includes(result.expected) && restart.before === restart.after && !errors.length ? 'pass' : 'fail',
      explanation: 'Expected answer is visible after delivery through the desktop composer, with retained machine history. This does not grade application construction.',
      evidence: ['desktop/result', 'desktop/history.bundle', 'desktop/diagnostics', 'desktop/restart']}
  }}],
})
