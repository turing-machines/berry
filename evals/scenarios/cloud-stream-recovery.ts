import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {receipt, profile, enrollmentId} from '../../tests/fixtures/cloud-model.ts'
import type {ChatSubmission, Observation} from '@berry/cloud-client/gateway'

type Report = {id: string; machineId: string; prepared: unknown; messages: {id: string; content: string}[]; unresolved: number;
  view: {calls: {id: string}[]; outcome: {status: string; content: {text: string}} | null}}

export default scenario({id: 'cloud-stream-recovery', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000,
  evidenceBytes: 16777216, description: 'Kill an isolated machine after retained Cloud text, then recover the same call and Port messages through GET only.',
  async run(context) {
    let accepted: ChatSubmission | undefined, complete = false, posts = 0, gets = 0
    const errors: string[] = []
    const event = (value: object, sequence_number: number) => `data: ${JSON.stringify({...value, sequence_number})}\n\n`
    const prefix = event({type: 'response.created', response: {id: 'gen-controlled'}}, 0)
      + event({type: 'response.output_text.delta', item_id: 'msg-1', output_index: 0, content_index: 0, delta: 'Retained '}, 1)
    const suffix = event({type: 'response.output_text.delta', item_id: 'msg-1', output_index: 0, content_index: 0, delta: 'answer.'}, 2)
      + event({type: 'response.completed', response: {id: 'gen-controlled', model: profile.model, status: 'completed',
        output: [{id: 'msg-1', type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text: 'Retained answer.', annotations: []}]}],
        usage: {input_tokens: 12, output_tokens: 4, total_tokens: 16}}}, 3)
    const server = createServer((request, response) => {void (async () => {
      assert.equal(request.headers['x-berry-enrollment-id'], enrollmentId)
      if (request.method === 'POST') {
        posts++; assert.equal(posts, 1)
        accepted = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString())
        response.writeHead(202, {'content-type': 'application/json'}); response.end(JSON.stringify(receipt(accepted!, undefined, 'pending'))); return
      }
      assert.equal(request.method, 'GET'); gets++; assert.ok(accepted)
      const after = Number(new URL(request.url!, 'http://localhost').searchParams.get('after'))
      const observations: Observation[] = [
        {sequence: 1, kind: 'transport' as const, providerId: null, detail: {status: 200, format: 'sse'}, bodyBase64: ''},
        {sequence: 2, kind: 'chunk' as const, providerId: null, detail: {}, bodyBase64: Buffer.from(prefix).toString('base64')},
        ...(complete ? [
          {sequence: 3, kind: 'chunk' as const, providerId: null, detail: {}, bodyBase64: Buffer.from(suffix).toString('base64')},
          {sequence: 4, kind: 'result' as const, providerId: 'gen-controlled', detail: {replayComplete: true, success: true}, bodyBase64: ''},
        ] : []),
      ].filter(item => item.sequence > after)
      const page = {...receipt(accepted), after: observations.at(-1)?.sequence ?? after, hasMore: false, observations}
      response.writeHead(200, {'content-type': 'application/json'}); response.end(JSON.stringify(page))
    })().catch(error => {errors.push(String(error)); response.writeHead(500); response.end()})})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    context.defer('controlled-cloud', () => new Promise<void>(resolve => {server.closeAllConnections(); server.close(() => resolve())}))
    const origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`
    const start = (mode: string, previous = '') => {
      const artifact = join(context.directory, mode + '.bundle')
      const child = fork(new URL('../fixtures/cloud-stream-process.ts', import.meta.url), [mode, join(context.profile, 'machine.sqlite'), origin, previous, artifact],
        {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
      const exit = once(child, 'exit'); let diagnostic = ''
      child.stderr!.on('data', data => {diagnostic += data})
      context.defer('machine-' + mode, async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exit})
      const report = new Promise<Report>((resolve, reject) => {
        child.once('message', value => resolve(value as Report)); child.once('error', reject)
        child.once('exit', () => reject(new Error('Machine exited without report: ' + diagnostic)))
      })
      return {child, exit, report, artifact}
    }
    const running = start('start'), before = await running.report
    await context.evidence.json('before', before)
    await context.evidence.save('before.bundle', await readFile(running.artifact), 'application/json')
    running.child.kill('SIGKILL'); assert.deepEqual(await running.exit, [null, 'SIGKILL'])
    complete = true
    const resumed = start('resume', before.id), after = await resumed.report
    assert.deepEqual(await resumed.exit, [0, null])
    await context.evidence.json('after', after)
    await context.evidence.save('history.bundle', await readFile(resumed.artifact), 'application/json')
    await context.evidence.json('transport', {posts, gets, errors, accepted, prefix, suffix})
  },
  graders: [{id: 'retained-call-and-text', version: '1', required: true, async assess(evidence) {
    const before = await evidence.json<Report>('before'), after = await evidence.json<Report>('after')
    const io = await evidence.json<{posts: number; gets: number; errors: string[]}>('transport')
    const pass = before.id === after.id && before.machineId === after.machineId && isDeepStrictEqual(before.prepared, after.prepared)
      && before.view.calls[0]?.id === after.view.calls[0]?.id && before.view.outcome === null
      && after.view.outcome?.status === 'completed' && after.view.outcome.content.text === 'Retained answer.' && after.unresolved === 0
      && before.messages.length === 1 && after.messages.length === 2 && isDeepStrictEqual(before.messages[0], after.messages[0])
      && after.messages.map(message => message.content).join('') === 'Retained answer.' && io.posts === 1 && io.gets >= 2 && io.errors.length === 0
    return {status: pass ? 'pass' : 'fail', explanation: 'The exact call, request, retained prefix and final output survive actual process loss. Recovery only reads; real History admits no duplicate prefix. Controlled Cloud receipts do not certify real supplier quality, payments, SQL settlement or packaged desktop behavior.',
      evidence: ['before', 'after', 'transport', 'before.bundle', 'history.bundle']}
  }}],
})
