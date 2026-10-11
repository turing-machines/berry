import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'package-manifest', version: '2', boundary: 'desktop', modelMode: 'none',
  description: 'Build flat package.yaml sources, publish exactly one agent per package, acquire exact component bytes, require trust, remove source, invoke and reopen without losing settings or outcomes.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/package-manifest.ts')},
  graders: [{id: 'manifest-transfer-and-state', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, boolean>>('desktop/result')
    const required = ['singleAgent', 'trustRequired', 'noImplicitGrants', 'sourceIndependent', 'componentInvoked', 'settingsRetained',
      'removalRetained', 'originalOutcomeRetained', 'removedCallRefused']
    return {status: required.every(key => result[key] === true) ? 'pass' : 'fail',
      explanation: 'The actual packaged host loads retained independently built code with explicit trust and authority; source removal and user removal preserve their separate meanings.',
      evidence: ['desktop/transfer', 'desktop/removal', 'desktop/desktop.png', 'desktop/result', 'desktop/history.bundle']}
  }}],
})
