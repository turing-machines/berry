import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'client-navigation', version: '8', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'Home is the pinned startup conversation across navigation, reload and provider loss. Other views retain their drafts and all four taskbar positions; removal preserves history.',
  async run(context) {
    // Qualification intentionally strips real credentials. The navigation
    // fixture needs prepared defaults but asserts zero model dispatches.
    const previous = process.env.OPENROUTER_API_KEY
    process.env.OPENROUTER_API_KEY = 'controlled-navigation-no-inference'
    try {
      const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
      await desktop.run('evals/journeys/client-navigation.ts')
    } finally {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY
      else process.env.OPENROUTER_API_KEY = previous
    }
  },
  graders: [{id: 'navigation', version: '7', required: true, async assess(evidence) {
    const initial = await evidence.json<{home: {instanceId: string}}>('desktop/initial')
    const retired = await evidence.json<{callbacks: number; errors: string[]}>('desktop/retired-browser-layout')
    const notices = await evidence.json<{items: {title: string; dismissed: boolean}[]}>('desktop/notifications')
    const result = await evidence.json<{home: boolean; homeInstance: string; taskbar: boolean; utilitiesAfterViews: boolean; directSwitching: boolean; overflow: boolean; notificationOverlay: boolean; keyboardDialogs: boolean; nativeBrowserModal: boolean; disclosure: boolean; exactInstances: boolean; removalConfirmed: boolean; historyRetained: boolean; historySearch: boolean;
      taskbarPositions: string[]; taskbarPreferenceRetained: boolean; narrowLayout: boolean; inferenceCalls: number}>('desktop/result')
    return {status: retired.callbacks > 0 && retired.errors.length === 0 && result.home && !!result.homeInstance && result.homeInstance === initial.home.instanceId && result.taskbar && result.utilitiesAfterViews && result.directSwitching && result.overflow && result.notificationOverlay && notices.items.some(item => item.title === 'Navigation reminder' && item.dismissed) && result.taskbarPositions.join(',') === 'left,top,right,bottom' && result.taskbarPreferenceRetained && result.keyboardDialogs && result.nativeBrowserModal && result.disclosure && result.exactInstances && result.removalConfirmed && result.historyRetained && result.historySearch && result.narrowLayout && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Home retains its identity; open views stay directly reachable with scrolling on narrow screens. Utilities follow the views. Notifications open separately, preserve drafts and focus, retain the unread marker across reload, and dismiss through the original feed. History offers search once it holds more than four items. Four taskbar edges, native Browser modal visibility and removal retain history. No provider inference or live agent quality is measured.',
      evidence: ['desktop/result', 'desktop/initial', 'desktop/notifications', 'desktop/unavailable', 'desktop/home-light.png', 'desktop/home-dark.png', 'desktop/agents-light.png', 'desktop/agents-dark.png', 'desktop/work.png', 'desktop/narrow.png', 'desktop/diagnostics.png', 'desktop/taskbar-left.png', 'desktop/taskbar-top.png', 'desktop/taskbar-right.png', 'desktop/taskbar-bottom.png', 'desktop/taskbar-narrow-left.png', 'desktop/taskbar-narrow-top.png', 'desktop/taskbar-narrow-right.png', 'desktop/taskbar-narrow-bottom.png', 'desktop/taskbar-short.png', 'desktop/history.bundle']}
  }}],
})
