import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'local-services', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'Packaged local sites load external web dependencies; exact service replacement preserves independent copies and terminal services leave the taskbar.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/local-services.ts')
  },
  graders: [{id: 'local-services', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{external: boolean; replaced: boolean; independent: boolean; terminalHidden: boolean; historyRetained: boolean; samePort: boolean; restarted: boolean}>('desktop/result')
    return {status: result.external && result.replaced && result.independent && result.terminalHidden && result.historyRetained && result.samePort && result.restarted ? 'pass' : 'fail',
      explanation: 'Actual packaged browser font/CSS/script/fetch/worker behavior, service replacement, same-port process cleanup, retained history and taskbar lifecycle were checked without model inference.',
      evidence: ['desktop/result', 'desktop/dependencies', 'desktop/services', 'desktop/local-site.png', 'desktop/stopped.png', 'desktop/history.bundle']}
  }}],
})
