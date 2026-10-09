import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('SIGKILL during nested native streaming restores SQLite work, queued input and prior effects automatically', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-crash-recovery-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const requests: unknown[] = []
  const server = createServer(async (request, response) => {
    const buffers = []
    for await (const chunk of request) buffers.push(chunk)
    requests.push(JSON.parse(Buffer.concat(buffers).toString()))
    response.writeHead(200, {'content-type': 'text/event-stream'})
    const chunk = (delta: unknown, finish: string | null = null) => response.write(`data: ${JSON.stringify({
      id: `response-${requests.length}`, model: 'deepseek/deepseek-v4.1-flash', choices: [{index: 0, delta, finish_reason: finish}],
    })}\n\n`)
    if (requests.length === 1) {
      chunk({role: 'assistant', tool_calls: [{index: 0, id: 'effect-1', type: 'function', function: {name: 'effect', arguments: '{}'}}]})
      chunk({}, 'tool_calls')
    } else if (requests.length === 2) {
      // The first position hands over; the chain advances to the reviewer.
      chunk({role: 'assistant', content: 'Handed over.'})
      chunk({}, 'stop')
    } else if (requests.length === 3) {
      chunk({role: 'assistant', content: 'Already visible.'})
      return // The test kills the worker before a terminal model response of the second position.
    } else {
      chunk({role: 'assistant', content: 'READY'})
      chunk({}, 'stop')
    }
    response.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => {server.closeAllConnections(); server.close(() => resolve())}))
  const endpoint = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const start = (mode: string, id = '') => {
    const child = fork(new URL('./fixtures/recovery-process.ts', import.meta.url), [mode, join(directory, 'machine.sqlite'), endpoint, id], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
    let diagnostic = ''
    child.stderr!.on('data', data => {diagnostic += data})
    t.after(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')})
    const exited = once(child, 'exit')
    const message = new Promise<any>((resolve, reject) => {
      child.once('message', resolve)
      child.once('error', reject)
      child.once('exit', (code, signal) => reject(new Error(`Witness exited before its report: ${code ?? signal}\n${diagnostic}`)))
    })
    return {child, message, exited}
  }
  const first = start('start'), checkpoint = await first.message
  assert.equal(checkpoint.type, 'checkpoint')
  assert.equal(requests.length, 3)
  first.child.kill('SIGKILL')
  assert.deepEqual(await first.exited, [null, 'SIGKILL'])
  const second = start('resume', checkpoint.id), restored = await second.message
  assert.deepEqual(await second.exited, [0, null])
  assert.equal(restored.machineId, checkpoint.machineId)
  assert.deepEqual(restored.executions.map((e: any) => e.id), checkpoint.executions)
  const calls = restored.executions.flatMap((e: any) => e.calls)
  for (const id of checkpoint.calls) assert.equal(calls.filter((c: any) => c.id === id).length, 1)
  assert.equal(restored.effects.value, 1, 'A completed side effect must never execute again')
  assert.equal(restored.unresolved, 0, 'Recovered inference must release its old reservation')
  assert.equal(restored.view.outcome.status, 'completed')
  assert.deepEqual(restored.view.outcome.content.child, {status: 'completed', content: 'READY'})
  assert.deepEqual(restored.view.outcome.content.messages, [{id: 'follow-up', content: 'Keep this queued input'}])
  assert.equal(restored.view.records.filter((r: any) => r.content === 'Already visible.').length, 1)
  assert.equal(calls.filter((c: any) => c.recoveries === 1).length, 1)
  assert.equal(requests.length, 4, 'Only the interrupted inference is retried')
  assert.deepEqual(requests[3], requests[2], 'The retry preserves the accepted context and prepared provider body')
  // The chain resumed in its second position under the child's own allowance, with its counters rebuilt.
  assert.deepEqual({allowance: restored.child.allowance, calls: restored.child.limits.calls, position: restored.child.position},
    {allowance: restored.child.id, calls: 8, position: 'reviewer'})
  // The interrupted inference admits a fresh attempt within its original call.
  assert.deepEqual(restored.child.calls, ['generate', 'effect', 'generate', 'generate'])
  assert.equal(calls.filter((call: any) => call.attempts?.length === 1).length, 1)
  const third = start('resume', checkpoint.id), replay = await third.message
  assert.deepEqual(await third.exited, [0, null])
  assert.deepEqual(replay, restored, 'Reopening completed work cannot generate new effects or rewrite state')
  assert.equal(requests.length, 4)
})
