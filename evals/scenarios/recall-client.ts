import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {accountService} from '../fixtures/account-service.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {HostComponents} from '../../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {teiConfiguration, teiInfo} from '../../tests/fixtures/embeddings.ts'

export default scenario({id: 'recall-client', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 360000,
  evidenceBytes: 134217728,
  description: 'Actual packaged client captures shipped libraries, selects real corpus/provider connections, reviews grants and explicitly publishes/indexes/searches. Lost invocation acknowledgement retains its original request.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []}), clock = new SystemClock()
    const declaration = join(context.workspace, 'assembly.yaml'), permissions = ['retained-index.inspect', 'retained-index.page', 'retained-index.update', 'retained-index.search', 'tei-embedding']
    await writeFile(declaration, stringify({packages: {"berry/vault": {version: "1"}, "berry/retained-index": {version: "2"}, "berry/tei": {version: "1", config: teiConfiguration}}, entry: null, permissions,
      limits: {calls: 256, steps: 1024, concurrency: 4, timeout: 90000}}))
    const bytes = await buildAssembly(declaration), requests: unknown[] = []
    const send: typeof fetch = async (url, init) => {
      if (String(url).endsWith('/info')) return Response.json(teiInfo)
      const request = JSON.parse(init!.body as string) as {input: string[]}; requests.push(request)
      return Response.json({object: 'list', model: teiInfo.served_model_name,
        data: request.input.map((_text, index) => ({object: 'embedding', index, embedding: [1, 0]})),
        usage: {prompt_tokens: 7, total_tokens: 7}})
    }
    const peer = await accountService(), password = 'controlled-recall-password'
    Object.assign(peer.state, {registered: true, verified: true, password, name: 'Recall evaluator'})
    context.defer('account-peer', () => peer.close())
    let storage = new MemoryStore()
    const open = async () => {
      const components = await new HostComponents({workspace: context.workspace, environment: {}, state: join(context.directory, 'machine.sqlite')},
        undefined, assemblyConfiguration(bytes), undefined, undefined, undefined, context.log).open()
      try {return {components, ...await openAssembly(storage, bytes, components, {}, send, components.code, undefined, undefined, undefined, context.log)}}
      catch (error) {await components.close(); throw error}
    }
    let owner = await open()
    context.defer('components', async () => {await owner.components.close(); await owner.machine.close()})
    const initialAccount = owner.components.channels(owner.machine).find(channel => channel.name === 'account')!
    const initial = await initialAccount.read(context.signal) as {server: {version: number}}
    const selected = await initialAccount.send({action: 'select-server', origin: peer.origin, version: initial.server.version}, context.signal) as {phase: string}
    assert.equal(selected.phase, 'server-changed')
    // Apply the ordinary saved Cloud origin through a real owner reopen. The
    // component-owned Vault retains custody; no parallel account owner exists.
    const machineId = owner.machine.id
    await owner.components.close()
    const records = await Array.fromAsync(storage.read())
    await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
    const {machine, components} = owner, channels = components.channels(machine)
    assert.equal(machine.id, machineId)
    assert.equal(channels.filter(channel => channel.name === 'account').length, 1)
    const account = channels.find(channel => channel.name === 'account')!
    assert.equal((await account.read(context.signal) as {origin: string}).origin, peer.origin)
    assert.equal((await account.send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}).phase, 'connected')
    const token = randomBytes(32).toString('hex'), host = new Host(machine, {token, clientOrigin: desktop.origin,
      limits: {calls: 256, steps: 1024, concurrency: 4, timeout: 90000}}, clock, channels, undefined, undefined, context.log)
    context.defer('host', () => host.close())
    context.collect('requests', async () => context.evidence.json('model-requests', requests))
    context.collect('selections', async () => context.evidence.json('selections', machine.selections))
    await desktop.run('evals/journeys/recall.ts', {}, {url: await host.listen(), token})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'recall-client-path', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{published: boolean; indexed: boolean; semantic: boolean; retainedRequest: boolean;
      removed: boolean; closedBeforeAdmission: boolean; originalText: string}>('desktop/result')
    const requests = await evidence.json<{input: string[]}[]>('model-requests')
    return {status: result.published && result.indexed && result.semantic && result.retainedRequest && result.removed && result.closedBeforeAdmission
      && requests.length === 2 && requests[0]!.input[0] === 'document: ' + result.originalText
      && requests[1]!.input[0]?.startsWith('query: ') ? 'pass' : 'fail',
    explanation: 'Actual packaged presentation and ordinary runtime owners; only two declared finite provider requests. Controlled vectors do not establish model relevance.',
    evidence: ['desktop/result', 'desktop/history.bundle', 'model-requests', 'selections']}
  }}],
})
