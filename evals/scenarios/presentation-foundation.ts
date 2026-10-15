import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'presentation-foundation', version: '4', boundary: 'desktop', modelMode: 'controlled',
  description: 'Optional Conversation, graphical and finite output share the packaged frame and exact work across independent windows and renderer switches.',
  timeoutMs: 360000, evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/presentation-foundation.ts')
  },
  graders: [{id: 'owners', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{sameWork: boolean; independentDrafts: boolean; graphicsOnly: boolean; finiteOutput: boolean;
      inputCount: number; narrowDraft: boolean; freshSelection:boolean; unsupportedRefused:boolean; remoteRefused:boolean; foreignBrowser:string}>('desktop/result')
    const requests=await evidence.json<{operation:string;declaration:string}[]>('desktop/interface-requests')
    const refused=requests.every(item=>item.declaration==='available')
    return {status: result.sameWork && result.independentDrafts && result.graphicsOnly && result.finiteOutput && result.inputCount === 1 && result.narrowDraft
      && result.freshSelection && result.unsupportedRefused && result.remoteRefused && refused
      && /Embedded browser belongs to the local machine/.test(result.foreignBrowser) ? 'pass' : 'fail',
      explanation: 'One admitted conversation input, retained work and independent drafts while changing views; graphics and finite output need no composer. Controlled providers do not establish external harness attachment or live model quality.',
      evidence: ['desktop/result', 'desktop/dual.png', 'desktop/independent.png', 'desktop/graphics.png', 'desktop/finite.png', 'desktop/narrow.png', 'desktop/controlled-history.bundle']}
  }}],
})
