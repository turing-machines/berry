import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {GatewayClient, GatewayFailure} from '@berry/cloud-client/gateway'
import {scenario} from '../scenario.ts'
import {FundedResourceFixture} from '../fixtures/funded-resource.ts'
import {compose} from '../../composition/compose.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {compositionLoader} from '../../composition/native.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {Usage} from '../../machine/usage.ts'
import {ComponentScope} from '../../machine/component.ts'
import {buildComposition} from '../../native/build.ts'
import {fileBytes, readFile, retainFile} from '../../machine/files.ts'
import type {Json} from '../../machine/memory/value.ts'

export default scenario({id: 'resource-foundation', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 360000,
  evidenceBytes: 67108864, description: 'A native agent consumes an account-funded component through real Cloud HTTP and PostgreSQL; retain files and original accounting through lost acknowledgement, reopening and Cloud payload expiry.',
  async run(context) {
    const {origin, endpoint, sourceHash} = context.input
    assert.equal(typeof origin, 'string'); assert.match(origin as string, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(typeof endpoint, 'string'); assert.ok((endpoint as string).startsWith(origin + '/'))
    const peer = async (method = 'GET') => {
      const response = await fetch(endpoint as string, {method, signal: context.signal, redirect: 'error'})
      assert.equal(response.status, 200); const value = await response.json() as {sourceHash: string; claims: string[]; submissions: number; retired: boolean; methods: {method: string; path: string}[]}
      assert.equal(value.sourceHash, sourceHash); return value
    }
    context.defer('cloud', async () => {await fetch(endpoint + '', {method: 'DELETE', signal: AbortSignal.timeout(10000)})})
    const response = await fetch(endpoint + '/connections', {signal: context.signal}), connections = await response.json() as {sourceHash: string; clients: {enrollmentId: string; secret: string}[]}
    assert.equal(connections.sourceHash, sourceHash); assert.equal(connections.clients.length, 2)
    const client = (index: number) => new GatewayClient(origin as string, connections.clients[index]!.enrollmentId, async () => connections.clients[index]!.secret)
    const cloud = client(0), found = await cloud.tools(context.signal), profile = found.tools[0]!
    assert.equal(found.tools.length, 1)
    const code = new JavaScript(); context.defer('code', () => code.close())
    const name = 'funded-resource.process', clock = new SystemClock()
    let usage: Usage, scope: ComponentScope
    const open = () => compose(join(context.directory, 'machine.sqlite'), async machine => {
      usage = new Usage(machine.state!, 0, '0', context.log)
      const component = new FundedResourceFixture(cloud, profile, found.accountId)
      scope = new ComponentScope([component]); await scope.open()
      const bound = await scope.get(component).bind!(new ComponentAccess(machine, clock, component.id))
      return bound.value.bindings.map(binding => usage.bindTool(binding))
    }, 2, {log: context.log, load: compositionLoader(new ModelCatalog([]), [name], code)})
    let machine = await open()
    context.defer('machine', async () => {await machine.close(); await scope.close()})
    const source = await retainFile(machine.retain.bind(machine), (async function* () {for (let n = 0; n < 100; n++) yield Buffer.alloc(1048576, 0x41)})(),
      {mediaType: 'application/octet-stream', filename: 'reference.bin'}, context.signal)
    const root = await machine.prepare(buildComposition([{path: 'main.md', content: `---
name: main
description: Process one explicit reference with the selected funded component
language: javascript
tools:
  - ${name}
---
export default async (input, tools) => tools["${name}"](input)
`}], 'main', [], [name]), [name])
    const execution = await machine.invoke(root, 'main', {file: source.file}, {calls: 8, steps: 64, concurrency: 2, deadline: Date.now() + 240000})
    const outcome = await machine.run(execution)
    await context.evidence.json('outcome', outcome as unknown as Json)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const result = outcome.content as {file: {$ref: string}; operation: string; accounting: Json}
    const before = await peer(); assert.deepEqual(before.claims, [result.operation]); assert.equal(before.submissions, 2)
    const totals = await usage!.read() as Record<string, Json>
    assert.equal(totals.account_quota_completed, 1); assert.equal(totals.account_quota_outstanding, 0); assert.equal(totals.usd, '0')
    assert.equal(totals.uncovered, 0)
    await assert.rejects(client(1).files(result.operation, context.signal), error => error instanceof GatewayFailure && error.status === 404)
    const aborted = new AbortController(); aborted.abort()
    await assert.rejects(cloud.files(result.operation, aborted.signal))
    const requestsBefore = (await peer()).methods.length
    await machine.close(); await scope!.close(); machine = await open()
    assert.deepEqual(await machine.run(execution), outcome)
    assert.equal((await peer()).methods.length, requestsBefore, 'Reopening completed work performs no Cloud IO')
    const retired = await peer('POST'); assert.equal(retired.retired, true)
    const retained = readFile(await machine.value(result.file.$ref)), hash = createHash('sha256')
    for await (const chunk of fileBytes({get: id => machine.value(id)}, retained)) hash.update(chunk)
    assert.equal('sha256:' + hash.digest('hex'), retained.sha256); assert.equal(retained.bytes, 9 * 1048576)
    await context.evidence.save('result.bin', fileBytes({get: id => machine.value(id)}, retained), retained.mediaType)
    assert.equal((await cloud.inspect({id: result.operation, periodId: 'current', serviceRevision: profile.revision,
      input: JSON.stringify({id: (await cloud.files(result.operation)).files.find(file => file.direction === 'input')!.id,
        digest: source.manifest.sha256, bytes: source.manifest.bytes, mediaType: source.manifest.mediaType})}, 0, context.signal)).phase, 'settled')
    const after = await peer(); assert.deepEqual(after.claims, before.claims); assert.equal(after.submissions, 2)
    await context.evidence.json('acceptance', {inputBytes: source.manifest.bytes, outputBytes: retained.bytes, sourceHash: sourceHash as string,
      originalOperation: result.operation, externalEffects: after.claims.length, submissions: after.submissions, funding: 'account-quota',
      usage: totals, accounting: result.accounting, restarted: true, foreignRefused: true, expiryRetained: true, cancelledReadInert: true})
    await context.evidence.json('cloud', after as unknown as Json)
  },
  graders: [{id: 'original-resource', version: '1', required: true, async assess(evidence) {
    const value = await evidence.json<Record<string, Json>>('acceptance')
    const cloud = await evidence.json<{operations: {operation_id: string; phase: string}[]}>('cloud')
    const accounting = value.accounting as {id: string; lines: {charged: string}[]}, usage = value.usage as Record<string, Json>
    const settled = cloud.operations.length === 1 && cloud.operations[0]?.operation_id === value.originalOperation && cloud.operations[0]?.phase === 'settled'
      && accounting.id === value.originalOperation && accounting.lines.length === 2
      && JSON.stringify(accounting.lines.map(line => line.charged).sort()) === JSON.stringify(['104857600', '9437184'])
      && usage.account_quota_completed === 1 && usage.account_quota_outstanding === 0 && usage.uncovered === 0 && usage.usd === '0'
    const result = await evidence.bytes('result.bin'), correctBytes = result.length === 9437184 && result.every(byte => byte === 0x5a)
    return {status: value.externalEffects === 1 && value.submissions === 2 && value.inputBytes === 104857600 && value.outputBytes === 9437184
      && correctBytes && settled && ['restarted', 'foreignRefused', 'expiryRetained', 'cancelledReadInert'].every(key => value[key] === true) ? 'pass' : 'fail',
      explanation: 'Actual machine Control, scoped State, Content and Usage compose with public Cloud HTTP and SQL settlement. Only the upstream supplier is controlled; no paid vendor or video-quality claim.',
      evidence: ['acceptance', 'outcome', 'cloud', 'result.bin']}
  }}],
})
