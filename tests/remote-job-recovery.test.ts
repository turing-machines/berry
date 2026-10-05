import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('remote jobs survive owner loss without duplicate submission or invented cancellation', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-remote-jobs-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const jobs = new Map<string, {id: string; key: string; account: string; input: unknown; status: string}>()
  let accepted = Promise.withResolvers<void>(), lookups = 0, cancellations = 0, supportLookup = true
  const server = createServer(async (request, response) => {
    const account = String(request.headers['x-account']), route = request.url!
    if (request.method === 'POST') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const id = 'job-' + (jobs.size + 1)
      jobs.set(id, {id, key: body.key, account, input: body.input, status: 'running'})
      accepted.resolve()
      return // The job exists, but its submission acknowledgement is lost.
    }
    let job
    if (route.startsWith('/submissions/')) {
      lookups++
      job = supportLookup ? [...jobs.values()].find(value => value.account === account && value.key === decodeURIComponent(route.slice(13))) : undefined
    } else job = jobs.get(route.slice(6))
    if (!job || job.account !== account) {response.writeHead(404); response.end(); return}
    if (request.method === 'DELETE') {cancellations++; job.status = 'cancel_requested'}
    response.writeHead(200, {'content-type': 'application/json'})
    response.end(JSON.stringify({job: job.id, status: job.status}))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => {server.closeAllConnections(); server.close(() => resolve())}))
  const endpoint = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const start = (database: string, mode: string, account = 'original-account', id = '', job = '') => {
    const child = fork(new URL('./fixtures/remote-job-process.ts', import.meta.url),
      [mode, join(directory, database + '.sqlite'), endpoint, account, id, job], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
    let diagnostic = ''
    child.stderr!.on('data', data => {diagnostic += data})
    t.after(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')})
    const exited = once(child, 'exit')
    const message = new Promise<any>((resolve, reject) => {
      child.once('message', resolve); child.once('error', reject)
      child.once('exit', (code, signal) => reject(new Error(`Witness exited before its report: ${code ?? signal}\n${diagnostic}`)))
    })
    return {child, message, exited}
  }
  const loseOwner = async (database: string) => {
    accepted = Promise.withResolvers<void>()
    const running = start(database, 'start'), checkpoint = await running.message
    await accepted.promise
    running.child.kill('SIGKILL'); assert.deepEqual(await running.exited, [null, 'SIGKILL'])
    return checkpoint
  }
  const finish = async (...args: Parameters<typeof start>) => {
    const running = start(...args), result = await running.message
    assert.deepEqual(await running.exited, [0, null])
    return result
  }
  const checkpoint = await loseOwner('reconcile')
  assert.equal(jobs.size, 1)
  assert.deepEqual(jobs.get('job-1')!.input, {task: 'Keep the original complete submission'})
  const recovered = await finish('reconcile', 'resume', 'original-account', checkpoint.id)
  assert.equal(recovered.machineId, checkpoint.machineId)
  assert.deepEqual(recovered.view.calls.map((call: {id: string}) => call.id), checkpoint.calls)
  assert.deepEqual(recovered.view.outcome, {status: 'completed', content: {job: 'job-1', status: 'running'}})
  assert.equal(recovered.unresolved, 0); assert.equal(jobs.size, 1); assert.equal(lookups, 1)
  const repeated = await finish('reconcile', 'resume', 'original-account', checkpoint.id)
  assert.deepEqual(repeated, recovered); assert.equal(lookups, 1)
  const requested = await finish('reconcile', 'cancel', 'original-account', '', 'job-1')
  assert.equal(requested.view.outcome.content.status, 'cancel_requested')
  const stillRunning = await finish('reconcile', 'observe', 'original-account', '', 'job-1')
  assert.equal(stillRunning.view.outcome.content.status, 'cancel_requested')
  jobs.get('job-1')!.status = 'cancelled'
  const confirmed = await finish('reconcile', 'observe', 'original-account', '', 'job-1')
  assert.equal(confirmed.view.outcome.content.status, 'cancelled'); assert.equal(cancellations, 1)

  supportLookup = false
  const unknown = await loseOwner('unknown')
  const unresolved = await finish('unknown', 'resume', 'original-account', unknown.id)
  assert.equal(unresolved.view.calls[0].outcome.status, 'unknown'); assert.equal(unresolved.unresolved, 1)
  assert.equal(jobs.size, 2, 'Missing reconciliation support must not resubmit an accepted job')

  supportLookup = true
  const scoped = await loseOwner('scope'), priorLookups = lookups
  const changed = await finish('scope', 'resume', 'replacement-account', scoped.id)
  assert.equal(changed.unresolved, 1); assert.equal(lookups, priorLookups)
  assert.equal(jobs.size, 3, 'A changed account cannot observe or replace the original accepted operation')
})
