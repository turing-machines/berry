import {compose} from '../../composition/compose.ts'
import {Communication, communicationNames} from '../../composition/communication.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents, agentId} from '../../machine/agents.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {packageBundle} from '../../machine/package.ts'
import type {Binding, CallRequest} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {hostAgentLoader} from './host-agent.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {jsonRenderer} from '../../composition/ui-renderers.ts'
import {descriptor} from '../../adapters/json-render/catalog.ts'

const port = {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 8}}
const response = (id: string, content: Json) => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: `response:${id}`, content}}})
// A thread's card as the Assistant's thread connection presents it: the
// thread's agent, the request and the exact instance, in the installed catalog.
const card = (title: string, request: string, thread: string) => ({format: 'json-render', title, fallback: 'Open this thread.',
  document: {catalogId: descriptor.id, catalogVersion: descriptor.version,
    spec: {root: 'thread', state: {}, elements: {thread: {type: 'ReferenceChip', props: {title, detail: request, reference: {kind: 'instance', id: thread}}}}}}})

type Delegation = Readonly<{request: string; agent: string; title: string}>
// A controlled conversation: it opens with its first words, while its first
// turn works on any boundary given; one request starts a thread with another
// agent and shows the thread's card; it answers anything else itself.
function conversation(id: string, {opening = [], work = [], delegate}: {opening?: readonly string[]; work?: readonly CallRequest[]; delegate?: Delegation}): Binding {
  return {id, version: '1', definition: {name: id, description: `Thread pane conversation ${id}`}, port,
    resume: ({state}) => state,
    step: ({state, messages, results}) => {
      const result = results[0]
      if (state === null) return {state: true, consume: [], calls: [...work], ...(messages.length ? {again: true} : {wait: true}),
        updates: opening.map((content, index) => response(`${id}-opening-${index}`, content))}
      if (result) {
        const content = result.outcome.content
        if (delegate && isObject(content) && typeof content.executionId === 'string') return {state, consume: [result.id],
          calls: [{target: 'machine.ui.publish', output: true, args: card(delegate.title, delegate.request, content.executionId)}],
          updates: [response(result.id, `Started a thread with ${delegate.title}.`)]}
        return {state, consume: [result.id], calls: [], ...(messages.length ? {again: true} : {wait: true}),
          ...(typeof content === 'string' ? {updates: [response(result.id, content)]} : {})}
      }
      const message = messages[0]
      if (!message) return {state, consume: [], calls: [], wait: true}
      if (delegate && message.content === delegate.request) return {state, consume: [], consumeMessages: [message.id],
        calls: [{target: 'machine.execution.start', args: {target: agentId(delegate.agent, delegate.agent), input: delegate.request}}]}
      return {state, consume: [], consumeMessages: [message.id], calls: [], wait: true,
        updates: [response(message.id, `Received: ${typeof message.content === 'string' ? message.content : JSON.stringify(message.content)}`)]}
    }}
}

// Home starts a thread with Trip planner, which works until the journey
// releases it and can start a thread of its own with Researcher. The cards are
// published as the Assistant's thread presentation is. Nothing calls a model.
export async function threadPaneFixture() {
  const clock = new SystemClock(), held = Promise.withResolvers<void>()
  let communication!: Communication, ui!: UIHost
  const grants = [...communicationNames, 'machine.ui.publish', 'hold']
  const hold: Binding = {id: 'hold', version: '1', tool: {definition: {name: 'hold', description: 'Controlled work boundary'},
    async execute(_input, context) {
      await Promise.race([held.promise, new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), {once: true}))])
      return {isError: false, content: 'Itinerary ready: Alfama on Saturday, Belém on Sunday.'}
    }}}
  const machine = await compose(new MemoryStore(), machine => {
    communication = new Communication(machine, clock, grants)
    ui = new UIHost(machine, clock, [jsonRenderer])
    return [
      conversation('home', {delegate: {request: 'Plan a weekend in Lisbon', agent: 'planner', title: 'Trip planner'}}),
      conversation('planner', {opening: Array.from({length: 8}, (_, n) => `Comparing option ${n + 1} for the weekend.`),
        work: [{target: 'hold', async: true}], delegate: {request: 'Ask the researcher', agent: 'researcher', title: 'Researcher'}}),
      conversation('researcher', {opening: ['Museums open at 10:00.']}),
      hold, ...communication.bindings, ...ui.bindings]
  }, 3, {load: hostAgentLoader, clock})
  for (const [name, title] of [['home', 'Home'], ['planner', 'Trip planner'], ['researcher', 'Researcher']] as const) {
    const memory = new Memory(), root = memory.put({name, target: name, permissions: grants, conversation: true})
    const bytes = packageBundle(exportBundle(memory, root), {name: `test/${name}`, version: '1'},
      {[name]: {entry: name, title, description: `Thread pane ${name}`}})
    await machine.selectInstallation(name, 0, await machine.prepare(bytes, grants))
  }
  const entry = {target: 'home', permissions: grants, conversation: true as const}
  const limits = {calls: 96, steps: 256, concurrency: 3, timeout: 300000}
  const agents = new Agents(machine, {entrySelection: {id: 'home', agent: 'home'}, limits}, clock)
  const id = await agents.start(agentId('home', 'home'), undefined, 'home')
  return {machine, agents, clock, communication, ui, home: id, entry, limits, release: () => held.resolve(),
    close: async () => {held.resolve(); await ui.close(); await communication.observations.close(); await machine.close()}}
}
