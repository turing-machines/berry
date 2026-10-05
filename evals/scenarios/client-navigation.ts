import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'client-navigation', version: '3', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'The packaged desktop switches exact agent instances, retains all four taskbar positions, supports keyboard dialogs and compact navigation, and preserves history after provider removal.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/client-navigation.ts')
  },
  graders: [{id: 'navigation', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<{home: boolean; taskbar: boolean; keyboardDialogs: boolean; nativeBrowserModal: boolean; disclosure: boolean; exactInstances: boolean; removalConfirmed: boolean; historyRetained: boolean;
      taskbarPositions: string[]; taskbarPreferenceRetained: boolean; narrowLayout: boolean; inferenceCalls: number}>('desktop/result')
    return {status: result.home && result.taskbar && result.taskbarPositions.join(',') === 'left,top,right,bottom' && result.taskbarPreferenceRetained && result.keyboardDialogs && result.nativeBrowserModal && result.disclosure && result.exactInstances && result.removalConfirmed && result.historyRetained && result.narrowLayout && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Taskbar placement and reload preserve drafts and exact instances. Four edges fit wide and narrow layouts; a short side panel keeps the selected view visible. Navigation, dialogs and removal retain history. No provider inference or live agent quality is measured.',
      evidence: ['desktop/result', 'desktop/initial', 'desktop/unavailable', 'desktop/home-light.png', 'desktop/home-dark.png', 'desktop/agents-light.png', 'desktop/agents-dark.png', 'desktop/work.png', 'desktop/narrow.png', 'desktop/diagnostics.png', 'desktop/taskbar-left.png', 'desktop/taskbar-top.png', 'desktop/taskbar-right.png', 'desktop/taskbar-bottom.png', 'desktop/taskbar-narrow-left.png', 'desktop/taskbar-narrow-top.png', 'desktop/taskbar-narrow-right.png', 'desktop/taskbar-narrow-bottom.png', 'desktop/taskbar-short.png', 'desktop/history.bundle']}
  }}],
})
