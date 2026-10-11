import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {permissionSubjects, permissionModels} from '../fixtures/permission-conversation.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

export default scenario({id: 'agent-permissions-live', version: '1', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 900000, evidenceBytes: 134217728,
  description: 'Real shipped agent/model: status and connect requests produce a usable in-feed permission card; refusal, grant and revoke preserve the same conversation.',
  async run(context) {
    assert.ok(permissionSubjects.includes(context.input.subject as any))
    assert.ok(context.input.model === undefined || permissionModels.includes(context.input.model as any))
    assert.ok(context.input.journey === undefined || ['permissions','duplex'].includes(String(context.input.journey)))
    assert.ok(typeof context.input.budgetUSD === 'string' && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(context.input.budgetUSD)
      && Number(context.input.budgetUSD) > 0 && Number(context.input.budgetUSD) <= 2, 'A finite live trial needs an explicit estimated USD threshold up to 2')
    const desktop = await DesktopDriver.open(context, {credentials: [], observerCredentials: ['OPENROUTER_API_KEY']})
    await desktop.run('evals/journeys/agent-permissions-live.ts', context.input)
  },
  graders: [trajectoryGrader('desktop/permission-history.bundle'), {id: 'live-permission-journey', version: '1', required: true,
    async assess(evidence) {
      const result = await evidence.json<any>('desktop/result'), usage = await evidence.json<any>('desktop/usage')
      const chatModel = result.model === 'configured' ? generationModel : result.model === 'opus' ? 'anthropic/claude-opus-5.5'
        : result.model === 'haiku' ? 'anthropic/claude-haiku-4.5' : 'openai/gpt-6-luna'
      return {status: result.provider === 'live' && result.cases.length === (result.journey === 'duplex' ? 5 : 7) && result.cases.every((item: any) => item.passed)
        && result.effects.length === 0 && result.instances === 1 && result.errors.length === 0
        && result.requests.length > 0 && result.requests.every((item: any) => item.status === 200)
        && result.requests.some((item: any) => item.model === chatModel)
        && usage.completed > 0 && usage.pending === 0 && usage.unknown === 0 ? 'pass' : 'fail',
      explanation: result.journey === 'duplex' ? 'The live model authors a form, receives the actual submitted value and updates the original surface. Local edits and reopening perform no inference.'
        : 'The live model must author a real rendered card before any grant, then observe explicit UI grant and revoke in the original conversation. No Higgsfield media operation is needed or authorized.',
      evidence: ['desktop/result', 'desktop/usage', 'desktop/permission-history.bundle']}
    }}],
})
