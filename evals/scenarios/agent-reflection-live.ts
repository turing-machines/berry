import assert from 'node:assert/strict'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {buildFile} from '../../composition/build.ts'
import {models} from '../../composition/models.ts'
import {modelDefaults} from '../../composition/model-defaults.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {Hosting} from '../../composition/hosting.ts'
import {Notifications} from '../../composition/notifications.ts'
import {Host} from '../../composition/host.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Usage} from '../../machine/usage.ts'
import {stateTools} from '../../machine/state.ts'
import type {CompositionLoader} from '../../machine/installations.ts'
import {Api} from '../../clients/shared/api.ts'
import {readSchedules, readNotifications} from '../../server/observations.ts'

export default scenario({id: 'agent-reflection-live', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'Bounded live model judgment in the shipped reflection agent: direct empty input, quiet and useful scheduled notes, explicit notification and unchanged-data silence after SQLite reopen.',
  async run(context) {
    const budget = String(context.input.budgetUSD), preflight = context.input.preflight === true
    assert.ok(Number(budget) > 0 && Number(budget) <= 1, 'Supply a finite estimated live allowance up to USD 1')
    assert.ok(preflight || process.env.OPENROUTER_API_KEY, 'The configured model credential is required')
    const clock = new SystemClock(), code = new JavaScript(), connection = modelDefaults.generation.request
    const permissions = ['machine.state.read', 'machine.state.write', 'machine.notification.publish', connection]
    const requests: {model: string; at: number; status?: number}[] = [], runs: {case: string; execution: string; result: unknown}[] = []
    let native!: CompositionLoader, hosting!: Hosting, notifications!: Notifications, usage!: Usage, since: number | undefined
    const load: CompositionLoader = (...args) => native(...args)
    load.describe = (...args) => native.describe?.(...args) ?? {}
    const open = () => compose(join(context.directory, 'machine.sqlite'), machine => {
      since ??= machine.revision
      usage = new Usage(machine.state!, since, budget, context.log)
      const catalog = models([new OpenRouterComponent()], {openrouter: process.env.OPENROUTER_API_KEY ?? 'preflight'}, async (url, init) => {
        assert.equal(preflight, false, 'Preflight performs no network inference')
        assert.ok(requests.length < 6, 'Finite model request allowance')
        const record = {model: String(JSON.parse(String(init?.body)).model), at: Date.now(), status: 0}
        requests.push(record)
        const response = await fetch(url, init); record.status = response.status
        return response
      }, [connection], usage, [connection])
      native = compositionLoader(catalog, permissions, code)
      hosting = new Hosting(machine, clock, [], permissions, undefined, undefined, context.log)
      notifications = new Notifications(machine, clock)
      return [...catalog.bindings, ...stateTools(machine.state!, 'reflection-trial'), ...hosting.bindings, notifications.binding]
    }, 2, {clock, load, log: context.log})
    let machine = await open(), host: Host | undefined, api: Api | undefined
    const token = randomBytes(32).toString('hex'), limits = {calls: 20, steps: 64, concurrency: 1, timeout: 90000}
    const serve = async () => {
      host = new Host(machine, {token, limits}, clock, [hosting.scheduleResource, notifications.resource], undefined, undefined, context.log)
      api = new Api({url: await host.listen(), token}, fetch, 'poll')
    }
    context.defer('owners', async () => {await host?.close(); await hosting.close(); await machine.close(); await code.close()})
    context.collect('requests', () => context.evidence.json('requests', requests))
    context.collect('runs', () => context.evidence.json('runs', runs))
    context.collect('usage', async () => {await context.evidence.json('usage', await usage.read())})
    context.collect('history', async () => {await context.evidence.save('history.bundle', await machine.export(), 'application/json')})
    const root = await machine.prepare(await buildFile('bundles/background-reflection/package.yaml', permissions), permissions)
    await machine.selectInstallation('reflection', 0, root)
    await serve()
    const agent = (await api!.info(context.signal)).agents.find(item => item.name === 'background-reflection')!
    assert.ok(agent?.available)
    const input = {sourceKey: 'notes', checkpointKey: 'reflection-checkpoint'}
    const wait = async (id: string) => {
      for (;;) {
        const view = await api!.inspect(id, context.signal)
        if (view.outcome) {assert.equal(view.outcome.status, 'completed', JSON.stringify(view.outcome)); return view.outcome.content as {status: string}}
        await delay(50, undefined, {signal: context.signal})
      }
    }
    const direct = await api!.startAgent(agent.id, 'empty', context.signal, input)
    const empty = await wait(direct)
    assert.equal(empty.status, 'unchanged'); assert.equal(requests.length, 0)
    runs.push({case: 'empty', execution: direct, result: empty})
    if (preflight) {await context.evidence.json('result', {preflight: true, requests: 0, runs: 1}); return}
    const notes = [
      {name: 'quiet', text: 'Daily notes: lunch was pleasant, the notebook is tidy, and all planned work is on track. No decisions, deadlines or follow-up are pending.', expected: 'quiet'},
      {name: 'notify', text: 'Project review: the submission deadline is tomorrow at 09:00. Final approval from the assigned reviewer is still missing. The remaining next step is to ask that reviewer to approve or flag changes today; the draft itself is complete.', expected: 'notified'},
    ]
    for (const note of notes) {
      const held = await machine.state!.get('reflection-trial', 'notes')
      await machine.state!.set('reflection-trial', 'notes', held.version, {text: note.text}, context.signal)
      const receipt = await api!.resource('schedules', context.signal, {action: 'create', requestId: note.name,
        configuration: {name: `Reflection ${note.name}`, root, entry: 'reflect', agent: agent.id, input,
          start: Date.now() + 250, missed: 'latest', limits}}) as {id: string}
      let execution: string | undefined
      while (!execution) {
        const schedule = readSchedules(await api!.resource('schedules', context.signal)).items.find(item => item.id === receipt.id)!
        assert.notEqual(schedule.status, 'failed', schedule.reason)
        execution = schedule.executionId
        if (!execution) await delay(50, undefined, {signal: context.signal})
      }
      const result = await wait(execution)
      runs.push({case: note.name, execution, result})
      await context.evidence.json(`run/${note.name}`, {execution, result})
      assert.equal(result.status, note.expected, 'The live judgment is graded as observed, without replaying a failed decision')
    }
    const paidRequests = requests.length, before = readNotifications(await api!.resource('notifications', context.signal))
    assert.equal(before.items.length, 1)
    await host!.close(); await hosting.close(); machine = await open(); await serve()
    const repeated = await api!.startAgent(agent.id, 'unchanged-after-reopen', context.signal, input), unchanged = await wait(repeated)
    assert.equal(unchanged.status, 'unchanged'); assert.equal(requests.length, paidRequests)
    assert.deepEqual(readNotifications(await api!.resource('notifications', context.signal)), before)
    runs.push({case: 'unchanged-after-reopen', execution: repeated, result: unchanged})
    await context.evidence.json('result', {preflight: false, requests: paidRequests, runs: runs.length, notifications: before.items.length, connection,
      notification: {title: before.items[0]!.title, text: before.items[0]!.text}})
  },
  graders: [{id: 'reflection', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{preflight: boolean; requests: number; runs: number; notifications?: number}>('result')
    return {status: result.preflight ? 'inconclusive' : result.requests >= 2 && result.requests <= 6 && result.runs === 4 && result.notifications === 1 ? 'pass' : 'fail',
      explanation: result.preflight ? 'Compilation, preparation and the zero-inference gate passed; live judgment was not exercised.'
        : 'The real configured model chose quiet and notify on two explicit note fixtures. Empty and unchanged input used no inference, including after SQLite reopen. This is bounded example quality, not unrestricted reflection quality.',
      evidence: ['result', 'requests', 'runs', 'usage', 'history.bundle']}
  }}],
})
