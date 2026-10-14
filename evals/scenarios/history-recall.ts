import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'history-recall', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 360000, evidenceBytes: 134217728,
  description: 'The platform automatically indexes a connected native archive. Packaged Home discovers the original session, searches and verifies its span, opens it, continues once and reopens the same instance. No publication or indexing request. Controlled inference and native peer; real preparation, grants, storage, protocol and UI.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/harness-sessions.ts', {history: true})
  },
  graders: [{id: 'original-history-round-trip', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    return {status: result.sameInstance && result.imported && result.verified && result.automatic && result.publicationCalls === 0
      && result.native === 'outside-berry' && result.prompts === 1 && result.created === 0
      && result.openings === 2 && result.errors.length === 0 ? 'pass' : 'fail',
      explanation: 'Actual packaged user journey across automatic history indexing, retrieval, verified source and continuation. Controlled model behavior establishes mechanics, not live model quality.',
      evidence: ['desktop/result', 'desktop/retrieval', 'desktop/retrieved.png', 'desktop/native-trace', 'desktop/selection-history.bundle']}
  }}],
})
