import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-attachments', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 360000,
  evidenceBytes: 67108864,
  description: 'An isolated packaged desktop sends a small PDF, a streamed PDF and a binary file to one explicitly selected native harness; independent markers, file hashes and inert reopening are checked.',
  async run(context) {
    if (!context.desktop) throw new Error('A completed local desktop distribution is required')
    const input = context.input as {nativeHome?: string}
    const desktop = await DesktopDriver.open(context, {credentials: [], ...(input.nativeHome ? {nativeHome: input.nativeHome} : {})})
    await desktop.run('evals/journeys/harness-attachments.ts', context.input)
  },
  graders: [{id: 'native-attachments', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{pdf: boolean; streamedPDF: boolean; binary: boolean; reopened: boolean; prompts: number}>('desktop/result')
    return {status: result.pdf && result.streamedPDF && result.binary && result.reopened && result.prompts === 1 ? 'pass' : 'fail',
      explanation: 'Native tools read both real PDFs and the binary file; original bytes and markers match, and reopening never dispatches the prompt again.',
      evidence: ['desktop/result', 'desktop/answer', 'desktop/conversation-feed', 'desktop/history.bundle']}
  }}],
})
