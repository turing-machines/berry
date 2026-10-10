import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {setTimeout as delay} from 'node:timers/promises'

export default scenario({id: 'higgsfield', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 360000,
  description: 'Higgsfield browser and CLI-import setup, shared UI, exact predecessor Tools and configured Reset without provider login or paid generation.',
  evidenceBytes: 67108864,
  async run(context) {
    await delay(20000, undefined, {signal: context.signal})
    try {
      const desktop = await DesktopDriver.open(context, {credentials: []})
      await desktop.run('evals/journeys/higgsfield.ts')
    } finally {await delay(20000)}
  },
  graders: [{id: 'higgsfield-setup', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    return {status: ['catalog', 'sharedUI', 'restarted', 'resetRetained', 'permissionsPreserved', 'targetsPreserved', 'noProviderGrantCreated', 'cliImportUI', 'invalidImportRefused', 'transientInputCleared', 'cliResetRetained'].every(k => result[k] === true) ? 'pass' : 'fail',
      explanation: 'The real packaged component restores both login profiles and refuses malformed import without custody or History disclosure. This witness performs no valid token import, provider login or generation.',
      evidence: ['desktop/result', 'desktop/higgsfield.png', 'desktop/higgsfield-cli.png', 'desktop/history.bundle']}
  }}],
})
