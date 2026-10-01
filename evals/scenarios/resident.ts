import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'

export default scenario({
  id: 'resident-isolation', version: '1', description: 'Ten independent resident instances retain context and deduplicate port delivery across reopening.',
  boundary: 'api', modelMode: 'none', timeoutMs: 120000, evidenceBytes: 33554432,
  async run(context) {
    const driver = await MachineDriver.open(context, 'evals/fixtures/resident.yaml')
    const ids: string[] = []
    const send = async (execution: string, message: string, content: number, outputs: number) => {
      await driver.api.send(execution, {id: message, content}, context.signal)
      await driver.wait(execution, view => view.status === 'idle'
        && Object.values(view.ports).flatMap(port => port.records).filter(record => record.direction === 'output').length >= outputs)
    }
    for (let index = 0; index < 10; index++) {
      const id = await driver.start(index * 100, 'resident-' + index)
      ids.push(id)
      await send(id, 'first', 3, 1)
      await send(id, 'first', 3, 1)
    }
    await driver.reopen()
    const results = []
    for (const [index, id] of ids.entries()) {
      await send(id, 'first', 3, 1)
      await send(id, 'second', 7, 2)
      const records = (await driver.api.read(id, 0, context.signal)).records
      results.push({id, expected: [index * 100 + 3, index * 100 + 10],
        outputs: records.filter(record => record.direction === 'output').map(record => record.content)})
    }
    await context.evidence.json('result', results)
  },
  graders: [trajectory, {id: 'independent-context', version: '1', required: true, async assess(evidence) {
    const values = await evidence.json<{id: string; expected: number[]; outputs: unknown[]}[]>('result')
    const ok = values.length === 10 && new Set(values.map(value => value.id)).size === 10
      && values.every(value => isDeepStrictEqual(value.expected, value.outputs))
    return {status: ok ? 'pass' : 'fail', explanation: 'Every retained resident must publish exactly its two independently accumulated totals.', evidence: ['result']}
  }}],
})
