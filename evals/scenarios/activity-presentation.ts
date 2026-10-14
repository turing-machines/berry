import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'activity-presentation', version: '3', boundary: 'desktop', modelMode: 'none',
  timeoutMs: 120000, evidenceBytes: 33554432,
  description: 'Retained literal activity and canonical ACP reports use one passive collapsed consumer in the actual Windows package. No user profile or model requests.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/activity-presentation.ts')
  },
  graders: [{id: 'activity', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    const checks = ['retainedActivity', 'commonReports', 'foldedCode', 'exactCopy', 'compactHeaders', 'journalRows', 'joinedStatuses', 'singleDisclosure', 'foldedOutputAndDiff', 'reload', 'immutableHistory']
    return {status: checks.every(key => result[key] === true) && result.narrowOverflow === false ? 'pass' : 'fail',
      explanation: 'Saved text-only activity and typed commands reach the common report and Code consumers, with bounded headings, exact copy, reload and unchanged History.',
      evidence: ['desktop/result', 'desktop/activity-compact.png', 'desktop/activity-compact-dark.png', 'desktop/retained-command.png', 'desktop/current-command-narrow.png']}
  }}],
})
