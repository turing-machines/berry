import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-lifecycle', version: '2', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 600000,
  evidenceBytes: 134217728,
  description: 'Actual discovered native installations open independent conversations and retain messages, refused audio attachments and drafts through launcher removal and explicit re-add. Native metadata inspection is allowed; native inference is not.',
  async run(context) {
    const input = context.input as {nativeHome?: string}
    const desktop = await DesktopDriver.open(context, {credentials: [], ...(input.nativeHome ? {nativeHome: input.nativeHome} : {})})
    await desktop.run('evals/journeys/harness-lifecycle.ts', context.input)
  },
  graders: [{id: 'retained-lifecycle', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{results: {historyRetained: boolean; draftsRetained: boolean; nativeDispatches: number}[]; accountRetained: boolean}>('desktop/result')
    return {status: result.accountRetained && result.results.length > 0 && result.results.every(item => item.historyRetained === true
      && item.draftsRetained === true && item.nativeDispatches === 0) ? 'pass' : 'fail',
      explanation: 'Messages, attachment references, drafts and two distinct instance identities survived explicit removal and re-add through the packaged client. No native inference or update compatibility is inferred.',
      evidence: ['desktop/result', 'desktop/history.bundle']}
  }}],
})
