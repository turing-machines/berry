import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'

async function witness(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-ports-http-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const tasks = new Map<string, ServerResponse>()
  const requests: string[] = []
  const failures: unknown[] = []
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      requests.push(request.url!)
      if (request.url === '/task') {
        assert.equal(body.input, 'Prepare a report')
        assert.equal(tasks.has(body.id), false, 'No repeated executor start')
        tasks.set(body.id, response)
        response.setHeader('content-type', 'application/x-ndjson')
        response.write(JSON.stringify({ id: 'progress-1', type: 'progress', content: { completed: 1, total: 2 } }) + '\n')
        response.write(JSON.stringify({ id: 'question-1', type: 'input_required', content: 'Which format?' }) + '\n')
      } else {
        assert.equal(request.url, '/answer')
        assert.deepEqual(body.answer, { id: 'answer-1', content: { format: 'JSON' } })
        const task = tasks.get(body.id)!
        assert.ok(task)
        response.end('accepted')
        task.write(JSON.stringify({ id: 'output-1', type: 'message', content: 'Report assembled' }) + '\n')
        task.end(JSON.stringify({ id: 'result-1', type: 'result', content: { format: 'JSON', sections: 2 } }) + '\n')
      }
    } catch (error) { failures.push(error); response.writeHead(500).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await server.close() })
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const path = join(directory, 'machine.sqlite')
  const run = (mode: string, id = '', kill = false) => new Promise<Record<string, any>>((resolve, reject) => {
    const child = spawn(process.execPath, ['tests/fixtures/ports-process.ts', mode, path, endpoint, id], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = '', killed = false
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Port process witness timed out')) }, 10_000)
    child.stdout.on('data', data => {
      out += data
      if (kill && out.includes('\n') && !killed) { killed = true; child.kill('SIGKILL') }
    })
    child.stderr.on('data', data => { err += data })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      if (kill ? signal !== 'SIGKILL' : code !== 0) reject(new Error(err || 'Unexpected witness process exit'))
      else { try { resolve(JSON.parse(out)) } catch (error) { reject(error) } }
    })
  })
  const recorded = async () => {
    const history = await History.open(new FileStore(path, {readOnly: true}), () => assert.fail('Original history must exist'))
    try {
      const events = history.commits.flatMap(commit => commit.events) as Record<string, any>[]
      const refs = [...new Set(events.filter(event => event.type === 'port.message').map(event => String(event.message.content)))]
      const values = Object.fromEntries(await Promise.all(refs.map(async ref => [ref, await history.value(ref)])))
      return {events, values}
    } finally {await history.close()}
  }
  return { run, recorded, requests, failures }
}

test('a real external HTTP executor exchanges progress, question and answer through machine ports', async t => {
  const w = await witness(t)
  const result = await w.run('worker-complete')
  assert.equal(result.before.outcome, null)
  assert.deepEqual(result.before.records.map((m: { kind: string }) => m.kind), ['progress', 'message'])
  assert.deepEqual(result.result, { status: 'completed', content: { format: 'JSON', sections: 2 } })
  assert.deepEqual(result.observed.flatMap((page: any) => page.records.map((m: any) => m.sequence)), [1, 2])
  assert.equal(result.observed.at(-1).outcome, null, 'The question arrives through a live subscription before completion')
  assert.deepEqual(result.tail.flatMap((page: any) => page.records.map((m: any) => m.sequence)), [3, 4])
  assert.ok(result.tail.every((page: any) => page.records.length <= 1))
  assert.deepEqual(result.tail.at(-1).outcome, result.result)
  assert.deepEqual(w.requests, ['/task', '/answer'])
  assert.deepEqual(w.failures, [])
  const { events, values } = await w.recorded()
  const messages = events.filter(e => e.type === 'port.message')
  assert.deepEqual(messages.map(e => e.message.sequence), [1, 2, 3, 4])
  assert.equal(messages.filter(e => e.message.direction === 'input').length, 1)
  assert.equal(events.filter(e => e.type === 'port.consumed').length, 1)
  assert.equal(events.filter(e => e.type === 'call.completed').length, 1)
  assert.deepEqual(values[messages[2]!.message.content], { format: 'JSON' })
})

test('native waiting and accepted input survive separate process exits without repeated output or consumption', async t => {
  const w = await witness(t)
  const first = await w.run('native-start')
  const accepted = await w.run('native-input', first.id)
  const resumed = await w.run('native-resume', first.id)
  assert.equal(accepted.receipt, 3)
  assert.equal(accepted.steps, 1)
  assert.equal(resumed.receipt, accepted.receipt)
  assert.equal(resumed.steps, 2)
  assert.deepEqual(resumed.result, { status: 'completed', content: { answer: { format: 'JSON' } } })
  assert.equal(resumed.page.records.length, 4)
  assert.deepEqual(w.requests, [])
  const { events } = await w.recorded()
  assert.equal(events.filter(e => e.type === 'execution.stepped' && e.consumeMessages?.includes('answer-1')).length, 1)
  assert.equal(events.filter(e => e.type === 'port.message' && e.message.id === 'answer-1').length, 1)
})

test('process death after external progress remains unknown; cancellation sends no answer and cannot resume work', async t => {
  const lost = await witness(t)
  const first = await lost.run('worker-disconnect', '', true)
  const resumed = await lost.run('worker-resume', first.id)
  assert.equal(resumed.result.status, 'unknown')
  assert.equal(resumed.page.records.length, 2)
  assert.equal(resumed.tail.length, 1)
  assert.deepEqual(resumed.tail[0].records, [])
  assert.equal(resumed.tail[0].cursor, 2)
  assert.equal(resumed.tail[0].outcome.status, 'unknown')
  assert.deepEqual(lost.requests, ['/task'])
  assert.deepEqual(lost.failures, [])
  const cancelled = await witness(t)
  const stopped = await cancelled.run('worker-cancel')
  assert.equal(stopped.result.status, 'cancelled')
  assert.deepEqual(cancelled.requests, ['/task'])
  assert.equal(stopped.page.records.length, 2)
  assert.equal(stopped.tail.at(-1).outcome.status, 'cancelled')
  assert.deepEqual(cancelled.failures, [])
})
