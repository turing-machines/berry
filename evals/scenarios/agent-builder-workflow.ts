import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {deliver, openBuilder} from './agent-builder/deliver.ts'

const goal = `Create and install an agent named ticket_router. It accepts one support message as a plain string.
A classification routine decides whether the message is about billing, about a technical problem, or about something else.
A billing message goes to a generation routine that writes a short helpful reply starting with exactly BILLING: and one space.
A technical message goes to another generation routine that writes a short helpful reply starting with exactly TECHNICAL: and one space.
For anything else the agent returns exactly OTHER and nothing more.
Compose it from model routines and native connections; do not use JavaScript for the routing. It needs no conversation or graphical interface.
Verify each of the three routes before delivery.`

const routes = [
  {id: 'billing', message: 'I was charged twice for my subscription this month and need a refund.', accept: (text: string) => text.startsWith('BILLING: ') && text.length > 20},
  {id: 'technical', message: 'The app crashes every time I open the settings page on my laptop.', accept: (text: string) => text.startsWith('TECHNICAL: ') && text.length > 22},
  {id: 'other', message: 'What is the capital of France?', accept: (text: string) => text === 'OTHER'},
] as const

export default scenario({
  id: 'agent-builder-workflow', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 1800000, evidenceBytes: 536870912,
  description: 'Build, independently verify and install a model workflow - a classifier routing to generators through native connections - through the shipped Agent Builder, then exercise every route.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    const conversation = await openBuilder(context, driver)
    const delivered = await deliver(context, driver, conversation, 'create', goal, 'ticket_router')
    const observed: {id: string; outcome: unknown; calls: (string | null)[]}[] = []
    for (const route of routes) {
      const execution = await driver.invoke(delivered.root, delivered.entry, route.message, 'route-' + route.id)
      const result = await driver.wait(execution)
      const calls = (await driver.api.calls(execution, context.signal)).calls.map(call => call.name)
      observed.push({id: route.id, outcome: result.outcome, calls})
    }
    await context.evidence.json('routes', observed)
    for (const [index, route] of routes.entries()) {
      const {outcome, calls} = observed[index]!
      const text = (outcome as {status?: string; content?: unknown} | null)?.status === 'completed' ? (outcome as {content: unknown}).content : null
      assert.ok(typeof text === 'string' && route.accept(text), `${route.id}: unexpected result ${JSON.stringify(outcome)}`)
      assert.ok(calls.includes('classify'), `${route.id}: the route was not chosen by a classification`)
    }
    await context.evidence.json('acceptance', {passed: true, delivered})
  },
  graders: [trajectory, {id: 'workflow-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'The builder delivered an installed model workflow; each route was invoked independently through the public machine API and returned its required form after a recorded classification.',
      evidence: ['create/work', 'create/agents', 'routes', 'acceptance']}
  }}],
})
