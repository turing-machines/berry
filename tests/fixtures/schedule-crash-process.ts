import {backgroundAgentsFixture, backgroundPermissions} from './background-agents.ts'
import {TestClock} from '../helpers.ts'
import {readSchedules} from '../../server/observations.ts'

const [mode, path] = process.argv.slice(2), clock = new TestClock()
const f = await backgroundAgentsFixture(path!, clock)
if (mode === 'start') {
  const agent = f.agent('inventory-monitor')
  await f.write('inventory', {count: 2})
  await f.hosting.schedules.create({name: 'Crash witness', agent: agent.id, root: agent.selection!.preparation!, entry: 'monitor',
    input: {sourceKey: 'inventory', checkpointKey: 'checkpoint', minimum: 5}, start: 2000, missed: 'latest', limits: f.limits},
  'crash-witness', {kind: 'host', permissions: backgroundPermissions})
  const invoke = f.machine.invoke.bind(f.machine)
  f.machine.invoke = async (...args) => {
    const id = await invoke(...args)
    const outcome = await f.machine.run(id)
    // The ordinary execution and its explicit publication have committed, but
    // Schedules has not received the invocation acknowledgement or settled its claim.
    process.send!({id, outcome, machineId: f.machine.id, notices: await f.notifications.resource.read(AbortSignal.timeout(1000))})
    await new Promise(() => {})
    return id
  }
  clock.time = 2000
  await f.hosting.schedules.tick()
} else {
  // Recovery after the original occurrence's deadline still reads its receipt.
  clock.time = 100000
  await f.hosting.schedules.tick()
  const schedule = readSchedules(await f.hosting.schedules.read()).items[0]!
  const outcome = await f.machine.run(schedule.executionId!)
  const report = {schedule, outcome, machineId: f.machine.id, notices: await f.notifications.resource.read(AbortSignal.timeout(1000)), models: f.requests.length}
  await f.close()
  process.send!(report)
  process.disconnect()
}
