import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-workflows', version: '15', boundary: 'desktop', modelMode: 'live', timeoutMs: 1200000,
  evidenceBytes: 134217728,
  description: 'An explicitly selected installed native harness performs independently graded file work through the packaged client, continues after restart, honors negotiated attachment support and stops an actual delayed effect. Uses the native account and an isolated Berry workspace.',
  async run(context) {
    if (!context.desktop) throw new Error('A completed Windows distribution is required')
    const input = context.input as {nativeHome?: string}
    const desktop = await DesktopDriver.open(context, {credentials: [], ...(input.nativeHome ? {nativeHome: input.nativeHome} : {})})
    await desktop.run('evals/journeys/harness-workflows.ts', context.input)
  },
  graders: [{id: 'native-workflow', version: '4', required: true, async assess(evidence) {
    const opening=await evidence.json<{documentPreserved:boolean;idle:boolean;timings:{readyMs:number;firstTextMs:number}[]}>('desktop/opening-latency')
    const feed=await evidence.json<{rows:unknown[];windows:number}>('desktop/conversation-feed')
    const result = await evidence.json<{fileWork: boolean; continued: boolean; attachmentChecked: boolean; cancelled: boolean; lateEffectAbsent: boolean; uncertainContinuationRefused: boolean; accountRetained: boolean}>('desktop/result')
    const ui=await evidence.json<{rendered:boolean;reloaded:boolean;answered:boolean}>('desktop/catalog-ui')
    return {status: opening.documentPreserved && opening.idle && opening.timings.length === 2 && opening.timings.every(item=>item.readyMs<5000)
      && feed.rows.length > 0 && feed.windows > 0 && ui.rendered && ui.reloaded && ui.answered && result.fileWork === true && result.continued === true && result.attachmentChecked === true
      && result.cancelled === true && result.lateEffectAbsent === true && result.uncertainContinuationRefused === true
      && result.accountRetained === true ? 'pass' : 'fail',
      explanation: 'Actual native file effects, same-instance continuation, negotiated attachment behavior, cancellation and absence of the delayed file are independently observed. Other OS profiles and arbitrary task quality remain separate.',
      evidence: ['desktop/selection', 'desktop/file-work', 'desktop/continued', 'desktop/attachment', 'desktop/catalog-ui','desktop/catalog-ui.png','desktop/cancelled', 'desktop/cancel-continuation', 'desktop/result', 'desktop/history.bundle','desktop/conversation-feed']}
  }}],
})
