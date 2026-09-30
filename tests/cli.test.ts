import {modelCalls} from './fixtures/model-calls.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classification } from './fixtures/classification.ts'

test('CLI runs a real tool and a new process inspects and resumes the same machine', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-cli-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'machine.sqlite')
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, ['clients/cli/main.ts', ...args], { encoding: 'utf8', timeout: 5_000 })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const first = run('run', path, 'Language machines run programs')
  assert.deepEqual(first.outcome, { status: 'completed', content: 'Words: 4' })
  const inspect = run('inspect', path)
  assert.equal(inspect.machineId, first.machineId)
  assert.equal(inspect.executions.length, 1)
  assert.deepEqual(run('resume', path, first.executionId), first)
  const second = run('run', path, 'Language machines run programs')
  assert.equal(second.machineId, first.machineId)
  assert.notEqual(second.executionId, first.executionId)
  assert.equal(run('inspect', path).executions.length, 2)
})

test('CLI loads a directory composition, calls both child routines and reopens without more provider requests', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-cli-composition-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const requests: string[] = []
  let decisions=0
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
        assert.equal(decisions, 1)
        assert.equal(body.state.input, 'My payment failed.')
        response.end(JSON.stringify({ ...classification, answers: { topic: classification.answers.topic } }))
        return
      }
      assert.equal(request.url, '/api/v1/chat/completions')
      const interpretation=modelCalls(body.messages)
      if(interpretation.pending.size){response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Waiting for accepted work.'}}]}));return}
      body.messages=interpretation.messages
      decisions++
      let call: { id: string; name: string; arguments: string } | undefined
      if (decisions === 1) {
        assert.deepEqual(body.tools.map((t: { function: { name: string } }) => t.function.name), ['classify', 'answer'])
        call = { id: 'classify-call', name: 'classify', arguments: '{"input":"My payment failed."}' }
      } else if (decisions === 2) {
        assert.deepEqual(JSON.parse(body.messages.at(-2).content), { topic: classification.answers.topic })
        call = { id: 'answer-call', name: 'answer', arguments: '{"message":"My payment failed.","topic":"billing"}' }
      } else if (decisions === 3) {
        assert.equal(body.tools, undefined)
        assert.deepEqual(JSON.parse(body.messages[1].content), { message: 'My payment failed.', topic: 'billing' })
      } else {
        assert.equal(decisions, 4)
        assert.equal(body.messages.at(-2).tool_call_id, 'answer-call')
      }
      response.end(JSON.stringify({ choices: [{ finish_reason: call ? 'tool_calls' : 'stop', message: call
        ? { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }] }
        : { role: 'assistant', content: 'Topic: billing' } }] }))
    } catch (error) { failures.push(error); response.writeHead(500).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await server.close() })
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const path = join(directory, 'machine.sqlite')
  type Result = { machineId: string; executionId: string; outcome: { status: string; content: string };
    executions: { target: { id: string }; permissions: string[] }[] }
  const run = (...args: string[]) => new Promise<Result>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', './tests/fixtures/provider-fetch.ts', 'clients/cli/main.ts', ...args],
      { env: { ...process.env, OPENROUTER_API_KEY: 'fixture-key', ANTHROPIC_API_KEY: '', BERRY_TEST_ENDPOINT: endpoint },
        stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', errors = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { errors += chunk })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('CLI composition timed out')) }, 10_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (code !== 0) reject(new Error(errors + output + failures.map(error => String(error)).join("\n")))
      else { try { resolve(JSON.parse(output)) } catch (error) { reject(error) } }
    })
  })
  const options = ['--assembly', 'assemblies/support.yaml']
  const first = await run('run', path, 'My payment failed.', ...options)
  assert.deepEqual(first.outcome, { status: 'completed', content: 'Topic: billing' })
  const inspected = await run('inspect', path)
  assert.equal(inspected.executions.length, 3)
  assert.deepEqual(inspected.executions.find(e => e.target.id === 'classify')!.permissions, ['openrouter-jev'])
  assert.deepEqual(inspected.executions.find(e => e.target.id === 'answer')!.permissions, ['openrouter-haiku'])
  assert.deepEqual(await run('resume', path, first.executionId, ...options), first)
  assert.equal(decisions, 4)
  assert.deepEqual(failures, [])
})
