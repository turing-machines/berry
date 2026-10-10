import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'higgsfield', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'Higgsfield catalog setup, shared OAuth UI, exact predecessor Tools and configured Reset without provider login or paid generation.',
  evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/higgsfield.ts')
  },
  graders: [{id: 'higgsfield-setup', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    return {status: ['catalog', 'sharedUI', 'restarted', 'resetRetained', 'permissionsPreserved', 'targetsPreserved', 'noProviderGrantCreated'].every(k => result[k] === true) ? 'pass' : 'fail',
      explanation: 'The real packaged component is configured and restored through the existing owners. This witness performs no provider login or generation.',
      evidence: ['desktop/result', 'desktop/higgsfield.png', 'desktop/history.bundle']}
  }}],
})
