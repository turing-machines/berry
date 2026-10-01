import {readFile} from 'node:fs/promises'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {presentationGrader, presentationDevelopmentGrader} from '../graders/presentations.ts'
import {scenario} from '../scenario.ts'

export default scenario({
  id: 'presentations', version: '2', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 7200000, evidenceBytes: 268435456,
  description: 'The shipped developer builds an agentic presentation editor, then a user creates, edits, exports and restores a real presentation.',
  async run(context) {
    const goal = await readFile(new URL('./presentations/goal.md', import.meta.url), 'utf8')
    await context.evidence.text('goal', goal)
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/presentations.ts', {goal})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), presentationDevelopmentGrader, presentationGrader],
})
