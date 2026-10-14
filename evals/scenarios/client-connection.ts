import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'client-connection', version: '1', boundary: 'desktop', modelMode: 'none',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Opening Agents during initial identity verification retains the connection, conversation and unsent draft.',
  async run(context) {
    const previous = process.env.OPENROUTER_API_KEY
    process.env.OPENROUTER_API_KEY = 'controlled-connection-no-inference'
    try {
      const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
      await desktop.run('evals/journeys/client-connection.ts')
    } finally {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = previous
    }
  },
  graders: [{id: 'connection', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{held: boolean; identityRetained: boolean; draftRetained: boolean; noInference: boolean}>('desktop/result')
    return {status: result.held && result.identityRetained && result.draftRetained && result.noInference ? 'pass' : 'fail',
      explanation: 'An actual delayed catalog response overlaps navigation in the packaged renderer; no replacement conversation or inference is admitted.',
      evidence: ['desktop/result', 'desktop/connected.png', 'desktop/history.bundle']}
  }}],
})
