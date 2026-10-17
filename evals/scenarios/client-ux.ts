import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {uxGrader} from '../graders/ux.ts'

// Version 12 records each user-visible action as a reviewed step. A model review
// of every step needs the longer assessment allowance. Version 16 runs the
// journey in independent sections, so one failure leaves the rest reviewed.
export default scenario({id: 'client-ux', version: '18', boundary: 'desktop', modelMode: 'none', timeoutMs: 480000, assessmentTimeoutMs: 600000, evidenceBytes: 67108864,
  description: 'Packaged Windows client first use, Markdown, bounded history and reviewed file installation against an isolated controlled machine.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/client-ux.ts')
  },
  graders: [{id: 'client-ux', version: '6', required: true, async assess(evidence) {
    const result = await evidence.json<{windowChrome: boolean; optionalWelcome: boolean; welcome: boolean; prose: boolean; safeHtml: boolean; codeCopied: boolean; anchorRestored: boolean;
      earlier: boolean; latest: boolean; install: boolean; library: boolean; pendingSetup: boolean; noAutoStart: boolean; inlineUI: boolean;
      sendScroll: boolean; latestScroll: boolean; retainedReading: boolean; diagrams: boolean; attachments: boolean;
      rows: number; retained: number}>('desktop/result')
    const pending = await evidence.json<{selection: {preparation?: string; permissions: string[]}; reason: string}[]>('desktop/pending-installation')
    return {status: pending.length === 1 && !pending[0]!.selection.preparation && pending[0]!.selection.permissions.join(',') === 'missing_capability,model'
      && pending[0]!.reason.includes('exceeds the machine grant') && result.welcome && result.prose && result.safeHtml && result.codeCopied && result.anchorRestored && result.earlier && result.latest
      && result.windowChrome && result.optionalWelcome && result.install && result.library && result.pendingSetup && result.noAutoStart && result.inlineUI && result.rows <= 240 && result.retained === 900
      && result.sendScroll && result.latestScroll && result.retainedReading && result.diagrams && result.attachments ? 'pass' : 'fail',
      explanation: 'The installed renderer preserves drafts, renders passive prose and restores a semantic reading anchor. Its long-turn window and rendered rows are bounded. File contents and grants are reviewed before selection; setup proposals and libraries remain distinct. The controlled machine and model establish mechanisms, not live agent quality or physical mobile behavior.',
      evidence: ['desktop/result', 'desktop/history-window', 'desktop/installed', 'desktop/pending-installation', 'desktop/pending-installation.png', 'desktop/controlled-history.bundle', 'desktop/prose.png', 'desktop/reading.png', 'desktop/install.png', 'desktop/scroll', 'desktop/diagrams', 'desktop/diagram.png', 'desktop/diagram-narrow.png']}
  }}, uxGrader()],
})
