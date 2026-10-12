import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'video-studio-catalog', version: '4', boundary: 'desktop', modelMode: 'none', timeoutMs: 300000, evidenceBytes: 67108864,
  description: 'The packaged machine retains its selected Video Studio, exact connections and removals across Reset, clears old work and opens a fresh editable conversation without inference.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/video-studio-catalog.ts')
  },
  graders: [{id: 'catalog-after-reset', version: '4', required: true, async assess(evidence) {
    const result = await evidence.json<{before: string; after: string; reset: boolean; sameMachine: boolean; noGeneration: boolean; requirements: string[];
      configurationExact: boolean; agentAvailable: boolean; conversationEditable: boolean; removedAgentAbsent: boolean; oldWorkErased: boolean;
      originalProcessStopped: boolean; resetReadyMs: number}>('desktop/result')
    return {status: result.before === result.after && result.reset && result.sameMachine && result.noGeneration
      && result.configurationExact && result.agentAvailable && result.conversationEditable && result.removedAgentAbsent && result.oldWorkErased
      && result.originalProcessStopped && Number.isFinite(result.resetReadyMs) && result.resetReadyMs > 0
      && ['image.sunburst', 'image.flare', 'video.clip', 'video.music', 'video.sample', 'video.probe', 'video.render', "files.read"].every(name => result.requirements.includes(name)) ? 'pass' : 'fail',
      explanation: 'Actual packaged Reset preserves the complete selected configuration and removed-agent tombstone, clears old instances/drafts, and opens Video Studio in an editable conversation with zero inference. Catalog capture stays independent of installation.',
      evidence: ['desktop/result', 'desktop/before-reset.png', 'desktop/after-reset.png', 'desktop/history.bundle']}
  }}],
})
