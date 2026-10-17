import {readFileSync} from 'node:fs'
import {compose} from '../../composition/compose.ts'
import {Communication, communicationNames} from '../../composition/communication.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents, agentId} from '../../machine/agents.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {packageBundle} from '../../machine/package.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {hostAgentLoader} from './host-agent.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {jsonRenderer} from '../../composition/ui-renderers.ts'
import {descriptor} from '../../adapters/json-render/catalog.ts'
import {retainFile} from '../../machine/files.ts'

const port = {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 8}}
const response = (id: string, content: Json) => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: `response:${id}`, content}}})

// Actual public package admission and Communication. Only the slow work is
// controlled, so opening/reloading a workspace can be proved to do no inference.
export async function agentWorkspaceFixture() {
  const clock = new SystemClock(), held = Promise.withResolvers<void>()
  let notices = 0, starts = 0, communication!: Communication, ui!: UIHost
  const grants = [...communicationNames, 'hold']
  const guideGrants = [...grants, "machine.ui.publish"]
  const memory = new Memory()
  const file = await retainFile(async value => memory.put(value), (async function* () {yield Buffer.from('Workspace file.')})(),
    {mediaType: 'text/plain', filename: 'workspace.txt'})
  const part = {file: file.file, mediaType: file.manifest.mediaType, filename: file.manifest.filename, bytes: file.manifest.bytes}
  const movie=await retainFile(async value=>memory.put(value),(async function*(){yield readFileSync(new URL('./attachment.mp4',import.meta.url))})(),
    {mediaType:'video/mp4',filename:'retained.mp4'})
  const media=[{file:movie.file,mediaType:movie.manifest.mediaType,filename:movie.manifest.filename,bytes:movie.manifest.bytes},
    {mediaType:'image/png',filename:'pixel.png',raw:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='},part]
  const chip = (title: string, detail: string, reference: Json) => ({format: 'json-render', title, fallback: detail,
    document: {catalogId: descriptor.id, catalogVersion: descriptor.version,
      spec: {root: 'reference', state: {}, elements: {reference: {type: 'ReferenceChip', props: {title, detail, reference}}}}}})
  const guide: Binding = {id: 'guide', version: '1', definition: {name: 'guide', description: 'Delegate work and discuss it'}, port,
    resume: ({state}) => state,
    step: ({state, messages, results}) => {
      const saved = isObject(state) ? state : {}
      const result = results[0]
      if (result) {
        const receipt = result.outcome.content
        const filter = {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}
        // A new session is observed from its beginning; continued work is
        // observed from now, before the message that continues it is sent.
        if (isObject(receipt) && typeof receipt.session === 'string') return {state: {peer: receipt.session},
          consume: [result.id], calls: [{target: "machine.thread.subscribe", args: {thread: receipt.session, after: 0, output: true, settled: true, messages: 1, filter}},
            {target: "machine.ui.publish", output: true, args: chip('Site workshop', 'Create the cinematic website', {kind: 'thread', id: receipt.session})}],
          updates: [response(result.id, 'Delegated. Open the linked workspace to follow progress.')]}
        if (isObject(receipt) && typeof receipt.subscriptionId === 'string' && saved.continuing) return {state: {peer: saved.peer as string},
          consume: [result.id], calls: [{target: "machine.thread.send", args: {thread: saved.peer!, content: 'Revise the website'}}]}
        return {state: saved, consume: [result.id], calls: [], ...(messages.length ? {again: true} : {wait: true})}
      }
      const message = messages[0]
      if (!message) return {state: saved, consume: [], calls: [], wait: true}
      if (message.source) {
        notices++
        return {state: saved, consume: [], consumeMessages: [message.id], calls: [], wait: true,
          updates: [response(message.id, 'The delegated work has answered.')]}
      }
      if (message.content === 'Continue website' && typeof saved.peer === 'string') return {state: {peer: saved.peer, continuing: true}, consume: [],
        consumeMessages: [message.id], calls: [{target: "machine.thread.subscribe", args: {thread: saved.peer, output: true, settled: true, messages: 1,
          filter: {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}}}]}
      if (message.content === 'Delegate website') return {state: saved, consume: [], consumeMessages: [message.id],
        calls: [{target: "machine.session.open", args: {agent: agentId('maker', 'maker'), input: 'Create the cinematic website'}}]}
      if (message.content === 'Show media') return {state: saved, consume: [], consumeMessages: [message.id],calls: [],wait:true,
        updates: [response(message.id, {parts:[{text:'[Provider page](https://example.test/original-job)'},
          {url:'https://media.example.test/original.mp4',mediaType:'video/mp4',filename:'original.mp4'}]})]}
      if (message.content === 'Show gallery') return {state:saved,consume:[],consumeMessages:[message.id],calls:[],wait:true,
        updates:[response(message.id,'Generated attachments.\n```attachments\n'+JSON.stringify({parts:media})+'\n```')]}
      return {state: saved, consume: [], consumeMessages: [message.id],calls: [],wait:true,
        updates: [response(message.id, {parts: [{text: 'Here is the retained file.'}, part]})]}
    }}
  const maker: Binding = {id: 'maker', version: '1', definition: {name: 'maker', description: 'Build a website'}, port,
    resume: ({state}) => state,
    step: ({state, messages, results}) => {
      if (state === null) {starts++; return {state: true, consume: [], calls: [{target: 'hold', async: true}], wait: true,
        updates: Array.from({length: 12}, (_, n) => response(`progress-${n}`, `Building section ${n + 1}.`))}}
      return {state, consume: results.map(result => result.id), consumeMessages: messages.map(message => message.id), calls: [], wait: true,
        updates: [...results.map(result => response(result.id, 'Website ready and checked.')),
          ...messages.map(message => response(message.id, `Received: ${String(message.content)}`))]}
    }}
  const hold: Binding = {id: 'hold', version: '1', tool: {definition: {name: 'hold', description: 'Controlled work boundary'},
    async execute(_input, context) {
      await Promise.race([held.promise, new Promise<void>((resolve) => context.signal.addEventListener('abort', () => resolve(), {once: true}))])
      return {isError: false, content: 'checked'}
    }}}
  const machine = await compose(new MemoryStore(), machine => {
    communication = new Communication(machine, clock, grants)
    ui = new UIHost(machine, clock, [jsonRenderer])
    return [guide, maker, hold, ...communication.bindings, ...ui.bindings]
  }, 3, {load: hostAgentLoader, clock})
  await machine.admit(exportBundle(memory, file.file.$ref))
  await machine.admit(exportBundle(memory, movie.file.$ref))
  for (const [name, title, permissions] of [['guide', 'Main guide', guideGrants], ['maker', 'Site workshop', ['hold']]] as const) {
    const memory = new Memory(), root = memory.put({name, target: name, permissions, conversation: true})
    const bytes = packageBundle(exportBundle(memory, root), {name: `test/${name}`, version: '1'},
      {[name]: {entry: name, title, description: name === 'guide' ? 'Delegate work' : 'Build a website'}})
    const prepared = await machine.prepare(bytes, permissions)
    await machine.selectInstallation(name, 0, prepared)
  }
  const entry = {target: 'guide', permissions: guideGrants, conversation: true as const}
  const limits = {calls: 96, steps: 256, concurrency: 3, timeout: 300000}
  const agents = new Agents(machine, {entrySelection: {id: 'guide', agent: 'guide'}, limits}, clock)
  const home = await agents.start(agentId('guide', 'guide'), undefined, 'home')
  return {machine, agents, clock, communication, ui, home, entry, limits, release: () => held.resolve(),
    counts: () => ({notices, starts}), close: async () => {held.resolve(); await ui.close(); await communication.observations.close(); await machine.close()}}
}
