import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join, resolve} from 'node:path'
import {readFile} from 'node:fs/promises'
import {HttpAgent} from '@ag-ui/client'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {compose} from '../../composition/compose.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {hostAgentId, hostAgentLoader, installHostAgent} from '../../tests/fixtures/host-agent.ts'
import type {Binding} from '../../machine/control/step.ts'

export default scenario({id: 'public-clients', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 120000, evidenceBytes: 33554432,
  description: 'The real CLI exports a native machine and the official AG-UI client invokes its installed agent. Exact retries retain one effect and changed original input is refused.',
  async run(context) {
    let effects = 0
    const bindings: Binding[] = [{id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Count a controlled effect'},
      execute: async () => ({isError: false, content: {count: ++effects}})}},
    {id: 'finite', version: '1', definition: {name: 'finite', description: 'Finite public-client witness'},
      port: {input: false, output: true, limits: {messages: 16, bytes: 65536, pending: 1}},
      step: ({state, results}) => state === null ? {state: true, consume: [], calls: [{target: 'effect'}]}
        : {state, consume: results.map(item => item.id), calls: [], updates: [{kind: 'message', content: {type: 'response.completed', response: {id: 'answer', content: 'Retained answer'}}}], result: results[0]!.outcome}}]
    const machine = await compose(join(context.directory, 'machine.sqlite'), bindings, 2, {log: context.log, load: hostAgentLoader})
    const entry = {target: 'finite', permissions: ['effect']}
    await installHostAgent(machine, entry)
    const token = randomBytes(32).toString('hex'), host = new Host(machine, {entry, token, limits: {calls: 8, steps: 16, concurrency: 1, timeout: 30000}}, new SystemClock(), undefined, undefined, undefined, context.log)
    const url = await host.listen()
    context.defer('host', () => host.close())
    context.collect('history', async () => context.evidence.save('history.bundle', await machine.export(), 'application/json'))
    const agent = new HttpAgent({url: url + '/resources/ag-ui/events', headers: {authorization: `Bearer ${token}`}, threadId: 'thread', initialMessages: [{id: 'user', role: 'user', content: 'Observe one effect'}]})
    const events: string[] = []
    const result = await agent.runAgent({runId: 'original', forwardedProps: {target: hostAgentId('finite')}}, {onEvent: ({event}) => {events.push(event.type)}})
    assert.deepEqual(result.result, {count: 1}); assert.equal(effects, 1)
    assert.ok(events.includes('TOOL_CALL_RESULT') && events.includes('RUN_FINISHED'))
    const repeat = new HttpAgent({url: url + '/resources/ag-ui/events', headers: {authorization: `Bearer ${token}`}, threadId: 'thread', initialMessages: [{id: 'user', role: 'user', content: 'Observe one effect'}]})
    assert.deepEqual((await repeat.runAgent({runId: 'original', forwardedProps: {target: hostAgentId('finite')}})).result, {count: 1})
    assert.equal(effects, 1)
    const changed = new HttpAgent({url: url + '/resources/ag-ui/events', headers: {authorization: `Bearer ${token}`}, threadId: 'thread', initialMessages: [{id: 'user', role: 'user', content: 'Changed original input'}]})
    await assert.rejects(changed.runAgent({runId: 'original', forwardedProps: {target: hostAgentId('finite')}}))
    assert.equal(effects, 1, 'Changed input must not admit another effect')
    const output = join(context.workspace, 'cli-export.bundle')
    for (const [name, args] of [['info', ['info']], ['export', ['export', output]]] as const) {
      const process = await ProcessDriver.start(context, 'cli-' + name, globalThis.process.execPath, [resolve('clients/cli/main.ts'), ...args], 1048576, false,
        {PATH: globalThis.process.env.PATH, BERRY_MACHINE_URL: url, BERRY_SERVER_TOKEN: token})
      assert.equal((await process.wait(context.signal)).code, 0)
    }
    await context.evidence.save('cli-export.bundle', await readFile(output), 'application/json')
    assert.equal(effects, 1)
    await context.evidence.json('acceptance', {passed: true, effects, events, result: result.result})
  },
  graders: [{id: 'public-client-contract', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; effects: number}>('acceptance')
    return {status: result.passed && result.effects === 1 ? 'pass' : 'fail', explanation: 'Official AG-UI execution and exact retry, real CLI observation/export, one retained native effect. This is finite protocol acceptance, not arbitrary upstream conformance.', evidence: ['acceptance', 'cli-info/stdout', 'cli-export.bundle', 'history.bundle']}
  }}],
})
