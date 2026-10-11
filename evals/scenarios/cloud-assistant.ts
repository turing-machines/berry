import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {receipt, profile, enrollmentId} from '../../tests/fixtures/cloud-model.ts'
import {classificationProfile} from '../../tests/fixtures/cloud-classification.ts'
import type {ChatSubmission, Observation} from '@berry/cloud-client/gateway'

type Report = {id: string; machineId: string; classifier: {id: string; outcome: {status: string} | null}; prepared: unknown;
  outputs: {content: unknown}[]; unresolved: number; installations: {available: boolean; package?: {name: string}}[]; models: {operation: string; interaction: string}[];
  worker: {outcome: {status: string; content: {deliverable?: string}}} | null;
  calls: {target?: {definition: {name: string}}; outcome?: {status: string; content?: unknown} | null}[]}
export default scenario({id: 'cloud-assistant', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 120000,
  evidenceBytes: 67108864, description: 'Prepare the complete shipped Assistant, interrupt its Cloud classification, then retain one decision and continue native streaming through GET-only recovery.',
  async run(context) {
    const accepted = new Map<string, ChatSubmission>(), errors: string[] = []
    let complete = false, classifications = 0, generations = 0, gets = 0
    const server = createServer((request, response) => {void (async () => {
      assert.equal(request.headers['x-berry-enrollment-id'], enrollmentId)
      const url = new URL(request.url!, 'http://localhost')
      let submission: ChatSubmission
      if (request.method === 'POST') {
        submission = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString()) as ChatSubmission
        assert.ok(!accepted.has(submission.id), 'No accepted machine call may be submitted twice')
        accepted.set(submission.id, submission)
        if (submission.serviceRevision === classificationProfile.revision) classifications++
        else generations++
        response.writeHead(202, {'content-type': 'application/json'}); response.end(JSON.stringify(receipt(submission, undefined, 'pending'))); return
      }
      assert.equal(request.method, 'GET'); gets++
      submission = accepted.get(url.pathname.split('/').at(-1)!)!
      assert.ok(submission)
      const after = Number(url.searchParams.get('after')), input = JSON.parse(submission.input)
      let observations: Observation[]
      if (submission.serviceRevision === classificationProfile.revision) {
        assert.equal(classifications, 1)
        if (!complete) {response.writeHead(200, {'content-type': 'application/json'}); response.end(JSON.stringify(receipt(submission, undefined, 'pending'))); return}
        const answers = Object.fromEntries(Object.entries(input.questions as Record<string, {type: string; criteria: Record<string, unknown>}>).map(([name, q]) => {
          assert.equal(q.type, 'choice')
          const labels = Object.keys(q.criteria), selected = labels.find(label => label === 'self' || JSON.stringify(q.criteria[label]).includes('self')) ?? labels[0]!
          return [name, {type: 'choice', choice: selected, confidence: 1, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === selected)]))}]
        }))
        observations = receipt(submission, {id: 'gen-controlled', model: classificationProfile.model, provider: 'TypeSafe', answers,
          usage: {input_tokens: 84, output_tokens: 12, cost: 0.000003528}}).observations.slice()
      } else if (input.stream === false) {
        observations = receipt(submission, {id: 'gen-controlled', model: profile.model, status: 'completed',
          output: [{id: 'msg-worker', type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text',
            text: JSON.stringify({summary: 'The controlled finite worker returned its result.', deliverable: 'FINITE-WORKER-OK', remaining: [], blockers: []}), annotations: []}]}],
          usage: {input_tokens: 100, output_tokens: 30, total_tokens: 130}}).observations.slice()
      } else {
        assert.equal(input.stream, true)
        const routed = input.input.some((item: {type?: string}) => item.type === 'function_call_output')
        const output = routed ? [{id: 'msg-1', type: 'message', role: 'assistant', status: 'completed',
          content: [{type: 'output_text', text: 'The original Cloud decision was retained.', annotations: []}]}]
          : [{id: 'fc-1', type: 'function_call', call_id: 'route-once', name: 'route_request', arguments: JSON.stringify({message: 'Answer the current question in this conversation.'}), status: 'completed'}]
        const events = [{type: 'response.created', response: {id: 'gen-controlled'}}, {type: 'response.completed', response: {
          id: 'gen-controlled', model: profile.model, status: 'completed', output, usage: {input_tokens: 200, output_tokens: 20, total_tokens: 220}}}]
        const body = events.map((event, sequence_number) => `data: ${JSON.stringify({...event, sequence_number})}\n\n`).join('')
        observations = [{sequence: 1, kind: 'transport', providerId: null, detail: {status: 200, format: 'sse'}, bodyBase64: ''},
          {sequence: 2, kind: 'chunk', providerId: null, detail: {}, bodyBase64: Buffer.from(body).toString('base64')},
          {sequence: 3, kind: 'result', providerId: 'gen-controlled', detail: {replayComplete: true, success: true}, bodyBase64: ''}]
      }
      observations = observations.filter(item => item.sequence > after)
      response.writeHead(200, {'content-type': 'application/json'})
      response.end(JSON.stringify({...receipt(submission), after: observations.at(-1)?.sequence ?? after, hasMore: false, observations}))
    })().catch(error => {errors.push(String(error)); response.writeHead(500); response.end()})})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    context.defer('controlled-cloud', () => new Promise<void>(resolve => {server.closeAllConnections(); server.close(() => resolve())}))
    const origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`
    const start = (mode: string) => {
      const artifact = join(context.directory, mode + '.bundle'), child = fork(new URL('../fixtures/cloud-assistant-process.ts', import.meta.url),
        [mode, join(context.profile, 'machine.sqlite'), context.workspace, origin, artifact], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
      const exit = once(child, 'exit'); let diagnostic = ''
      child.stderr!.on('data', data => {diagnostic += data})
      context.defer('machine-' + mode, async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await exit; await context.evidence.text(mode + '-diagnostic', diagnostic)
        const bytes = await readFile(artifact).catch(() => undefined)
        if (bytes) await context.evidence.save(mode + '.bundle', bytes, 'application/json')
      })
      const report = new Promise<Report>((resolve, reject) => {
        child.once('message', value => resolve(value as Report)); child.once('error', reject)
        child.once('exit', () => reject(new Error('Assistant exited without report: ' + diagnostic)))
      })
      return {child, exit, report}
    }
    context.collect('transport', async () => {await context.evidence.json('transport', {classifications, generations, gets, errors, accepted: [...accepted.values()]})})
    const running = start('start'), before = await running.report
    await context.evidence.json('before', before)
    const until = Date.now() + 10000
    while (!classifications) {if (Date.now() > until) throw new Error('No classification POST was observed'); await delay(10)}
    running.child.kill('SIGKILL'); assert.deepEqual(await running.exit, [null, 'SIGKILL']); complete = true
    const resumed = start('resume'), after = await resumed.report
    await context.evidence.json('after', after)
    assert.deepEqual(await resumed.exit, [0, null])
  },
  graders: [{id: 'assistant-and-original-classification', version: '1', required: true, async assess(evidence) {
    const before = await evidence.json<Report>('before'), after = await evidence.json<Report>('after')
    const io = await evidence.json<{classifications: number; generations: number; gets: number; errors: string[]}>('transport')
    const pass = before.id === after.id && before.machineId === after.machineId && before.classifier.id === after.classifier.id
      && before.classifier.outcome === null && after.classifier.outcome?.status === 'completed' && isDeepStrictEqual(before.prepared, after.prepared)
      && after.unresolved === 0 && io.classifications === 1 && io.generations === 3 && io.gets > 2 && !io.errors.length
      && after.worker?.outcome.status === 'completed' && after.worker.outcome.content.deliverable === 'FINITE-WORKER-OK'
      && after.installations.some(item => item.available && item.package?.name === 'berry/assistant')
      && ['classification/request', 'generation/request', 'generation/stream'].every(operation => after.models.some(model => `${model.operation}/${model.interaction}` === operation))
      && after.calls.some(call => call.target?.definition.name === 'route_request' && call.outcome?.status === 'completed'
        && (call.outcome.content as {decision?: string})?.decision === 'self')
      && after.calls.some(call => call.target?.definition.name === 'route_choice' && call.outcome?.status === 'completed' && call.outcome.content === 'self')
      && JSON.stringify(after.outputs).includes('The original Cloud decision was retained.')
    return {status: pass ? 'pass' : 'fail', explanation: 'The full shipped Assistant prepares and routes through Cloud classification, then continues after actual process loss without another classification submission. Controlled probabilities and receipts establish machine/protocol behavior, not semantic model quality, PostgreSQL settlement, live supplier approval or desktop acceptance.',
      evidence: ['before', 'after', 'transport', 'start.bundle', 'resume.bundle']}
  }}],
})
