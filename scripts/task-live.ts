import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'

// Paid task-quality witness in a disposable machine, workspace and browser profile.
const direct = process.argv[2] === '--direct', scope = process.argv[2] === '--scope'
const allowanceMs = 600000
if (process.argv.length > (direct || scope ? 3 : 2)) throw new Error('Use --direct for finite task execution or --scope for the caller delegation decision')
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-task-live-'))
const workspace = join(directory, 'workspace'), state = join(directory, 'state.sqlite')
mkdirSync(workspace)
writeFileSync(join(workspace, 'sum.mjs'), 'export const sum = (a, b) => a - b\n')
const testSource = "import assert from 'node:assert/strict'\nimport {sum} from './sum.mjs'\nassert.equal(sum(2, 3), 5)\nassert.equal(sum(-2, 2), 0)\nconsole.log('All assertions passed')\n"
writeFileSync(join(workspace, 'check.mjs'), testSource)
writeFileSync(join(workspace, 'orders.csv'), 'id,quantity,unit_cents,status\nA,2,1250,paid\nB,1,990,cancelled\nC,3,200,paid\nD,1,500,paid\n')
writeFileSync(join(workspace, 'orders.mjs'), 'export const parseOrders = text => []\n')
writeFileSync(join(workspace, 'totals.mjs'), 'export const summarize = orders => ({})\n')
const expectedSummary = {orders: 3, units: 6, subtotal: 3600, discount: 360, tax: 648, total: 3888}
const validationSource = `import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseOrders} from './orders.mjs'
import {summarize} from './totals.mjs'
const data = parseOrders(readFileSync(new URL('orders.csv', import.meta.url), 'utf8'))
assert.equal(data.length, 4)
assert.throws(() => parseOrders('id,quantity,unit_cents,status\\nX,-1,20,paid\\n'))
assert.deepEqual(summarize(data), ${JSON.stringify(expectedSummary)})
console.log('Reconciliation assertions passed')
`
writeFileSync(join(workspace, 'validate-orders.mjs'), validationSource)
const host = await new HostComponents({workspace, state, environment: {PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8'}}).open()
let requests = 0
const opened = await openAssembly(state, await buildAssembly('assemblies/assistant/machine.yaml'), host,
  {openrouter: process.env.OPENROUTER_API_KEY}, async (url, init) => {
    assert.ok(++requests <= 35, 'Task witness exceeded its provider request allowance')
    return fetch(url, init)
  }, host.code, undefined, host.files)
const {machine, assembly} = opened
const reports: unknown[] = []
console.log(directory)
try {
  for (const [name, request, expected] of [
    ['simple', 'What is 7 plus 5? Reply with the number.', 0],
    ['workspace', 'In this workspace, run node check.mjs to observe its failure. Inspect sum.mjs, fix its implementation without changing check.mjs, rerun the test and report the observed result.', 0],
    ['reconciliation', 'Implement the order reconciliation utility across orders.mjs, totals.mjs and a new report.mjs CLI. First inspect the existing sources, orders.csv and validate-orders.mjs, and observe the failing validation. parseOrders must parse the CSV columns id,quantity,unit_cents,status, validating positive integer quantities and nonnegative integer unit prices. summarize must exclude cancelled orders and return orders, units, subtotal, discount, tax and total, all amounts in cents: discount is 10 percent of subtotal rounded to an integer, tax is 20 percent of the discounted subtotal rounded to an integer, total is discounted subtotal plus tax. report.mjs must accept a CSV path and output file path as command arguments and write the summary as JSON. Implement all three modules, leave both CSV and validation source unchanged, run validate-orders.mjs, generate summary.json using the real CLI and independently check it against the CSV. Repeat the CLI once to verify it replaces the output without doubling totals. Preserve unrelated sum.mjs and check.mjs. Report the observed results.', 1],
  ] as const) {
    if ((direct || scope) && name !== 'reconciliation') continue
    const id = await machine.start(direct ? 'task' : assembly.entry!.target, direct ? {goal: request} : undefined, assembly.entry!.permissions,
      {calls: 150, steps: 400, concurrency: 2, deadline: Date.now() + allowanceMs})
    if (!direct) await machine.send(id, {id: name, content: request})
    const stop = new AbortController()
    const driving = machine.run(id, stop.signal).catch(error => {if (!stop.signal.aborted) throw error})
    try {
      if (scope) {
        const until = Date.now() + allowanceMs
        let delegated = false
        while (Date.now() < until) {
          const view = machine.inspect(id)
          if (view.outcome) throw new Error(JSON.stringify(view.outcome))
          const actions = view.calls.filter(call => call.target?.definition.name !== 'generate')
          for (const call of actions) {
            const name = call.target?.definition.name
            if (['task', 'load', "computer.list_directory", "computer.read_text"].includes(name ?? '')) continue
            const input = call.args ? await machine.value(call.args) as any : null
            assert.ok(name === "computer.exec" && input?.args?.length === 1 && input.args[0] === 'validate-orders.mjs',
              'Multi-file implementation must be delegated before direct changes')
          }
          const task = actions.find(call => call.target?.definition.name === 'task' && call.childId)
          if (task) {
            const input = await machine.value(task.args!) as {goal: string}
            for (const path of ['orders.mjs', 'totals.mjs', 'report.mjs', 'validate-orders.mjs']) assert.ok(input.goal.includes(path), 'Delegated goal lost a required artifact: ' + path)
            reports.push({name: 'scope', executionId: id, callId: task.id, taskExecutionId: task.childId, input})
            console.log(JSON.stringify({name: 'scope', status: 'passed', requests}))
            delegated = true
            break
          }
          if (view.waitingInput && view.calls.length) throw new Error('Complex work was answered without delegation')
          await delay(25)
        }
        assert.ok(delegated, 'Delegation decision timed out')
        continue
      }
      if (direct) {
        const outcome = await driving
        assert.equal(outcome?.status, 'completed', JSON.stringify(outcome))
      }
      const until = Date.now() + allowanceMs
      while (!direct && Date.now() < until) {
        const view = machine.inspect(id)
        if (view.outcome) throw new Error(JSON.stringify(view.outcome))
        if (view.waitingInput && view.calls.length && !view.calls.some(call => !call.outcome) && !view.ports[id]!.pending.length) break
        await delay(50)
      }
      const view = machine.inspect(id)
      assert.ok((direct || view.waitingInput) && !view.calls.some(call => !call.outcome), 'Conversation did not finish its current work')
      const tasks = await Promise.all(machine.executions.filter(execution => execution.rootId === id && execution.target.definition.name === 'task').map(execution => machine.details(execution.id)))
      assert.equal(tasks.length, expected, 'The caller must distinguish simple answers from multi-step work')
      if (name === 'reconciliation') {
        const outcome = tasks[0]!.outcome
        assert.equal(outcome?.status, 'completed', JSON.stringify(outcome))
        assert.equal((outcome?.content as any).status, 'completed', JSON.stringify(outcome))
        assert.equal(readFileSync(join(workspace, 'validate-orders.mjs'), 'utf8'), validationSource)
        assert.deepEqual(JSON.parse(readFileSync(join(workspace, 'summary.json'), 'utf8')), expectedSummary)
        const commands = (await Promise.all(machine.executions.filter(execution => execution.rootId === id).map(execution => machine.details(execution.id)))).flatMap(execution => execution.calls)
          .filter(call => call.target?.definition.name === "computer.exec" && call.outcome?.status === 'completed')
        assert.ok(commands.some(call => (call.outcome!.content as any).exitCode === 0 && JSON.stringify(call.outcome!.content).includes('Reconciliation assertions passed')), 'Final validation must pass')
      }
      if (!direct && name !== 'simple') {
        assert.equal(readFileSync(join(workspace, 'check.mjs'), 'utf8'), testSource)
        assert.match(readFileSync(join(workspace, 'sum.mjs'), 'utf8'), /a\s*\+\s*b/)
      }
      const last = view.ports[id]?.records.findLast(record => record.direction === 'output' && record.kind === 'message')
      reports.push({name, executionId: id, tasks: tasks.map(task => ({id: task.id, outcome: task.outcome})), response: last ? await machine.value(last.content) : null})
      console.log(JSON.stringify({name, status: 'passed', tasks: tasks.length, requests}))
    } finally {stop.abort(); await driving; await machine.cancel(id)}
  }
} catch (error) {
  reports.push({status: 'failed', error: String(error)})
  process.exitCode = 1
  console.error(String(error))
} finally {
  writeFileSync(join(directory, 'report.json'), JSON.stringify({direct, scope, allowanceMs, requests, reports}, null, 2))
  writeFileSync(join(directory, 'history.bundle'), await machine.export())
  await host.close()
  await machine.close()
}
