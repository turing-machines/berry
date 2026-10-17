import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

type Look = {homeFill: string; bar: string; typeface: string}

export default scenario({id: 'client-styles', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 33554432,
  description: 'Packaged client styles: Berry and Minimalism each draw light and dark. Minimalism marks selection by ink, not a fill, lays the window bar flat and sets its own typeface; the choice survives a reload.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/client-styles.ts')
  },
  graders: [{id: 'styles', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{berry: Look; berrySettings: string; minimalSettings: string; minimalBand: {settings: boolean}; light: Look; dark: Look; reloaded: Look; restored: Look}>('desktop/result')
    const clear = 'rgba(0, 0, 0, 0)'
    const minimal = (look: Look) => look.homeFill === clear && look.bar === clear && /^Inter\b/.test(look.typeface)
    return {status: result.berry.homeFill !== clear && result.berrySettings !== clear && /gradient/.test(result.berry.bar)
      && result.minimalSettings === clear && result.minimalBand.settings && minimal(result.light) && minimal(result.dark) && minimal(result.reloaded)
      && /gradient/.test(result.restored.bar) && result.restored.homeFill !== clear ? 'pass' : 'fail',
      explanation: 'Computed styles of the packaged client: the default style fills selected entries and fades the window bar; Minimalism, in light and dark and after a reload, leaves selected entries unfilled, draws no header band (the settings page shows through under the floating controls) and sets Inter first; choosing Berry restores the default.',
      evidence: ['desktop/result', 'desktop/berry-light.png', 'desktop/minimalism-settings-light.png', 'desktop/minimalism-light.png', 'desktop/minimalism-dark.png']}
  }}],
})
