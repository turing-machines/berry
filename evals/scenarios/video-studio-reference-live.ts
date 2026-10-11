import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {validateInput, type ReferenceTrial, type ReferenceResult} from '../journeys/video-studio-reference-live.ts'

export default scenario({id: 'video-studio-reference-live', version: '3', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 5400000, evidenceBytes: 1073741824, assessmentTimeoutMs: 120000,
  description: 'Upload an explicitly pinned original reference through Conversation UI, request a film, answer status during real background generation, play the retained edit and restore the same instance without replay.',
  async run(context) {
    const input = context.input as ReferenceTrial
    validateInput(input)
    const desktop = await DesktopDriver.open(context, {credentials: [], observerCredentials: ['OPENROUTER_API_KEY', 'GEMINI_API_KEY', ...(input.higgsfield ? ['HIGGSFIELD_CLI_SECRET'] : [])],
      assembly: {path: 'assemblies/assistant/machine.yaml', budgetUSD: input.budgetUSD}})
    await desktop.run('evals/journeys/video-studio-reference-live.ts', input)
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'original-reference-film', version: '2', required: true,
    async assess(evidence) {
      const r = await evidence.json<ReferenceResult>('desktop/result')
      return {status: r.uploads === 1 && r.reference.sha256 === r.expected.sha256 && r.reference.bytes === r.expected.bytes
        && r.seconds === r.requestedSeconds && Math.abs(r.playbackSeconds - r.requestedSeconds) < 0.1
        && r.samples > 0 && r.imageDelivered && r.statusWhilePending && r.workers === 1 && r.restoredWithoutGeneration
        && r.imageSelections.length > 0 && r.imageSelections.every(item => ['sunburst_final', 'flare_final'].includes(item.profile) && item.quality === 'max') ? 'pass' : 'fail',
      explanation: 'Original reference bytes, actual planner image input, responsive conversation, one admitted production, real decoded film and inert restoration were checked. This does not grade motion, soundtrack similarity or artistic quality.',
      evidence: ['desktop/result', 'desktop/trace', 'desktop/status', 'desktop/reference', 'desktop/project', 'desktop/image-selections', 'desktop/film.mp4', 'desktop/usage', 'desktop/history.bundle']}
    }}],
})
