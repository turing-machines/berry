import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'

export default scenario({
  id: 'agent-conversation', version: '1', description: 'A real agent receives a user request through the ordinary conversation port.',
  boundary: 'api', modelMode: 'live', timeoutMs: 600000, evidenceBytes: 134_217_728,
  async run(context) {
    const {agent = 'assistant', prompt, expected, assembly = 'assemblies/assistant/machine.yaml'} = context.input
    if (typeof assembly !== 'string' || typeof agent !== 'string' || typeof prompt !== 'string' || !prompt || typeof expected !== 'string' || !expected) throw new Error('Conversation scenario requires assembly, agent, prompt and nonempty expected text')
    const driver = await MachineDriver.open(context, assembly)
    const target = (await driver.api.info(context.signal)).agents.find(item => item.name === agent)
    if (!target) throw new Error('Configured agent is unavailable: ' + agent)
    const {executionId: execution} = await driver.api.openAgent(target.id, context.signal)
    driver.track(execution)
    const before = await driver.api.read(execution, 0, context.signal)
    await context.evidence.json('user-input', {execution, id: 'user-request', content: prompt})
    await driver.api.send(execution, {id: 'user-request', content: prompt}, context.signal)
    await driver.wait(execution, view => view.outcome !== null || view.status === 'idle'
      && Object.values(view.ports).some(port => port.records.some(record => record.direction === 'output' && record.sequence > before.cursor)))
    const records = [], values = []
    let cursor = before.cursor
    for (;;) {
      const page = await driver.api.read(execution, cursor, context.signal)
      records.push(...page.records)
      for (const record of page.records.filter(record => record.direction === 'output')) values.push(record.content)
      if (!page.more) break
      cursor = page.cursor
    }
    await context.evidence.json('result', {expected, records, values})
  },
  graders: [trajectory, {id: 'visible-answer', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{expected: string; values: unknown[]}>('result')
    return {status: result.values.some(value => JSON.stringify(value).includes(result.expected)) ? 'pass' : 'fail',
      explanation: 'The expected text must occur in retained public output. This criterion alone does not grade application construction.', evidence: ['user-input', 'result']}
  }}],
})
