import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'routing-desktop', version: '8', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'Packaged Assistant routes actual Agent Builder discussion, preserves its exact instance after restart, and reads retained work under the documented direct and delegated scopes.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
    await desktop.run('evals/journeys/routing.ts')
  },
  graders: [{id: 'packaged-routing', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{cases: number; readerAgreement: boolean; restarted: boolean; rendered: boolean; notificationEnvelopesHidden: boolean}>('desktop/result')
    return {status: result.cases === 3 && result.readerAgreement && result.restarted && result.rendered && result.notificationEnvelopesHidden ? 'pass' : 'fail',
      explanation: 'Requires three real UI requests, one unchanged delivery each, distinct projects, exact continuation after packaged restart, visible answers and work visibility under exact direct/delegated grants. Equal-scope reader equality is also covered by the controlled runtime checks. Does not qualify every model, native account or media generation.',
      evidence: ['desktop/result', 'desktop/cases', 'desktop/readers', 'desktop/reader-scopes', 'desktop/history.bundle']}
  }}],
})
