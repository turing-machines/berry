import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'reset-lifecycle', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'Packaged Windows/WSL process lifetime and machine Reset: idle release, original process cleanup, unchanged setup and usable Home; no inference.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/reset-lifecycle.ts')
  },
  graders: [{id: 'reset-lifecycle', version: '1', required: true, async assess(evidence) {
    const native = await evidence.json<Record<string, unknown>>('desktop/native-lifecycle')
    const ui = await evidence.json<Record<string, unknown>>('desktop/result')
    return {status: ['noIdleRoute', 'exactProcessStopped', 'noReplay'].every(key => native[key] === true)
      && ['automaticHome', 'freshDraft', 'singleDispatch', 'immediateProgress'].every(key => ui[key] === true) ? 'pass' : 'fail',
    explanation: 'Actual shipped native helper releases idle access promptly and stops the original process once; the packaged client completes Reset and returns to Home.',
    evidence: ['desktop/native-lifecycle', 'desktop/reset-timing', 'desktop/result', 'desktop/fresh-home.png']}
  }}],
})
