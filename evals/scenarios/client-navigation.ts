import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'client-navigation', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'The packaged desktop opens Home, switches exact applications through the taskbar, supports keyboard dialogs and compact navigation, and preserves history after provider removal.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/client-navigation.ts')
  },
  graders: [{id: 'navigation', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{home: boolean; taskbar: boolean; keyboardDialogs: boolean; nativeBrowserModal: boolean; disclosure: boolean; exactInstances: boolean; removalConfirmed: boolean; historyRetained: boolean;
      narrowLayout: boolean; inferenceCalls: number}>('desktop/result')
    return {status: result.home && result.taskbar && result.keyboardDialogs && result.nativeBrowserModal && result.disclosure && result.exactInstances && result.removalConfirmed && result.historyRetained && result.narrowLayout && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Actual packaged Windows Home, taskbar, keyboard dialogs, update review, both themes, narrow layout and removal preserve installed membership and retained history. No provider inference or live agent quality is measured.',
      evidence: ['desktop/result', 'desktop/initial', 'desktop/unavailable', 'desktop/home-light.png', 'desktop/home-dark.png', 'desktop/agents-light.png', 'desktop/agents-dark.png', 'desktop/work.png', 'desktop/narrow.png', 'desktop/diagnostics.png', 'desktop/history.bundle']}
  }}],
})
