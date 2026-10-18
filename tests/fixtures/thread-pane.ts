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

const port = {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 8}}
const response = (id: string, content: Json) => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: `response:${id}`, content}}})
type Delegation = Readonly<{request: string; agent: string; title: string}>
// A controlled conversation: it opens with its first words, while its first
// turn works on any boundary given; one request opens a session of another
// agent and records it as the router does, so the client shows its card; it
// answers anything else itself.
function conversation(id: string, {opening = [], work = [], delegate}: {opening?: readonly string[]; work?: readonly CallRequest[]; delegate?: Delegation}): Binding {
  return {id, version: '1', definition: {name: id, description: `Thread pane conversation ${id}`}, port,
    resume: ({state}) => state,
    step: ({state, messages, results}) => {
      const result = results[0]
      if (state === null) return {state: true, consume: [], calls: [...work], ...(messages.length ? {again: true} : {wait: true}),
        updates: opening.map((content, index) => response(`${id}-opening-${index}`, content))}
      if (result) {
        const content = result.outcome.content
        if (delegate && isObject(content) && typeof content.session === 'string') return {state, consume: [result.id], calls: [], wait: true,
          updates: [{kind: 'message', content: {type: 'message.routed', thread: content.session, title: delegate.title, request: delegate.request}},
            response(result.id, `Opened ${delegate.title} for this request.`)]}
        return {state, consume: [result.id], calls: [], ...(messages.length ? {again: true} : {wait: true}),
          ...(typeof content === 'string' ? {updates: [response(result.id, content)]} : {})}
      }
      const message = messages[0]
      if (!message) return {state, consume: [], calls: [], wait: true}
      // A thread's notice of its own end is shown by the client; this conversation takes it silently.
      if (message.source && 'thread' in message.source) return {state, consume: [], consumeMessages: [message.id], calls: [], wait: true}
      if (delegate && message.content === delegate.request) return {state, consume: [], consumeMessages: [message.id],
        calls: [{target: 'machine.session.open', args: {agent: agentId(delegate.agent, delegate.agent)}}]}
      return {state, consume: [], consumeMessages: [message.id], calls: [], wait: true,
        updates: [response(message.id, `Received: ${typeof message.content === 'string' ? message.content : JSON.stringify(message.content)}`)]}
    }}
}

// Home opens a session of Trip planner, which works until the journey releases
// it and can open a session of Researcher. The cards are the records the router
// leaves in a conversation. Nothing calls a model.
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
  // How a subscribed conversation learns that a thread it opened has ended.
  const ended = async (title: string) => {
    const thread = (await agents.sessions()).items.find(item => item.title === title)!.id
    await machine.send(id, {id: `ended:${thread}`, source: {execution: thread, thread, call: 'subscription'}, correlation: 'observe:' + '4'.repeat(64),
      content: {type: 'thread.completed', thread, execution: thread, status: 'cancelled', value: 'Thread closed; external effects may remain unresolved'}})
  }
  return {machine, agents, clock, communication, ui, home: id, entry, limits, ended, release: () => held.resolve(),
    close: async () => {held.resolve(); await ui.close(); await communication.observations.close(); await machine.close()}}
}
