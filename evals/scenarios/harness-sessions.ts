import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-sessions', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 300000, evidenceBytes: 134217728,
  description: 'Packaged desktop Home selects an existing native ACP conversation through the shipped library, opens its original project and inert history, continues it once, and reopens the same Berry instance. Controlled inference and independent native peer.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/harness-sessions.ts')
  },
  graders: [{id: 'native-session-selection', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{sameInstance: boolean; imported: boolean; native: string; prompts: number; created: number; openings: number; errors: string[]}>('desktop/result')
    return {status: result.sameInstance && result.imported && result.native === 'outside-berry' && result.prompts === 1
      && result.created === 0 && result.openings === 2 && result.errors.length === 0 ? 'pass' : 'fail',
      explanation: 'Actual packaged UI, authored list/open routines, scoped provenance, native process and retained History. This controlled case does not certify a real provider or live Home model quality.',
      evidence: ['desktop/result', 'desktop/imported.png', 'desktop/continued.png', 'desktop/native-trace', 'desktop/selection-history.bundle']}
  }}],
})
