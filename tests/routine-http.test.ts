import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

for (const summary of [false, true]) test(`native routine resumes in a new process through HTTP and SQLite with ${summary ? 'selected' : 'full'} context`, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-routine-http-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  let requests = 0
  const failures: unknown[] = []
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(request.headers.authorization, 'Bearer fixture-key')
      assert.equal(body.model, 'anthropic/claude-haiku-4.5')
      assert.deepEqual(body.provider, { require_parameters: true, allow_fallbacks: true, sort: 'latency', preferred_max_latency: {p90: 10} })
      requests++
      const first = requests === 1
      if (!first && summary) {
        assert.equal(body.messages.length, 4)
        assert.deepEqual(body.messages.at(-2), { role: 'user',
          content: 'Context summary (derived from earlier completed exchanges):\nword-count returned 3.' })
      } else if (!first) {
        assert.deepEqual(body.messages.at(-2), { role: 'tool', tool_call_id: 'provider-call', content: '3' })
        assert.deepEqual(body.messages.at(-3).reasoning_details, [{ type: 'reasoning.encrypted', data: 'retained' }])
      }
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ choices: [{ finish_reason: first ? 'tool_calls' : 'stop', message: first
        ? { role: 'assistant', content: null, reasoning_details: [{ type: 'reasoning.encrypted', data: 'retained' }],
          tool_calls: [{ id: 'provider-call', type: 'function', function: { name: 'word-count', arguments: '{"input":"one two three"}' } }] }
        : { role: 'assistant', content: 'Words: 3' } }] }))
    } catch (error) { failures.push(error); response.writeHead(500).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await server.close() })
  const port = (server.address() as { port: number }).port
  const path = join(directory, 'machine.sqlite')
  const run = (...args: string[]) => new Promise<Record<string, any>>((resolve, reject) => {
    const child = spawn(process.execPath, ['tests/fixtures/routine-process.ts', args[0]!, path, `http://127.0.0.1:${port}`, args[1] ?? '', summary ? 'summary' : 'full'],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Process witness timed out')) }, 10_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      if (code !== 0) reject(new Error(`Process witness exited with code ${code}, signal ${signal}: ${err}`))
      else { try { resolve(JSON.parse(out)) } catch (error) { reject(error) } }
    })
  })
  const first = await run('start')
  assert.equal(requests, 1)
  const second = await run('resume', first.id)
  assert.deepEqual(second.result, { status: 'completed', content: 'Words: 3' })
  assert.deepEqual(second.calls.map((call: { target: string }) => call.target), ['openrouter-haiku', 'word-count', 'openrouter-haiku'])
  assert.equal(requests, 2)
  assert.deepEqual(failures, [])
})
