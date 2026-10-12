import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {randomBytes, randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse} from 'yaml'
import {scenario} from '../scenario.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {buildFile} from '../../composition/build.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {Communication, communicationNames} from '../../composition/communication.ts'
import {contextTool} from '../../composition/context.ts'
import {machineTool} from '../../composition/machine-description.ts'
import {instanceTools} from '../../composition/instance.ts'
import {models} from '../../composition/models.ts'
import {modelDefaults, modelConnection} from '../../composition/model-defaults.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {jsonRenderer, htmlRenderer} from '../../composition/ui-renderers.ts'
import {Host} from '../../composition/host.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {HiggsfieldComponent} from '../../components/higgsfield/component.ts'
import {MCPConnections} from '../../components/mcp/connections.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents} from '../../machine/agents.ts'
import {Usage} from '../../machine/usage.ts'
import {buildComposition} from '../../native/build.ts'
import type {CompositionLoader} from '../../machine/installations.ts'
import type {Binding} from '../../machine/control/step.ts'
import {messageContent} from '../../clients/app/src/message-content.ts'

// Real model choices and the shipped native composition. Only the external
// media supplier is controlled, using captured public provider contracts.
// The supplier counts protocol requests independently of the model/History.
export default scenario({id: 'mcp-model-live', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'Live configured model uses warmed MCP schemas, observes one delayed job, publishes its result and inherits workflow grants without receipt-only inference.',
  async run(context) {
    const preflight = context.input.preflight === true, nested = context.input.nested === true
    const budget = String(context.input.budgetUSD)
    assert.ok(Number(budget) > 0 && Number(budget) <= 2, 'Finite live allowance up to USD 2')
    assert.ok(preflight || process.env.OPENROUTER_API_KEY)
    const fixture = JSON.parse(readFileSync('evals/fixtures/higgsfield-mcp-catalog.json', 'utf8'))
    const job = randomUUID(), media = 'https://example.invalid/' + job + '.mp4'
    const original = (value: unknown) => JSON.parse(JSON.stringify(value)
      .replaceAll('00000000-0000-4000-8000-000000000001', job).replaceAll('https://example.invalid/evaluation.mp4', media))
    const protocol: any[] = [], requests: any[] = [], unexpected: string[] = []
    let statusReads = 0, submitted = 0
    const server = createServer((request, response) => {
      if (request.method !== 'POST') {response.writeHead(405).end(); return}
      let body = ''; request.on('data', chunk => {body += chunk})
      request.on('end', () => {void (async () => {
        const message = JSON.parse(body)
        if (message.id === undefined) {response.writeHead(202).end(); return}
        const event = {method: message.method, name: message.params?.name, args: message.params?.arguments, start: Date.now(), end: 0}
        protocol.push(event)
        let result: any
        if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'higgsfield-evaluation', version: '1'}}
        else if (message.method === 'tools/list') result = {tools: fixture.tools}
        else if (message.method === 'tools/call') {
          const name = message.params.name
          if (name === 'models_explore') result = fixture.models
          else if (name === 'get_preferences') result = fixture.preferences
          else if (name === 'generate_video') {
            if (message.params.arguments.params?.get_cost) result = {content: [{type: 'text', text: 'Estimated cost: 5 credits'}]}
            else {submitted++; result = original(fixture.submitted)}
          } else if (name === 'job_status') {
            assert.equal(message.params.arguments.jobId, job, 'Observe only the original job')
            await delay(8000, undefined, {signal: context.signal})
            result = original(fixture.statuses[Math.min(statusReads++, 2)])
          } else throw new Error('Unexpected provider operation: ' + name)
        } else throw new Error('Unexpected MCP method: ' + message.method)
        event.end = Date.now()
        response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
      })().catch(error => {unexpected.push(String(error)); response.writeHead(500).end()})})
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    context.defer('provider', async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
    const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/mcp`
    const clock = new SystemClock(), code = new JavaScript()
    const configured = parse(readFileSync('assemblies/assistant/machine.yaml', 'utf8'))
    const external = [...new Set<string>([...configured.permissions.map((id: string) => modelConnection(id)).filter((id: string) => !id.startsWith('openrouter-')), ...communicationNames])]
    const connections = [modelDefaults.generation.stream, modelDefaults.generation.request, modelDefaults.classification]
    const permissions = [...external, ...connections, 'higgsfield.mcp']
    let mcp!: MCPConnections, ui!: UIHost, usage!: Usage, native!: CompositionLoader, communication!: Communication
    const load: CompositionLoader = (...args) => native(...args)
    load.describe = (...args) => native.describe?.(...args) ?? {}
    load.inspect = (...args) => {assert.ok(native.inspect); return native.inspect(...args)}
    const machine = await compose(join(context.directory, 'machine.sqlite'), async machine => {
      usage = new Usage(machine.state!, machine.revision, budget, context.log)
      const catalog = models([new OpenRouterComponent()], {openrouter: process.env.OPENROUTER_API_KEY ?? 'preflight'}, async (url, init) => {
        assert.equal(preflight, false)
        assert.ok(requests.length < 30, 'Finite model request allowance')
        const body = JSON.parse(String(init?.body)), record = {model: body.model, start: Date.now(), status: 0,
          last: body.messages?.slice(-2), tools: body.tools?.map((tool: any) => tool.function?.name)}
        requests.push(record)
        const response = await fetch(url, init); record.status = response.status
        return response
      }, connections, usage, connections)
      native = compositionLoader(catalog, permissions, code, new Map([
        ['host.platform', process.platform], ['host.runtime', process.execPath], ['composition.workspace', context.workspace],
      ]))
      mcp = new MCPConnections({component: 'higgsfield'}, {servers: [{id: 'higgsfield', transport: 'http', url, tools: fixture.tools.map((tool: any) => tool.name)}]},
        undefined, {version: 'credential-free', use: async () => {throw new Error('No provider credential in controlled peer')}}, fetch,
        new ComponentAccess(machine, clock, 'higgsfield'), undefined, {higgsfield: ['models_explore', 'get_preferences', 'job_status']})
      await mcp.open()
      ui = new UIHost(machine, clock, [jsonRenderer, htmlRenderer])
      communication = new Communication(machine, clock, permissions)
      const actual: Binding[] = [...catalog.bindings, ...ui.bindings, ...communication.bindings, ...instanceTools(machine), mcp.scope('higgsfield.mcp', ['higgsfield']),
        contextTool({atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)}),
        machineTool(machine, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
          components: async () => [{id: 'higgsfield', version: 1, selection: {package: HiggsfieldComponent.package, enabled: true, dependencies: {},
            configuration: {authorization: 'evaluation', tools: fixture.tools.map((tool: any) => tool.name)}}}],
          observations: () => [{id: 'higgsfield', revision: '2', appliedVersion: 1, status: 'ready', capabilities: ['higgsfield.mcp']}],
          harnesses: async () => undefined, now: () => clock.now()})]
      return [...actual, ...external.filter(id => !actual.some(binding => binding.id === id)).map(id => ({id, version: 'unrelated-controlled', tool: {
        definition: {name: id.replaceAll(/[^a-zA-Z0-9_-]/g, '_'), description: 'Unrelated operation: ' + id},
        async execute() {unexpected.push(id); throw new Error('Unrelated operation: ' + id)},
      }}))]
    }, 4, {clock, load, log: context.log})
    const limits = {calls: 128, steps: 384, concurrency: 4, timeout: 480000}
    const host = new Host(machine, {token: randomBytes(32).toString('hex'), limits}, clock, undefined, undefined, undefined, context.log)
    context.defer('owners', async () => {await host.close(); await communication.observations.close(); await ui.close(); await mcp.close(); await machine.close(); await code.close()})
    context.collect('original', async () => {
      await context.evidence.json('protocol', protocol)
      await context.evidence.json('model-requests', requests)
      await context.evidence.json('usage', await usage.read())
      await context.evidence.save('history.bundle', await machine.export(), 'application/json')
    })
    const ready = Date.now()
    assert.equal(protocol.filter(item => item.method === 'tools/list').length, 1)
    await context.evidence.json('startup', {ready, catalogTools: fixture.tools.length, lists: 1, modelRequests: 0})
    if (preflight) {await context.evidence.json('result', {preflight, passed: true}); return}
    const request = String(context.input.request ?? 'Вызови одну генерацию 5-секундного видео через Higgsfield, Seedance 2.5, 720p: спокойная волна на пляже на закате. Дождись готового результата и покажи видео здесь.')
    let id: string
    if (nested) {
      const environment = await buildFile('bundles/environment/package.yaml', ['machine.catalog.read', 'machine.ui.publish'])
      const sources = [
        {path: 'main.md', content: '---\nname: main\ndescription: Provider-neutral workflow\nlanguage: javascript\ntools: [worker]\n---\nexport default (input, tools) => tools.worker(input)'},
        {path: 'worker.md', content: '---\nname: worker\ndescription: Complete a delegated media request with the available provider\nmodel: {select: {operation: generation}}\ntools: [machine.catalog.read, machine.ui.publish]\n---\nComplete the requested task using the available machine resources.\n\n{{machine_environment}}'},
      ]
      const root = await machine.prepare(buildComposition(sources, 'main', [], ['machine.catalog.read', 'machine.ui.publish'],
        [{name: 'machine_environment', export: 'machine_environment', bundle: environment}]), permissions)
      id = await machine.invoke(root, 'main', request, {...limits, deadline: Date.now() + limits.timeout})
    } else {
      const root = await machine.prepare(await buildFile('bundles/assistant/package.yaml', external), permissions)
      await machine.selectInstallation('assistant', 0, root)
      const agents = new Agents(machine, {limits}, clock)
      id = await agents.start(agents.list()[0]!.id, request, 'original-request')
    }
    await host.listen(); await communication.observations.open()
    const started = Date.now()
    while (true) {
      const view = machine.inspect(id)
      if (view.outcome || view.status === 'idle') break
      assert.ok(Date.now() - started < limits.timeout, 'Live task must settle within its finite allowance')
      await delay(100, undefined, {signal: context.signal})
    }
    const calls = machine.executions.flatMap(view => view.calls)
    const modelCalls = calls.filter(call => connections.includes(call.target?.id ?? ''))
    const answers = modelCalls.flatMap(call => {
      const result = call.outcome?.content as any
      const text = result?.text ?? result?.continuation?.content
      return typeof text === 'string' && text.trim() ? [{id: call.id, text, status: result.status}] : []
    })
    const attached = answers.some(answer => messageContent(answer.text, false).parts.some(part => JSON.stringify(part).includes(media)))
      || calls.some(call => call.target?.id === 'machine.ui.publish' && call.outcome?.status === 'completed' && JSON.stringify(call.args).includes(media))
    const waitOnly = requests.filter(item => protocol.some(call => call.method === 'tools/call' && call.start < item.start && item.start < call.end))
    const technical = answers.filter(item => /(?:жд[уыё]|ожида|загру|чита|получ|открыва|ищу|найду|loading|waiting)[^.\n]{0,70}(?:схем|schema|инструмент|операци)|(?:схем|schema)[^.\n]{0,70}(?:чита|жд|загру|прид|прий|loading|waiting)/i.test(item.text))
    const useful = protocol.find(item => item.method === 'tools/call')
    const generation = protocol.find(item => item.name === 'generate_video' && !item.args?.params?.get_cost)
    const result = {preflight, nested, request, started, ready, finished: Date.now(), submitted, statusReads,
      attached, modelRequests: requests.length, answers, technical, waitOnly: waitOnly.length, unexpected,
      firstOperationMs: useful ? useful.start - started : null, generationMs: generation ? generation.start - started : null,
      provider: 'controlled HTTP MCP with original public Higgsfield schemas', model: modelDefaults.generation.request,
      passed: submitted === 1 && statusReads >= 3 && attached && technical.length === 0 && waitOnly.length === 0 && unexpected.length === 0 && answers.length <= 4}
    await context.evidence.json('result', result)
    await context.evidence.json('calls', calls)
  },
  graders: [{id: 'live-path', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result')
    return {status: result.passed ? 'pass' : 'fail', explanation: result.preflight ? 'Owner/schema setup only; no inference.'
      : 'Live model must submit once, observe the same delayed job, attach its URL, avoid schema-wait prose and receipt-only inference. Controlled provider; no real media generation or artistic-quality claim.',
    evidence: ['result', 'startup', 'protocol', 'model-requests', 'usage', 'history.bundle']}
  }}],
})
