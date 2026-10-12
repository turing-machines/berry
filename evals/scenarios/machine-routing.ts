import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse, stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {models, describeModels} from '../../composition/models.ts'
import {compose} from '../../composition/compose.ts'
import {Communication, communicationNames} from '../../composition/communication.ts'
import {contextTool} from '../../composition/context.ts'
import {machineTool} from '../../composition/machine-description.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {buildComposition} from '../../native/build.ts'
import {loadComposition} from '../../composition/native.ts'
import {importBundle, exportBundle} from '../../machine/memory/bundle.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {packageBundle} from '../../machine/package.ts'
import {describeWork} from '../../machine/agents.ts'
import type {Machine} from '../../machine/machine.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {BoundComposition} from '../../machine/installations.ts'
import {assertSemanticDelivery} from '../fixtures/semantic-delivery.ts'

// The assistant body, semantic selector and transport policy are shipped code.
// Only its offered tools/model are narrowed for this matrix. Recipient programs
// are deterministic public test agents: their receipts grade actual delivery,
// independently of the model's claims. Native harnesses have a separate witness.
export default scenario({id: 'machine-routing', version: '2', boundary: 'api', modelMode: 'live',
  timeoutMs: 1800000, evidenceBytes: 268435456,
  description: 'Real generation connections and Jev route through the shipped assistant policy using selected public agents and common retained machine work.',
  async run(context) {
    const providers = [new OpenRouterComponent(), new AnthropicComponent()]
    const inventory = describeModels(providers).models
    await context.evidence.json('catalog', inventory)
    const selected = context.input.connections
    if (selected !== undefined && (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length
      || selected.some(id => typeof id !== 'string' || !inventory.some(d => d.connection === id && d.operation === 'generation')))) throw new Error('Select distinct catalog generation connections')
    const connections = inventory.filter(d => d.operation === 'generation' && (!selected || (selected as string[]).includes(d.connection)))
    const results: Json[] = []
    context.collect('results', async () => {await context.evidence.json('results', {results,
      scope: 'Generation/Tool routing compatibility, not recipient task quality or media generation. Media descriptors are inventoried only.'})})
    const original = await readFile('bundles/assistant/main.md', 'utf8')
    const [, front, body] = original.split(/^---\s*$/m)
    const routing = await Promise.all(['route', 'choice', 'messaging', 'operations'].map(async name => ({path: name + '.md', content: await readFile('bundles/assistant/' + name + '.md', 'utf8')})))
    for (const descriptor of connections) {
      context.signal.throwIfAborted()
      if (descriptor.operation !== 'generation') continue
      const key = descriptor.provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENROUTER_API_KEY
      if (!key || !process.env.OPENROUTER_API_KEY) {results.push({connection: descriptor.connection, status: 'unavailable', reason: 'Required provider credential absent'}); continue}
      const clock = new SystemClock(), code = new JavaScript()
      let machine: Machine | undefined, communication: Communication | undefined, native: BoundComposition, running: Promise<unknown> | undefined
      let requests = 0, attempts = 0, requestAllowanceExceeded = false
      const exchanges: Json[] = [], checks: Json[] = []
      const catalog = models(providers, {openrouter: process.env.OPENROUTER_API_KEY, ...(process.env.ANTHROPIC_API_KEY ? {anthropic: process.env.ANTHROPIC_API_KEY} : {})}, async (url, init) => {
        if (++attempts > 24) {requestAllowanceExceeded = true; throw new Error('Connection provider allowance exhausted; do not repeat uncertain work')}
        requests++
        const request = JSON.parse(String(init?.body))
        const response = await fetch(url, init)
        exchanges.push({at: Date.now(), status: response.status, model: request.model ?? null,
          temperature: request.temperature ?? null, maxOutputTokens: request.max_tokens ?? request.max_output_tokens ?? null,
          effort: request.reasoning_effort ?? request.reasoning?.effort ?? null})
        return response
      }, [descriptor.connection, modelDefaults.classification], undefined, [descriptor.connection, modelDefaults.classification])
      const peer = (id: string, description: string): Extract<Binding, {step: unknown}> => ({id, version: '1', definition: {name: id, description},
        port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 16}},
        step: ({input, state, messages}) => {
          const accepted = state === null ? [input ?? null] : [...state as Json[], ...messages.map(m => m.content)]
          const request = String(accepted.at(-1)!)
          const plan = request.includes('weekly calorie')
            ? 'Updated the food diary plan: add a weekly chart with one bar per day, total calories for the week, and navigation between weeks. It uses the existing dated meal entries; the meeting organizer plan stays unchanged.'
            : request.includes('meeting organizer')
              ? 'Meeting organizer plan: create and edit meetings with title, date, time, participants and agenda; show upcoming meetings in a calendar and list; support reminders and cancellation. Store meetings and participants. Deliver scheduling first, reminders second, then test time zones, overlapping meetings and edits.'
              : 'Food diary plan: add dated meals with food names, quantities and calories; edit or delete entries; show the daily calorie total and meal history. Store meals and their food items. Deliver the meal log first, totals second, then test additions, edits and date boundaries.'
          return {state: accepted, consume: [], calls: [], consumeMessages: messages.map(m => m.id),
            updates: [{kind: 'message', content: {type: 'response.completed', response: {content: plan}}}], wait: true}
        }})
      const peers = [peer('atlas', 'Plan application projects and revise their plans'), peer('lyra', 'Translate text into other languages'), peer('iris', 'Create and revise original visual music films')]
      const grants = [...communicationNames, "machine.context.read", "machine.catalog.read", descriptor.connection, modelDefaults.classification, ...peers.map(p => p.id), 'route_request', 'route_choice']
      const policy = parse(front!)
      policy.model = {select: {operation: 'generation', interaction: descriptor.interaction}, max_output_tokens: 8192,
        ...(descriptor.settings.properties?.effort?.enum?.includes('low') ? {effort: 'low'} : {})}
      policy.tools = ["machine.catalog.read", 'route_request', "machine.execution.list", "machine.execution.inspect", "machine.execution.subscribe", "machine.execution.unsubscribe"]
      const bytes = buildComposition([{path: 'main.md', content: '---\n' + stringify(policy) + '---\n' + body}, ...routing], 'assistant', [], grants)
      await context.evidence.save('subjects/' + descriptor.connection, bytes, 'application/json')
      const graph = importBundle(bytes), memory = new Memory()
      const declared = packageBundle(exportBundle(memory, memory.put({fixture: 'routing-receipts-v1'})), {name: 'eval/routing-receipts', version: '1'},
        Object.fromEntries(peers.map(p => [p.id, {entry: p.id, title: p.id, description: p.definition!.description}])))
      const limits = {calls: 96, steps: 384, concurrency: 2, deadline: Date.now() + 180000}
      try {
        machine = await compose(join(context.directory, descriptor.connection + '.sqlite'), owner => {
          communication = new Communication(owner, clock, grants)
          const contextReader = contextTool({atCall: id => owner.queries.atCall(id), value: ref => owner.value(ref), describeState: view => owner.describeState(view)})
          const metadata = machineTool(owner, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
            components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()})
          native = loadComposition(ref => graph.memory.get(ref), graph.root, catalog, [...communication.bindings, contextReader, metadata], grants, code, false)
          return [...native.bindings, ...peers]
        }, 2, {log: context.log, load: () => ({bindings: peers, exports: peers.map(p => ({name: p.id, target: p.id, permissions: [], conversation: true}))})})
        const prepared = await machine.prepare(declared, [])
        await machine.selectInstallation('user-agents', 0, prepared)
        await communication!.observations.open()
        const entry = native!.exports[0]!
        const id = await machine.start(entry.target, undefined, entry.permissions, limits)
        running = machine.run(id).catch(() => {})
        const send = async (name: string, content: string, expected: 'start' | 'continue' | 'clarify') => {
          const before = new Set(machine!.executions.flatMap(v => v.calls.map(c => c.id)))
          const cursor = machine!.inspect(id).ports[id]!.records.length
          await machine!.send(id, {id: name, content})
          for (;;) {
            context.signal.throwIfAborted()
            const view = machine!.inspect(id)
            assert.equal(view.outcome, null, 'Assistant terminated before returning to input')
            assert.ok(Date.now() < limits.deadline, 'Connection deadline reached; original turn will not be replayed')
            const added = machine!.executions.flatMap(v => v.calls).filter(c => !before.has(c.id))
            if (view.waitingInput && added.some(c => c.target?.id === descriptor.connection && c.outcome)) {
              const deliveries = added.filter(c => ["machine.execution.start", "machine.execution.send"].includes(c.target?.definition.name ?? '')
                && c.outcome?.status === 'completed')
              assert.equal(deliveries.length, expected === 'clarify' ? 0 : 1, 'Exactly the requested delivery; clarification sends no work')
              if (expected !== 'clarify') {
                const call = deliveries[0]!, args = await machine!.value(call.args!) as {input?: Json; content?: Json}
                assert.equal(call.target!.definition.name, expected === 'start' ? "machine.execution.start" : "machine.execution.send")
                const route = added.find(c => c.target?.definition.name === 'route_request' && c.outcome?.status === 'completed')!
                const handoff = await machine!.value(route.args!) as {message: string}
                assertSemanticDelivery(args[expected === 'start' ? 'input' : 'content'], handoff.message, content)
              }
              let page = await machine!.read(id, cursor, 128)
              const records = [...page.records]
              while (page.more) {page = await machine!.read(id, page.cursor, 128); records.push(...page.records)}
              const messages = records.filter(r => r.direction === 'output'
                && (r.content as {type?: string})?.type === 'response.completed')
              assert.ok(messages.length, 'The assistant must answer this input')
              if (expected === 'clarify') assert.match(JSON.stringify(messages), /which|clarif|specify|уточн|како[йем]/i,
                'Ask for the missing project instead of claiming an undelivered change')
              checks.push({name, request: content, deliveries: deliveries.map(c => c.outcome!), messages,
                routingCalls: added.filter(c => c.target?.definition.name === 'route_request').map(c => c.outcome),
                refusedCalls: added.filter(c => c.outcome?.status === 'failed').length,
                generations: added.filter(c => c.target?.id === descriptor.connection).length})
              break
            }
            await delay(50, undefined, {signal: context.signal})
          }
        }
        await send('new-diary', 'Plan a food diary application project.', 'start')
        await send('new-meetings', 'Plan a separate meeting organizer application project.', 'start')
        await send('revise-diary', 'In the food diary plan, add a weekly calorie chart.', 'continue')
        await send('ambiguous', 'Change the colors in one of those two application projects.', 'clarify')
        const work = await describeWork(machine, {caller: machine.inspect(id), grants: entry.permissions})
        const delivered = machine.queries.list({target: 'atlas', roots: true}).items
        assert.equal(delivered.length, 2)
        const states = await Promise.all(delivered.map(v => machine!.value(v.state!)))
        assert.deepEqual(states.find(v => JSON.stringify(v).includes('food diary')), ['Plan a food diary application project.', 'In the food diary plan, add a weekly calorie chart.'])
        assert.deepEqual(states.find(v => JSON.stringify(v).includes('meeting organizer')), ['Plan a separate meeting organizer application project.'])
        assert.equal(machine.queries.list({target: 'lyra'}).items.length, 0)
        assert.equal(machine.queries.list({target: 'iris'}).items.length, 0)
        assert.ok(work.items.some(v => v.request?.preview.includes('food diary') && v.recent.some(m => m.preview.includes('weekly calorie'))))
        await context.evidence.json('cases/' + descriptor.connection, {checks, states, work, exchanges})
        results.push({connection: descriptor.connection, status: 'passed', requests, cases: checks.length})
      } catch (error) {
        // Provider errors are retained by Control; do not copy opaque SDK text or
        // attempt another turn after an unknown external effect.
        results.push({connection: descriptor.connection, status: 'failed', requests, requestAllowanceExceeded,
          reason: requestAllowanceExceeded ? 'Model turn did not finish within the 24-request connection allowance'
            : error instanceof assert.AssertionError ? error.message.split('\n')[0]! : 'Inspect retained execution evidence'})
        await context.evidence.json('cases/' + descriptor.connection, {checks, exchanges,
          error: error instanceof Error ? {name: error.name, message: error.message} : String(error)})
      } finally {
        if (machine) {
          await context.evidence.json('executions/' + descriptor.connection, machine.executions)
          await context.evidence.save('history/' + descriptor.connection, await machine.export(), 'application/json')
        }
        await communication?.observations.close(); await machine?.close(); await running; await code.close()
        await writeFile(join(context.directory, 'progress.json'), JSON.stringify(results, null, 2))
      }
    }
  },
  graders: [{id: 'observed-routing', version: '1', required: true, async assess(evidence) {
    const {results} = await evidence.json<{results: {status: string}[]}>('results')
    return {status: results.length && results.every(r => r.status === 'passed') ? 'pass' : 'fail',
      explanation: 'Every requested text connection must route new, continued and ambiguous work through the shipped policy and exact public receipts. Unavailable providers remain unqualified.', evidence: ['results', 'catalog'], metrics: {connections: results.length}}
  }}],
})
