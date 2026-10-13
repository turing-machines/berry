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
import {higgsfieldJobs} from '../../components/higgsfield/jobs.ts'
import {HiggsfieldComponent} from '../../components/higgsfield/component.ts'
import {MCPComponent} from '../../components/mcp/component.ts'
import {MCPConnections} from '../../components/mcp/connections.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents} from '../../machine/agents.ts'
import {Usage} from '../../machine/usage.ts'
import {buildComposition} from '../../native/build.ts'
import type {CompositionLoader} from '../../machine/installations.ts'
import type {Binding} from '../../machine/control/step.ts'
import {messageContent} from '../../clients/app/src/message-content.ts'
import {readContent} from '../../machine/ports/content.ts'

// Real model choices and the shipped native composition. Only the external
// media supplier is controlled, using captured public provider contracts.
// The supplier counts protocol requests independently of the model/History.
export default scenario({id: 'mcp-model-live', version: '5', boundary: 'api', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'Live configured model uses warmed MCP schemas, observes one delayed job, publishes its result and inherits workflow grants without receipt-only inference.',
  async run(context) {
    const preflight = context.input.preflight === true, nested = context.input.nested === true, tasks = context.input.protocol === 'tasks'
    const budget = String(context.input.budgetUSD)
    assert.ok(Number(budget) > 0 && Number(budget) <= 2, 'Finite live allowance up to USD 2')
    assert.ok(preflight || process.env.OPENROUTER_API_KEY)
    const fixture = JSON.parse(readFileSync('evals/fixtures/higgsfield-mcp-catalog.json', 'utf8'))
    fixture.tools = tasks ? [{name: 'render_video', description: 'Create one short video from a prompt and return the completed video. The host owns task observation.',
      inputSchema: {type: 'object', properties: {prompt: {type: 'string'}, duration: {type: 'integer', minimum: 1, maximum: 10}}, required: ['prompt'], additionalProperties: false},
      execution: {taskSupport: 'required'}}] : JSON.parse(readFileSync('evals/fixtures/higgsfield-mcp-tools.json', 'utf8')).tools
    const supplier = tasks ? 'evaluation-mcp' : 'higgsfield', supplierTool = supplier + '.mcp'
    const job = randomUUID(), media = 'https://example.invalid/' + job + '.mp4'
    const original = (value: unknown) => JSON.parse(JSON.stringify(value)
      .replaceAll('00000000-0000-4000-8000-000000000001', job).replaceAll('https://example.invalid/evaluation.mp4', media))
    const protocol: any[] = [], requests: any[] = [], unexpected: string[] = []
    let statusReads = 0, submitted = 0, submittedModel = 'seedance_2_5'
    const receipt = {taskId: job, status: 'working', ttl: 600000, pollInterval: 1000, createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString()}
    const server = createServer((request, response) => {
      if (request.method !== 'POST') {response.writeHead(405).end(); return}
      let body = ''; request.on('data', chunk => {body += chunk})
      request.on('end', () => {void (async () => {
        const message = JSON.parse(body)
        if (message.id === undefined) {response.writeHead(202).end(); return}
        const event = {method: message.method, name: message.params?.name, args: message.params?.arguments, start: Date.now(), end: 0}
        protocol.push(event)
        if (message.method === 'server/discover') {event.end = Date.now(); response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'Negotiated 2025 peer'}})); return}
        let result: any
        if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}, ...(tasks ? {tasks: {requests: {tools: {call: {}}}}} : {})}, serverInfo: {name: supplier + '-evaluation', version: '1'}}
        else if (message.method === 'tools/list') result = {tools: fixture.tools}
        else if (tasks && message.method === 'tasks/get') {
          assert.equal(message.params.taskId, job)
          await delay(8000, undefined, {signal: context.signal})
          result = {...receipt, status: ++statusReads < 3 ? 'working' : 'completed'}
        } else if (tasks && message.method === 'tasks/result') {
          assert.equal(message.params.taskId, job)
          result = {content: [{type: 'text', text: 'The requested video is complete.'},
            {type: 'resource_link', uri: media, name: 'result.mp4', mimeType: 'video/mp4'}]}
        }
        else if (message.method === 'tools/call') {
          const name = message.params.name
          if (tasks && name === 'render_video') {assert.deepEqual(message.params.task, {}); submitted++; result = {task: receipt}}
          else if (name === 'models_explore') {await delay(2500, undefined, {signal: context.signal}); result = fixture.models}
          else if (name === 'get_preferences') {await delay(250, undefined, {signal: context.signal}); result = fixture.preferences}
          else if (name === 'generate_video') {
            const raw = message.params.arguments.params
            const params = typeof raw === 'string' ? JSON.parse(raw) : raw
            if (params?.get_cost) result = {content: [{type: 'text', text: 'Estimated cost: 5 credits'}]}
            else {
              submitted++; result = original(fixture.submitted)
              const accepted = result.structuredContent.results[0]
              result.content[0].text = result.content[0].text.replace(accepted.params.prompt, params.prompt)
              accepted.model = params.model; submittedModel = params.model
              accepted.params = {...params}
            }
          } else if (name === 'job_status') {
            assert.equal(message.params.arguments.jobId, job, 'Observe only the original job')
            await delay(8000, undefined, {signal: context.signal})
            result = original(fixture.statuses[Math.min(statusReads++, 2)])
          } else if (name === 'jobs_wait') {
            const args = message.params.arguments
            assert.equal(args.jobs.length, 1)
            assert.equal(args.jobs[0].job_id, job)
            await delay(8000, undefined, {signal: context.signal})
            const complete = ++statusReads >= 10
            const value = {jobs: [{...args.jobs[0], model: submittedModel, status: complete ? 'completed' : 'in_progress', type: 'video',
              ...(complete ? {result_url: media} : {})}], summary: {total: 1, completed: Number(complete), failed: 0, active: Number(!complete), errors: 0},
              all_terminal: complete, poll_after_seconds: 0}
            result = {structuredContent: value, content: [{type: 'text', text: JSON.stringify(value)}]}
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
    const permissions = [...external, ...connections, supplierTool]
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
      mcp = new MCPConnections({component: supplier}, {servers: [{id: supplier, transport: 'http', url, tools: fixture.tools.map((tool: any) => tool.name)}]},
        undefined, {version: 'credential-free', use: async () => {throw new Error('No provider credential in controlled peer')}}, fetch,
        new ComponentAccess(machine, clock, supplier), undefined, {[supplier]: tasks ? [] : ['models_explore', 'get_preferences', 'job_status', 'jobs_wait']})
      await mcp.open()
      ui = new UIHost(machine, clock, [jsonRenderer, htmlRenderer])
      communication = new Communication(machine, clock, permissions)
      const actual: Binding[] = [...catalog.bindings, ...ui.bindings, ...communication.bindings, ...instanceTools(machine), (tasks ? mcp.scope(supplierTool, [supplier]) : higgsfieldJobs(mcp.scope(supplierTool, [supplier]), clock)),
        contextTool({atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)}),
        machineTool(machine, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
          components: async () => [{id: supplier, version: 1, selection: {package: tasks ? MCPComponent.package : HiggsfieldComponent.package, enabled: true, dependencies: {},
            configuration: {authorization: 'evaluation', tools: fixture.tools.map((tool: any) => tool.name)}}}],
          observations: () => [{id: supplier, revision: '2', appliedVersion: 1, status: 'ready', capabilities: [supplierTool]}],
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
    if (preflight) {
      const binding = tasks ? mcp.scope(supplierTool, [supplier]) : higgsfieldJobs(mcp.scope(supplierTool, [supplier]), clock)
      assert.ok('tool' in binding)
      const invoke = async (name: string, args: any, index = 0) => {
        const entry = binding.tool.catalog!.list().find(entry => entry.name === supplier + '/' + name)!
        assert.ok(entry)
        const result = await binding.tool.catalog!.resolve(entry.selection, entry.definition)!.execute(args,
          {id: 'fixture-preflight-' + name + '-' + index, signal: context.signal})
        assert.equal(result.isError, false, JSON.stringify(result))
        return result
      }
      if (tasks) await invoke('render_video', {prompt: 'A test scene', duration: 5})
      else {
        await invoke('get_preferences', {})
        await invoke('models_explore', {action: 'get', model_id: 'seedance_2_5', type: 'video'})
        await invoke('generate_video', {params: {model: 'seedance_2_5', prompt: 'A test scene', duration: 5}})
      }
      assert.deepEqual(unexpected, [])
      assert.equal(submitted, 1); assert.equal(statusReads, tasks ? 3 : 10)
      await context.evidence.json('result', {preflight, passed: true, submitted, statusReads, modelRequests: 0}); return
    }
    const request = String(context.input.request ?? 'Make a test video.')
    let id: string
    if (nested) {
      const environment = await buildFile('bundles/environment/package.yaml', ['machine.catalog.read', 'machine.ui.publish'])
      const sources = [
        {path: 'main.md', content: '---\nname: main\ndescription: Provider-neutral workflow\nlanguage: javascript\nport: {input: false, output: true, limits: {messages: 64, bytes: 1048576, pending: 16}}\ntools: [{worker: {output: true}}]\n---\nexport default (input, tools) => tools.worker(input)'},
        {path: 'worker.md', content: '---\nname: worker\ndescription: Complete a delegated media request with the available provider\nmodel: {select: {operation: generation}}\nport: {input: false, output: true, limits: {messages: 64, bytes: 1048576, pending: 16}}\ntools: [machine.catalog.read, machine.ui.publish]\n---\nComplete the requested task using the available machine resources.\n\n{{machine_environment}}'},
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
      assert.deepEqual(unexpected, [], 'Stop on a controlled supplier or unrelated Tool fixture error before further model work')
      const view = machine.inspect(id)
      if (view.outcome || view.status === 'idle') break
      assert.ok(Date.now() - started < limits.timeout, 'Live task must settle within its finite allowance')
      await delay(100, undefined, {signal: context.signal})
    }
    const calls = (await Promise.all(machine.executions.map(view => machine.details(view.id)))).flatMap(view => view.calls)
    const modelCalls = calls.filter(call => connections.includes(call.target?.id ?? ''))
    const answers = modelCalls.flatMap(call => {
      const result = call.outcome?.content as any
      const text = result?.text ?? result?.continuation?.content
      return typeof text === 'string' && text.trim() ? [{id: call.id, text, status: result.status}] : []
    })
    const rootPorts = machine.inspect(id).ports[id]?.records ?? []
    const attachmentRecords = [], publicAnswers: {id: string; text: string; status: string}[] = []
    for (const record of rootPorts) {
      const value = await machine.value(record.content) as any
      if (value?.type === 'response.completed' && typeof value.response?.content === 'string')
        publicAnswers.push({id: value.response.id, text: value.response.content, status: answers.find(answer => answer.id === value.response.id)?.status ?? 'published'})
      const content = readContent(value)
      if (content?.parts.some(part => 'url' in part && part.url === media)) attachmentRecords.push(record)
    }
    const attached = attachmentRecords.length > 0 || answers.some(answer => messageContent(answer.text, false).parts.some(part => JSON.stringify(part).includes(media)))
      || calls.some(call => call.target?.id === 'machine.ui.publish' && call.outcome?.status === 'completed' && JSON.stringify(call.args).includes(media))

    const technical = answers.filter(item => /(?:жд[уыё]|ожида|загру|чита|получ|открыва|ищу|найду|loading|waiting)[^.\n]{0,70}(?:схем|schema|инструмент|операци)|(?:схем|schema)[^.\n]{0,70}(?:чита|жд|загру|прид|прий|loading|waiting)/i.test(item.text))
    const useful = protocol.find(item => item.method === 'tools/call')
    const generation = protocol.find(item => (item.name === 'generate_video' || item.name === 'render_video') && !item.args?.params?.get_cost)
    const terminal = protocol.filter(item => item.method === 'tasks/result' || item.name === 'jobs_wait').at(-1)
    const waitOnly = requests.filter(item => generation && terminal && item.start > generation.start && item.start < terminal.end)
    const modelPolling = calls.filter(call => call.target?.id === supplierTool && call.target.definition.name === 'jobs_wait').length
    const observations = protocol.filter(item => ['models_explore', 'get_preferences'].includes(item.name))
    const duplicateObservations = observations.length - new Set(observations.map(item => JSON.stringify([item.name, item.args]))).size
    const discoveryCalls = calls.filter(call => ['load_tool', 'machine.catalog.read'].includes(call.target?.definition.name ?? '')).length
    const progressAnswers = answers.filter(answer => answer.status === 'tool_calls').length
    const publicProgress = publicAnswers.filter(answer => answer.status === 'tool_calls').length
    const leakedDecisionStreams = modelCalls.filter(call => (call.outcome?.content as any)?.status === 'tool_calls' && call.output).length
    const duplicateAttachments = attachmentRecords.length + answers.filter(answer => messageContent(answer.text, false).parts.some(part => JSON.stringify(part).includes(media))).length > 1
    const result = {preflight, nested, tasks, request, started, ready, finished: Date.now(), submitted, statusReads, attachmentRecords, duplicateObservations, discoveryCalls, progressAnswers, publicProgress, publicAnswers, leakedDecisionStreams, duplicateAttachments, modelPolling,
      attached, modelRequests: requests.length, answers, technical, waitOnly: waitOnly.length, unexpected,
      firstOperationMs: useful ? useful.start - started : null, generationMs: generation ? generation.start - started : null,
      provider: tasks ? 'unrelated MCP Tasks peer' : 'controlled HTTP MCP with the full retained public Higgsfield tool selection', model: modelDefaults.generation.request,
      passed: submitted === 1 && statusReads >= (tasks ? 3 : 10) && modelPolling === 0 && attached && duplicateObservations === 0 && waitOnly.length === 0 && unexpected.length === 0
        && discoveryCalls === 0 && publicProgress === 0 && leakedDecisionStreams === 0 && publicAnswers.length === 1 && !duplicateAttachments && requests.length <= (tasks ? 3 : 5)}
    await context.evidence.json('result', result)
    await context.evidence.json('calls', calls)
  },
  graders: [{id: 'live-path', version: '5', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result')
    if (result.preflight) return {status: result.passed ? 'pass' : 'fail', explanation: 'Owner/schema setup only; no inference.', evidence: ['result']}
    const calls = await evidence.json<any[]>('calls')
    const discoveryCalls = calls.filter(call => ['load_tool', 'machine.catalog.read'].includes(call.target?.definition.name ?? '')).length
    const progressAnswers = result.publicAnswers?.filter((answer: any) => answer.status === 'tool_calls').length
    const duplicateAttachments = result.attachmentRecords.length + result.answers.filter((answer: any) => messageContent(answer.text, false).parts.some(part => 'url' in part && /example\.invalid\/.+\.mp4$/.test(part.url))).length > 1
    const passed = result.submitted === 1 && result.statusReads >= (result.tasks ? 3 : 10) && result.modelPolling === 0 && result.attached && result.duplicateObservations === 0
      && result.waitOnly === 0 && result.unexpected.length === 0 && discoveryCalls === 0 && progressAnswers === 0
      && result.leakedDecisionStreams === 0 && result.publicAnswers?.length === 1 && !duplicateAttachments && result.modelRequests <= (result.tasks ? 3 : 5)
    return {status: passed ? 'pass' : 'fail', explanation:
      `One effect and attachment, no duplicate metadata, discovery or receipt-only inference. One public final answer, no decision prose or streams forwarded; original model text remains evidence. Observed discovery=${discoveryCalls}, publicProgress=${progressAnswers}, requests=${result.modelRequests}, duplicateAttachments=${duplicateAttachments}. Controlled media provider; no artistic-quality claim.`,
    evidence: ['result', 'startup', 'protocol', 'model-requests', 'usage', 'history.bundle']}
  }}],
})
