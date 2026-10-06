import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {scenario} from '../scenario.ts'

type Cost = {phase: string; chargedNano: string | null; api: string; machineKind: string;
  quota: {charged: string | null}[]; coverage: {native: string; charged: string; companyCovered: string} | null}
type Accounting = {contract: string; run: string; source: string; maximumAllocationNano: string; maximumPosts: number;
  posts: {endpoint: string}[]; accepted: string[]; errors: string[]; activity: {active: number; admitting: number};
  costs: {rows: Cost[]; spend: {spentNano: string; reservedNano: string; deficitNano: string}}}
type Report = {machineId: string; unresolved: number; classifier: {outcome: {status: string} | null}; outputs: unknown[];
  worker: {outcome: {status: string; content: {deliverable?: string}}} | null;
  installations: {available: boolean; package?: {name: string}}[]; models: {operation: string; interaction: string}[]}

export default scenario({id: 'cloud-assistant-live', version: '1', boundary: 'contract', modelMode: 'live', timeoutMs: 300000,
  evidenceBytes: 67108864, description: 'Run the unchanged shipped Assistant and finite worker through an isolated PostgreSQL Cloud fixture and actual OpenRouter generation/classification.',
  async run(context) {
    const {origin, enrollmentId, run, source} = context.input
    assert.equal(typeof origin, 'string'); assert.equal(typeof enrollmentId, 'string')
    assert.equal(typeof run, 'string'); assert.equal(typeof source, 'string')
    assert.match(origin as string, /^http:\/\/127\.0\.0\.1:\d+$/)
    const credential = process.env.BERRY_CLOUD_ENROLLMENT_KEY
    assert.ok(credential && /^[A-Za-z0-9_-]{43}$/.test(credential), 'An isolated Cloud enrollment credential is required')
    const accounting = async (): Promise<Accounting> => {
      const response = await fetch(origin + '/acceptance', {headers: {authorization: 'Bearer ' + credential, 'x-berry-enrollment-id': enrollmentId as string},
        redirect: 'error', signal: AbortSignal.timeout(10000)})
      assert.equal(response.status, 200)
      const bytes = await response.bytes(); assert.ok(bytes.length < 2097152)
      const value = JSON.parse(Buffer.from(bytes).toString()) as Accounting
      assert.equal(value.contract, 'berry-cloud-assistant-fixture-v1'); assert.equal(value.run, run); assert.equal(value.source, source)
      assert.equal(value.maximumAllocationNano, '100000000'); assert.equal(value.maximumPosts, 8)
      return value
    }
    context.collect('cloud-accounting', async () => {await context.evidence.json('cloud-accounting', await accounting())})
    const before = await accounting(); assert.equal(before.posts.length, 0); assert.equal(before.accepted.length, 0)
    await context.evidence.json('cloud-before', before)
    const client = new GatewayClient(origin as string, enrollmentId as string, async () => credential)
    const discovery = await client.models(context.signal)
    for (const profile of ['berry-cloud-chat-request-v1', 'berry-cloud-chat-stream-v1', 'berry-cloud-classification-v1']) {
      assert.equal(discovery.models.filter(model => model.profile === profile && model.reservation === 'estimated-tokens-v1').length, 1)
    }
    await context.evidence.json('discovery', discovery)
    const configuration = join(context.directory, 'models.json'), artifact = join(context.directory, 'history.bundle')
    await writeFile(configuration, JSON.stringify(discovery))
    const child = fork(new URL('../fixtures/cloud-assistant-process.ts', import.meta.url),
      ['live', join(context.profile, 'machine.sqlite'), context.workspace, origin as string, artifact, configuration],
      {stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: {PATH: process.env.PATH, BERRY_CLOUD_ENROLLMENT_KEY: credential}})
    const exit = once(child, 'exit'); let diagnostic = ''
    child.stderr!.on('data', data => {diagnostic += data; if (diagnostic.length > 1048576) child.kill('SIGTERM')})
    context.defer('assistant', async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exit
      await context.evidence.text('diagnostic', diagnostic)
      const bytes = await readFile(artifact).catch(() => undefined)
      if (bytes) await context.evidence.save('history.bundle', bytes, 'application/json')
      else await context.evidence.gap('The full machine History is unavailable')
    })
    const report = await new Promise<Report>((resolve, reject) => {
      child.once('message', value => resolve(value as Report)); child.once('error', reject)
      child.once('exit', () => reject(new Error('The isolated Assistant exited before its report: ' + diagnostic)))
    })
    await context.evidence.json('assistant', report)
    assert.deepEqual(await exit, [0, null])
    for (;;) {
      context.signal.throwIfAborted()
      const observed = await accounting()
      if (!observed.activity.active && !observed.activity.admitting) break
      await delay(25, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'actual-assistant-and-accounting', version: '1', required: true, async assess(evidence) {
    const report = await evidence.json<Report>('assistant'), cloud = await evidence.json<Accounting>('cloud-accounting')
    const costs = cloud.costs.rows, native = costs.reduce((sum, row) => sum + BigInt(row.coverage?.native ?? 0), 0n)
    const spent = costs.reduce((sum, row) => sum + BigInt(row.chargedNano ?? 0), 0n)
    const pass = report.unresolved === 0 && report.classifier.outcome?.status === 'completed'
      && JSON.stringify(report.outputs).includes('391') && report.worker?.outcome.status === 'completed' && /391/.test(report.worker.outcome.content.deliverable ?? '')
      && report.installations.some(item => item.available && item.package?.name === 'berry/assistant')
      && ['classification/request', 'generation/request', 'generation/stream'].every(operation => report.models.some(model => `${model.operation}/${model.interaction}` === operation))
      && costs.length >= 4 && costs.length === cloud.posts.length && cloud.accepted.length === cloud.posts.length && cloud.posts.length <= 8 && !cloud.errors.length
      && costs.some(row => row.api === 'openrouter-systemone-v1') && costs.some(row => row.api === 'openrouter-chat-v1')
      && costs.every(row => row.phase === 'settled' && row.machineKind === 'local' && row.chargedNano !== null && row.coverage
        && BigInt(row.coverage.charged) + BigInt(row.coverage.companyCovered) === BigInt(row.coverage.native)
        && row.quota.length === 1 && row.quota[0]!.charged === row.coverage.charged)
      && native > 0n && spent > 0n && spent <= 100000000n && cloud.costs.spend.spentNano === String(spent)
      && cloud.costs.spend.reservedNano === '0' && cloud.costs.spend.deficitNano === '0'
    return {status: pass ? 'pass' : 'fail', explanation: 'The shipped Assistant must route and answer the arithmetic question using actual Cloud generation/classification, and its finite worker must independently return 391. Every original provider dispatch must settle native customer usage and supplier money exactly once within the finite allocation. This is an isolated runtime/accounting witness, not desktop UX, hosted isolation, broad model quality or production readiness.',
      evidence: ['assistant', 'cloud-before', 'cloud-accounting', 'discovery', 'history.bundle'], metrics: {providerPosts: cloud.posts.length, nativeTokens: Number(native), supplierNano: Number(spent)}}
  }}],
})
