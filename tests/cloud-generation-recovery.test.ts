import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {receipt, answer, enrollmentId} from './fixtures/cloud-model.ts'
import type {ChatSubmission} from '@berry/cloud-client/gateway'

test('machine process loss recovers an archived Cloud model from retained History through GET only', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-cloud-generation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  let accepted = Promise.withResolvers<void>(), posts = 0, gets = 0, absent = false
  const operations = new Map<string, ChatSubmission>(), keys: string[] = [], errors: unknown[] = []
  const server = createServer((request, response) => {void (async () => {
    assert.equal(request.headers['x-berry-enrollment-id'], enrollmentId)
    keys.push(String(request.headers.authorization))
    if (request.method === 'POST') {
      posts++
      const chunks = await Array.fromAsync(request), body = JSON.parse(Buffer.concat(chunks).toString()) as ChatSubmission
      assert.equal(body.periodId, 'current')
      assert.ok(!operations.has(body.id), 'No second POST is permitted, even with the same identity')
      operations.set(body.id, body); accepted.resolve()
      return // The Cloud operation exists; local acknowledgement never arrives.
    }
    assert.equal(request.method, 'GET'); gets++
    const url = new URL(request.url!, 'http://127.0.0.1')
    const operation = operations.get(url.pathname.split('/').at(-1)!)
    if (!operation || absent) {response.writeHead(404); response.end('{}'); return}
    response.writeHead(200, {'content-type': 'application/json'}); response.end(JSON.stringify(receipt(operation)))
  })().catch(error => {errors.push(error); response.writeHead(500); response.end('{}')})})
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => {server.closeAllConnections(); server.close(() => resolve())}))
  const origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const start = (database: string, mode: string, previous = '', account = 'original-cloud-account', key = 'x'.repeat(43)) => {
    const child = fork(new URL('./fixtures/cloud-generation-process.ts', import.meta.url),
      [mode, join(directory, database + '.sqlite'), origin, previous, account, key], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
    let diagnostic = ''
    child.stderr!.on('data', data => {diagnostic += data})
    t.after(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')})
    const exited = once(child, 'exit')
    const message = new Promise<any>((resolve, reject) => {
      child.once('message', resolve); child.once('error', reject)
      child.once('exit', (code, signal) => reject(new Error(`Cloud witness exited before its report: ${code ?? signal}\n${diagnostic}`)))
    })
    return {child, message, exited}
  }
  const lose = async (database: string) => {
    accepted = Promise.withResolvers<void>()
    const owner = start(database, 'start'), checkpoint = await owner.message
    await accepted.promise
    owner.child.kill('SIGKILL'); assert.deepEqual(await owner.exited, [null, 'SIGKILL'])
    return checkpoint
  }
  const finish = async (...args: Parameters<typeof start>) => {
    const owner = start(...args), result = await owner.message
    assert.deepEqual(await owner.exited, [0, null]); return result
  }
  const first = await lose('complete')
  assert.equal(posts, 1)
  assert.equal([...operations.values()][0]!.input, first.prepared.input)
  assert.match(first.prepared.input, /Preserve all original input/)
  assert.ok(first.view.calls[0].args.startsWith('sha256:'))
  const recovered = await finish('complete', 'resume', first.id, 'original-cloud-account', 'y'.repeat(43))
  assert.equal(recovered.machineId, first.machineId)
  assert.deepEqual(recovered.prepared, first.prepared)
  assert.equal(recovered.view.calls[0].id, first.view.calls[0].id)
  assert.equal(recovered.view.outcome.status, 'completed')
  assert.equal(recovered.view.outcome.content.text, answer.choices[0]!.message.content)
  assert.equal(recovered.unresolved, 0); assert.equal(posts, 1); assert.equal(gets, 1)
  assert.equal(keys.at(-1), 'Bearer ' + 'y'.repeat(43))
  assert.deepEqual(await finish('complete', 'resume', first.id), recovered)
  assert.equal(gets, 1, 'A completed machine call cannot reread or regenerate')
  absent = true
  const missing = await lose('absent'), unresolved = await finish('absent', 'resume', missing.id)
  assert.equal(unresolved.unresolved, 1); assert.equal(unresolved.view.calls[0].outcome.status, 'unknown')
  assert.deepEqual(unresolved.prepared, missing.prepared); assert.equal(posts, 2)
  absent = false
  const scoped = await lose('scope'), reads = gets
  const foreign = await finish('scope', 'resume', scoped.id, 'different-cloud-account')
  assert.equal(foreign.unresolved, 1); assert.equal(gets, reads); assert.equal(posts, 3)
  assert.deepEqual(errors, [])
})
