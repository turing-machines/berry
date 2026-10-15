import {modelDefaults} from '../composition/model-defaults.ts'
import {modelCalls} from './fixtures/model-calls.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { machineClient } from './fixtures/cli.ts'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classification } from './fixtures/classification.ts'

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
        call = { id: 'classify-call', name: 'classify', arguments: JSON.stringify({input: 'My payment failed.'}) }
      } else if (decisions === 2) {
        assert.deepEqual(JSON.parse(body.messages.findLast((m: {role: string}) => m.role === 'tool').content), { topic: 'billing' })
        call = { id: 'answer-call', name: 'answer', arguments: '{"message":"My payment failed.","topic":"billing"}' }
      } else if (decisions === 3) {
        assert.equal(body.tools, undefined)
        assert.deepEqual(JSON.parse(body.messages[1].content), { message: 'My payment failed.', topic: 'billing' })
      } else {
        assert.equal(decisions, 4)
        assert.equal(body.messages.findLast((m: {role: string}) => m.role === 'tool').tool_call_id, 'answer-call')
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
  const host = await machineClient(t, path, 'examples/machines/support/machine.yaml', (url, init) => fetch(new URL(new URL(String(url)).pathname, endpoint), init), {openrouter: 'fixture-key'})
  const receipt = await host.run('start', '--request-id', 'support', '--input', JSON.stringify('My payment failed.'))
  const first = await host.run('wait', receipt.executionId)
  assert.deepEqual(failures, [], 'The controlled supplier must accept the configured model dialect')
  assert.deepEqual(first.outcome, { status: 'completed', content: 'Topic: billing' })
  assert.equal(host.machine.executions.length, 3)
  assert.deepEqual(host.machine.executions.find(e => e.target.definition.name === 'classify')!.permissions, [modelDefaults.classification])
  assert.deepEqual(host.machine.executions.find(e => e.target.definition.name === 'answer')!.permissions, [modelDefaults.generation.request])
  assert.deepEqual(await host.run('start', '--request-id', 'support', '--input', JSON.stringify('My payment failed.')), receipt)
  await host.close()
  const reopened = await machineClient(t, path, 'examples/machines/support/machine.yaml', async () => { throw new Error('Completed work must not repeat inference') }, {openrouter: 'fixture-key'})
  assert.deepEqual((await reopened.run('inspect', first.id)).outcome, first.outcome)
  assert.equal(decisions, 4)
  assert.deepEqual(failures, [])
})
