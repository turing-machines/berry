import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {prepareDesktop} from '../windows/platform.ts'
import workflow from './harness-workflows.ts'

export default scenario({...workflow, id: 'harness-retained-catalog', version: '3', timeoutMs: 1440000,
  description: 'Reproduce Add refusal in an isolated retained machine with a pre-interaction UI catalog, upgrade without changing configuration or grants, then complete the real native harness workflow through the packaged client.',
  async run(context) {
    if (!context.desktop || typeof context.input.previous !== 'string' || typeof context.input.previousIdentity !== 'string')
      throw new Error('Supply the exact completed predecessor and its manifest digest')
    const previous = await prepareDesktop(process.cwd(), context.input.previous, context.desktop.node, join(process.cwd(), 'clients/app/node_modules'))
    if (previous.identity !== context.input.previousIdentity) throw new Error('The predecessor changed')
    await context.evidence.json('artifacts', {previous: previous.identity, candidate: context.desktop.identity})
    const nativeHome = typeof context.input.nativeHome === 'string' ? context.input.nativeHome : undefined
    const desktop = await DesktopDriver.open(context, {credentials: [], previous, ...(nativeHome ? {nativeHome} : {})})
    await desktop.run('evals/journeys/harness-retained-catalog.ts', context.input)
  },
  graders: [...workflow.graders, {id: 'retained-catalog', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{reproduced: boolean; existingTargetsRetained: number; ungrantedCatalogPublished: boolean; configurationRetained: boolean}>('desktop/retained-catalog-result')
    return {status: result.reproduced && result.existingTargetsRetained > 0 && result.ungrantedCatalogPublished && result.configurationRetained ? 'pass' : 'fail',
      explanation: 'The predecessor refuses Add before any selection changes; the candidate publishes the installed UI catalog while retaining the original configuration, Targets and permission ceiling before the explicit Add.',
      evidence: ['artifacts', 'desktop/retained-catalog-before', 'desktop/retained-catalog-refusal.png', 'desktop/retained-catalog-result']}
  }}],
})
