import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {developerCLI} from '../fixtures/developer-cli.ts'
import {openRouterServer, completion, deliveredMessages} from '../../tests/fixtures/openrouter-server.ts'

export default scenario({id: 'cli-model-sessions', version: '1', boundary: 'api', resources: ['cli'], modelMode: 'controlled',
  timeoutMs: 360000, evidenceBytes: 16777216,
  description: 'Install or run the CLI, configure BYOK, execute concurrent model/tool/model sessions and recover exact receipts and outcomes from SQLite.',
  async run(context) {
    const count = Number(context.input.sessions ?? 128), concurrency = Number(context.input.concurrency ?? 16)
    assert.ok(Number.isSafeInteger(count) && count >= 18 && count <= 10000)
    assert.ok(Number.isSafeInteger(concurrency) && concurrency >= 2 && concurrency <= 128)
    const project = await developerCLI(context), requests = new Map<number, number>()
    let active = 0, peak = 0
    const overlap = Promise.withResolvers<void>()
    const supplier = await openRouterServer(context.profile, async (path, body, res) => {
      assert.equal(path, '/api/v1/chat/completions')
      const order = JSON.parse(body.messages[1].content)
      assert.ok(Number.isSafeInteger(order.value) && order.value >= 0 && order.value < count)
      const turn = (requests.get(order.value) ?? 0) + 1
      requests.set(order.value, turn)
      peak = Math.max(peak, ++active)
      if (peak > 1) overlap.resolve()
      try {
        if (peak === 1) await Promise.race([overlap.promise, delay(10000, undefined, {signal: context.signal, ref: false}).then(() => {throw new Error('No overlapping requests')})])
        if (order.value % 17 === 0) {
          assert.equal(turn, 1)
          res.writeHead(400, {'content-type': 'application/json'}).end('{"error":{"message":"Refused order","code":400}}')
        } else if (turn === 1) {
          assert.equal(body.tools.length, 1)
          const tool = body.tools[0].function
          assert.match(tool.description, /calculate/i)
          completion(res, body.model, {tool_calls: [{index: 0, id: 'calculate', type: 'function',
            function: {name: tool.name, arguments: JSON.stringify({input: order})}}]}, 'tool_calls')
        } else {
          assert.equal(turn, 2)
          const result = JSON.parse(deliveredMessages(body.messages).findLast(message => message.role === 'tool')!.content)
          assert.equal(result.status, 'completed')
          completion(res, body.model, {content: JSON.stringify(result.value)}, 'stop')
        }
      } finally {active--}
    })
    context.defer('provider', supplier.close)
    project.env.NODE_OPTIONS = supplier.preload
    await project.cli(['runtime', 'models', 'generation', 'minimax/minimax-m3', '--provider', 'openrouter', '--key-stdin'], 'fixture-key\n')
    await writeFile(project.entrypoint, '---\ninputSchema: {}\nname: main\ntools: [./calculate.mjs#calculate]\n---\nCalculate the order and return its JSON.')
    await writeFile(join(project.project, 'calculate.mjs'), `export function calculate({value}) {return {order: value, total: value * 3 + 7}}
calculate.description = 'Calculate an order total.'
`)
    await project.build()
    const host = await project.open(), binding = host.entries.main!, {signal} = context
    const records = new Map<number, string>()
    context.collect('provider', () => context.evidence.json('provider', {requests: [...requests], failures: supplier.failures, peak}))
    let next = 0
    const workers = Array.from({length: concurrency}, async () => {
      while (next < count) {
        const index = next++, options = {requestId: 'order-' + index, persist: true}, input = {value: index}
        const events = await Array.fromAsync(host.client.startSession({binding, input, ...options}, signal, {stream: true}))
        const first = events[0], last = events.at(-1)
        assert.ok(first?.type === 'admitted' && last?.type === 'outcome')
        assert.equal(last.value.status, index % 17 === 0 ? 'failed' : 'completed', JSON.stringify(last))
        if (index % 17) assert.deepEqual(JSON.parse(String(last.value.value)), {order: index, total: index * 3 + 7})
        assert.deepEqual(await host.client.startSession({binding, input, ...options}, signal), first.value)
        records.set(index, first.value.sessionId)
      }
    })
    for (const attempt of await Promise.allSettled(workers)) if (attempt.status === 'rejected') throw attempt.reason
    assert.equal(new Set(records.values()).size, count)
    await host.stop()
    const reopened = await project.open(), listed = new Set<string>()
    let after: string | null = null
    do {
      const page = await reopened.client.listSessions({limit: 7, ...(after && {after})}, signal)
      for (const row of page.items) {assert.ok(row.persist && !listed.has(row.id)); listed.add(row.id)}
      after = page.next
    } while (after)
    assert.deepEqual(listed, new Set(records.values()))
    for (const [index, id] of records) {
      const outcome = (await reopened.client.readSession(id, signal)).call.outcome
      assert.equal(outcome?.status, index % 17 === 0 ? 'failed' : 'completed')
      if (index % 17) assert.deepEqual(JSON.parse(String(outcome?.value)), {order: index, total: index * 3 + 7})
      assert.equal((await reopened.client.startSession({binding, input: {value: index}, requestId: 'order-' + index, persist: true}, signal)).sessionId, id)
      assert.equal(requests.get(index), index % 17 === 0 ? 1 : 2)
    }
    assert.deepEqual(supplier.failures, [])
    await context.evidence.json('sessions', [...records])
    await context.evidence.json('result', {sessions: count, reopened: listed.size, peak})
  },
  graders: [{id: 'session-isolation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{sessions: number; reopened: number; peak: number}>('result')
    return {status: result.sessions === result.reopened && result.peak > 1 ? 'pass' : 'fail',
      explanation: 'Concurrent orders preserve their results, provider counts and request identities through restart.', evidence: ['sessions', 'result', 'provider']}
  }}],
})
