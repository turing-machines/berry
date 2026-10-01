import {modelCalls} from './fixtures/model-calls.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeOutput as answers, nativeClassification as classification } from './fixtures/classification.ts'
import type { Outcome } from '../machine/control/call.ts'

test('generation calls a classification child and resumes through both SDKs and SQLite in a new process', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-classification-http-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const requests: string[] = []
  const failures: unknown[] = []
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(request.headers.authorization, 'Bearer fixture-key')
      requests.push(request.url!)
      response.setHeader('content-type', 'application/json')
      if (request.url === '/api/v1/systemone') {
        assert.equal(body.model, 'typesafe/jev-1.13')
        assert.equal(body.state.input, 'My payment failed today.')
        assert.equal(body.messages, undefined)
        assert.deepEqual(Object.keys(body.questions).sort(), ['problem', 'topic', 'urgency'])
        response.end(JSON.stringify(classification))
      } else {
        assert.equal(request.url, '/api/v1/chat/completions')
        const interpretation = modelCalls(body.messages)
        if(interpretation.pending.size) {
          response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Waiting for classification.'}}]})); return
        }
        const first = requests.length === 1
        body.messages = interpretation.messages
        if (!first) {
          assert.equal(body.messages.at(-2).tool_call_id, 'native-classification-call')
          assert.deepEqual(JSON.parse(body.messages.at(-2).content), answers)
        }
        response.end(JSON.stringify({ choices: [{ finish_reason: first ? 'tool_calls' : 'stop', message: first
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'native-classification-call', type: 'function',
            function: { name: 'classify-text', arguments: JSON.stringify({input: JSON.stringify('My payment failed today.')}) } }] }
          : { role: 'assistant', content: 'Topic: billing' } }] }))
      }
    } catch (error) { failures.push(error); response.writeHead(500).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await server.close() })
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  type Result = { id: string; outcome: Outcome; executions: { parentCallId: string | null; outcome: Outcome }[] }
  const run = (...args: string[]) => new Promise<Result>((resolve, reject) => {
    const child = spawn(process.execPath, ['tests/fixtures/classification-process.ts', args[0]!, join(directory, 'machine.sqlite'), endpoint, ...args.slice(1)],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Process witness timed out')) }, 10_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (code !== 0) reject(new Error(err))
      else { try { resolve(JSON.parse(out)) } catch (error) { reject(error) } }
    })
  })
  const first = await run('start')
  assert.equal(requests[0], '/api/v1/chat/completions')
  assert.equal(requests.filter(path => path === '/api/v1/systemone').length, 1)
  const second = await run('resume', first.id)
  assert.deepEqual(second.outcome, { status: 'completed', content: 'Topic: billing' })
  assert.deepEqual(second.executions.find(e => e.parentCallId)?.outcome, { status: 'completed', content: answers })
  assert.equal(requests.filter(path => path === '/api/v1/systemone').length, 1)
  assert.ok(requests.filter(path => path === '/api/v1/chat/completions').length >= 2)
  assert.deepEqual(failures, [])
})
