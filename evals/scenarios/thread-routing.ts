import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {agents, conversations, type Expected} from '../fixtures/thread-routing.ts'
import {compose} from '../../composition/compose.ts'
import {Host} from '../../composition/host.ts'
import {composeRoutines} from '../../composition/native.ts'
import {models, describeModels} from '../../composition/models.ts'
import {Communication, communicationNames} from '../../composition/communication.ts'
import {machineTool} from '../../composition/machine-description.ts'
import {sessionTools} from '../../composition/session.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Usage} from '../../machine/usage.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {packageBundle} from '../../machine/package.ts'
import {finiteReserve} from '../../machine/models/cost.ts'
import {retainFile} from '../../machine/files.ts'
import {parseRoutine} from '../../native/parse.ts'
import {hostAgentLoader} from '../../tests/fixtures/host-agent.ts'
import {ControlledGeneration} from '../../tests/fixtures/model-resource.ts'
import type {GenerationInput, GenerationResult} from '../../machine/models/generation.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'

const descriptor: GenerationDescriptor = {version: '1', provider: 'controlled', connection: 'thread-caller', id: 'thread-caller', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', context_length: 100000, max_output_tokens: 1000,
  tools: true, structured_output: true, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 1000}, pricing: [
    {quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '0'},
    {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '0'}],
  source: 'Deterministic evaluation caller; NOT an Assistant quality measurement', observed_at: '2026-10-17'}
const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: {prompt_tokens: 0, completion_tokens: 0}, metadata: null})
const text = (value: Json | undefined): string => typeof value === 'string' ? value
  : Array.isArray((value as {parts?: unknown} | null)?.parts) ? (value as {parts: {text?: string}[]}).parts.filter(part => typeof part.text === 'string').map(part => part.text).join('\n') : ''
const turns = conversations.flatMap(conversation => conversation.turns.map(turn => ({conversation: conversation.name, turn})))

type Observed = 'here' | 'ambiguous' | {new: string; thread: string} | {thread: string; key: string | null} | {failed: string}
type Case = {id: string; conversation: string; say: string; expected: Expected; observed: Observed; delivered: string | null;
  attached: boolean | null; passed: boolean; classifierCalls: number; elapsedMs: number}

export default scenario({id: 'thread-routing', version: '3', boundary: 'api', modelMode: 'live', timeoutMs: 1200000, evidenceBytes: 67108864,
  description: 'Fifty-one routing decisions in seven conversations through the shipped thread router and the live classifier: answers here, new threads with nine agents, follow-ups, answers to a thread\'s question, a thread that is still working, work taken back from a thread, attachments, confirmations, ambiguity and more threads than one comparison holds. Caller and agents are controlled; this grades routing, not the answers.',
  async run(context) {
    assert.ok(process.env.OPENROUTER_API_KEY, 'Explicit provider credential required')
    assert.equal(turns.length, 51, 'The fixture holds fifty-one routing decisions')
    const budget = String(context.input.budgetUSD ?? '0.05')
    assert.ok(Number(budget) > 0 && Number(budget) <= 0.1)
    const clock = new SystemClock(), code = new JavaScript(), requests: Json[] = [], cases: Case[] = []
    const grants = [...communicationNames, 'machine.catalog.read', 'machine.session.read', 'machine.session.state.read', 'machine.session.state.write', 'thread-caller', modelDefaults.classification, 'route', 'route_choice', 'agent_choice']
    let communication!: Communication, usage!: Usage, permissions: readonly string[] = []
    const provider = new OpenRouterComponent(), capacity = finiteReserve(describeModels([provider], [modelDefaults.classification]).models[0]!)!
    assert.ok(capacity && Number(capacity.usd) <= Number(budget), 'Worst-case classifier exposure must fit the explicit allowance')
    let monetaryRequests = 0
    // The caller answers a turn it handles with the fixture's answer, so that
    // later turns see a real exchange; it acknowledges whatever a thread reports.
    const driver = new ControlledGeneration(descriptor, {definition: {name: 'generate', description: 'Controlled caller'}, prepare: input => input,
      async execute(args) {
        const messages = (args as GenerationInput).messages ?? []
        const said = messages.map(message => text(message.content)).filter(Boolean)
        const turn = [...turns].reverse().find(item => item.turn.answer && said.some(value => value === item.turn.say))
        return {isError: false, content: answer(turn?.turn.answer ?? 'Noted.')}
      }})
    // An agent answers a new thread with the fixture's reply, or keeps working
    // when the reply is null; later messages to it are answered "Updated."
    const replyTo = (content: Json) => turns.find(item => typeof item.turn.expect === 'object' && 'new' in item.turn.expect
      && text(content).startsWith(item.turn.say))?.turn.reply
    const workers: Binding[] = agents.map(agent => ({id: agent.name, version: '1', definition: {name: agent.name, description: agent.description},
      port: {input: true, output: true, limits: {messages: 128, bytes: 4194304, pending: 32}}, resume: ({state}) => state,
      step: ({state, messages}) => {
        const saved = (state ?? {received: [], held: false}) as {received: Json[]; held: boolean}
        const received = [...saved.received, ...messages.map(message => message.content)]
        const first = !saved.received.length && messages.length > 0
        // The person's message follows the exchange it came from, in one delivery.
        const reply = first ? messages.map(message => replyTo(message.content)).find(value => value !== undefined) : undefined
        const held = saved.held || first && reply === null
        return {state: {received, held} as unknown as Json, consume: [], calls: [], consumeMessages: messages.map(message => message.id), wait: true,
          updates: held || !messages.length ? [] : [{kind: 'message' as const, content: {type: 'response.completed',
            response: {id: agent.name + '-' + received.length, content: first ? reply ?? 'Done.' : 'Updated.'}}}]}
      }}))
    const machine = await compose(join(context.directory, 'machine.sqlite'), machine => {
      usage = new Usage(machine.state!, machine.revision, budget, context.log)
      const catalog = models([provider], {openrouter: process.env.OPENROUTER_API_KEY!}, async (url, init) => {
        const used = await usage.read() as {budget_estimate_usd: string}
        assert.ok(Number(used.budget_estimate_usd) + Number(capacity.usd) <= Number(budget), 'Leave room for one uncertain classifier attempt')
        assert.ok(++monetaryRequests <= 400, 'Finite classifier request count')
        const at = Date.now(), response = await fetch(url, init)
        requests.push({at, elapsedMs: Date.now() - at, status: response.status})
        return response
      }, [modelDefaults.classification, 'thread-caller'], usage, [modelDefaults.classification, 'thread-caller'], [driver])
      communication = new Communication(machine, clock, grants)
      const tools = [...communication.bindings, ...sessionTools(machine),
        machineTool(machine, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
          components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()})]
      const caller = parseRoutine('---\nname: thread_caller\ndescription: Controlled evaluation caller\nconversation: true\nroute:\n  routine: route\nmodel:\n  select:\n    operation: generation\nport:\n  input: true\n  output: true\n  limits: {messages: 512, bytes: 4194304, pending: 32}\n---\nAnswer briefly.')
      const native = composeRoutines([caller, ...['route', 'route_choice', 'agent_choice'].map(name =>
        parseRoutine(readFileSync('bundles/threads/' + name + '.md', 'utf8')))], catalog, tools, grants, new Map(), false, new Map(), code)
      permissions = native.routines.find(routine => routine.binding.id === 'thread_caller')!.permissions
      return [...catalog.bindings, ...tools, ...workers, ...native.bindings.filter(binding =>
        !catalog.bindings.some(item => item.id === binding.id) && !tools.some(item => item.id === binding.id))]
    }, 16, {log: context.log, clock, load: hostAgentLoader})
    // The host drives the machine's work, as on a person's machine.
    const host = new Host(machine, {token: randomBytes(32).toString('hex'), limits: {calls: 2048, steps: 8192, concurrency: 16, timeout: 1200000}},
      clock, undefined, undefined, undefined, context.log)
    context.defer('owners', async () => {await host.close(); await communication.observations.close(); await machine.close(); await code.close()})
    context.collect('evidence', async () => {
      await context.evidence.json('results', {cases, requests, capacity, caller: 'controlled', agents: 'controlled code', classifier: 'live ' + modelDefaults.classification})
      await context.evidence.json('usage', await usage.read())
      await context.evidence.save('history.bundle', await machine.export(), 'application/json')
    })
    for (const agent of agents) {
      const memory = new Memory(), root = memory.put({name: agent.name, target: agent.name, permissions: [], conversation: true})
      const prepared = await machine.prepare(packageBundle(exportBundle(memory, root), {name: 'evaluation/' + agent.name, version: '1'},
        {[agent.name]: {entry: agent.name, title: agent.title, description: agent.description}}), [])
      await machine.selectInstallation(agent.name, 0, prepared)
    }
    await host.listen()
    await communication.observations.open()
    const wait = async (predicate: () => boolean | Promise<boolean>, message: string) => {
      const end = Math.min(context.deadline, Date.now() + 90000)
      while (!await predicate()) {context.signal.throwIfAborted(); assert.ok(Date.now() < end, message); await delay(25, undefined, {signal: context.signal})}
    }
    const received = async (thread: string) => {
      const view = machine.inspect(machine.queries.latest(thread))
      return view.state === null ? [] : (await machine.value(view.state) as {received: Json[]}).received
    }
    for (const conversation of conversations) {
      const caller = await machine.start('thread_caller', undefined, permissions, {calls: 2048, steps: 8192, concurrency: 16, deadline: context.deadline})
      const keys = new Map<string, string>()
      for (const [index, turn] of conversation.turns.entries()) {
        const id = conversation.name + '-' + (index + 1), at = Date.now(), latest = () => machine.inspect(machine.queries.latest(caller))
        const before = new Set(latest().calls.map(call => call.id)), sent = new Set(requests)
        let content: Json = turn.say
        if (turn.attach) {
          const bytes = Buffer.from(turn.attach.text)
          const file = await retainFile(value => machine.retain(value), (async function* () {yield bytes})(), {mediaType: turn.attach.mediaType, filename: turn.attach.filename})
          content = {parts: [{text: turn.say}, {file: file.file, mediaType: turn.attach.mediaType, filename: turn.attach.filename, bytes: bytes.length}]}
        }
        await machine.send(caller, {id, content})
        const route = () => latest().calls.find(call => !before.has(call.id) && call.target?.definition.name === 'route')
        await wait(() => !!route()?.outcome, id + ': routing must decide')
        const outcome = await machine.outcome(route()!.outcome!)
        const decision = outcome.status === 'completed' ? outcome.content as {route: string; thread?: string; title?: string; notice?: string} : null
        let observed: Observed, delivered: string | null = null, attached: boolean | null = null
        if (!decision) observed = {failed: JSON.stringify(outcome.content).slice(0, 400)}
        else if (decision.route !== 'thread') observed = /several threads/.test(decision.notice ?? '') ? 'ambiguous' : 'here'
        else {
          const thread = decision.thread!, known = [...keys].find(([, value]) => value === thread)?.[0] ?? null
          await wait(async () => (await received(thread)).some(value => text(value).startsWith(turn.say)), id + ': the thread must receive the turn')
          // The exchange the turn came from arrives just before it, from the conversation.
          const values = await received(thread), index = values.findLastIndex(value => text(value).startsWith(turn.say))
          const message = values[index]!, earlier = values[index - 1]
          delivered = [earlier !== undefined && text(earlier).startsWith('Earlier in the conversation') ? text(earlier) : '', text(message)].filter(Boolean).join('\n\n')
          if (turn.attach) attached = JSON.stringify(message).includes(turn.attach.filename) && JSON.stringify(message).includes('"file"')
          if (known) observed = {thread, key: known}
          else {
            const agent = machine.inspect(thread).target.id
            observed = {new: agent, thread}
            if (typeof turn.expect === 'object' && 'new' in turn.expect) keys.set(turn.expect.as, thread)
            else keys.set('unexpected-' + id, thread)
          }
        }
        await wait(() => latest().waitingInput && !latest().calls.some(call => !before.has(call.id) && call.target?.definition.name === 'route' && !call.outcome),
          id + ': the conversation must be free again')
        const expected = turn.expect
        const passed = typeof expected === 'string' ? observed === expected
          : 'new' in expected ? typeof observed === 'object' && 'new' in observed && observed.new === expected.new
          : typeof observed === 'object' && 'key' in observed && observed.key === expected.thread
        const detail = (turn.delivered === undefined || delivered !== null && turn.delivered.test(delivered)) && (turn.attach === undefined || attached === true)
        cases.push({id, conversation: conversation.name, say: turn.say, expected, observed, delivered: delivered?.slice(0, 1200) ?? null, attached,
          passed: passed && detail, classifierCalls: requests.filter(item => !sent.has(item)).length, elapsedMs: Date.now() - at})
        await context.evidence.json('cases/' + id, cases.at(-1)!)
      }
    }
    const accounting = await usage.read() as {pending: number; uncovered: number; budget_estimate_usd: string}
    assert.equal(accounting.pending, 0); assert.equal(accounting.uncovered, 0)
    assert.ok(Number(accounting.budget_estimate_usd) <= Number(budget))
  },
  graders: [{id: 'routing-decisions', version: '2', required: true, async assess(evidence) {
    const value = await evidence.json<{cases: Case[]}>('results')
    const failed = value.cases.filter(item => !item.passed)
    return {status: value.cases.length === turns.length && !failed.length ? 'pass' : 'fail',
      explanation: `${value.cases.length - failed.length}/${value.cases.length} routing decisions matched the routing contract`
        + (failed.length ? '; failed: ' + failed.map(item => `${item.id} (expected ${JSON.stringify(item.expected)}, observed ${JSON.stringify(item.observed)})`).join('; ') : '')
        + '. Controlled caller and agents; live classifier with the shipped router.',
      evidence: ['results', 'usage', 'history.bundle'],
      metrics: {cases: value.cases.length, passed: value.cases.length - failed.length,
        classifierCalls: value.cases.reduce((sum, item) => sum + item.classifierCalls, 0)}}
  }}],
})
