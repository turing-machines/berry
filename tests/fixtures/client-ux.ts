import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {ControlledGeneration} from './model-resource.ts'
import {hostAgentLoader, hostAgentId, installHostAgent} from './host-agent.ts'
import {Agents} from '../../machine/agents.ts'
import {Host} from '../../composition/host.ts'
import type {CompositionLoader} from '../../machine/installations.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import type {Machine} from '../../machine/machine.ts'

export const readableAnswer = '# A readable answer\n\nA paragraph with **emphasis** and a [reference](https://example.com).\n\n- First item\n- Second item\n\n'
  + '```js\nconst greeting = "Hello, Berry"\nconsole.log(greeting)\n```\n\n| Name | Value |\n| --- | ---: |\n| Sample | 42 |\n\n<script>window.unsafeMarkdown = true</script>'
export const diagramSource = 'flowchart TD\n  accTitle: Email review\n  accDescr: Incoming mail is classified, reviewed by a person, then sent.\n  A[Incoming email] --> B{Urgent?}\n  B -->|Yes| C[Flag for review]\n  B -->|No| D[Prepare draft]\n  C --> E[Human review]\n  D --> E\n  E --> F[Send email]\n'
export const diagramAnswer = '# Diagrams in a conversation\n\n```mermaid\n' + diagramSource + '```\n\n'
  + '```mermaid\nflowchart LR\n Q[Question] --> S[Recent conversation]\n Q --> M[Past conversations]\n Q --> L[Preferences]\n S --> R[Assemble context]\n M --> R\n L --> R\n R --> A[Answer]\n```\n\n'
  + '```mermaid\n%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n A["<img src=https://diagram.invalid/leak onerror=window.bad=true>"] --> B[Safe text]\n click B "https://diagram.invalid/navigate"\n```\n\n'
  + '```mermaid\nflowchart TD\n A[Unclosed label\n```\n\n'
  + '```mermaid\nflowchart LR\n A[Still arriving] -->'
// A package may ship its agent's icon; this one is an embedded SVG notebook.
export const notesIcon = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb648"/><stop offset="1" stop-color="#f26d3d"/></linearGradient></defs>'
  + '<rect width="64" height="64" rx="15" fill="url(#g)"/><rect x="18" y="13" width="30" height="38" rx="4" fill="#fff8ec"/>'
  + '<path d="M24 23h18M24 30h18M24 37h12" stroke="#f26d3d" stroke-width="3" stroke-linecap="round"/><path d="M14 19h6M14 27h6M14 35h6M14 43h6" stroke="#8a3a1b" stroke-width="3" stroke-linecap="round"/></svg>').toString('base64')
export const installableBundle = (missing = false, library = false) => packageBundle(buildComposition([{path: 'main.md', content: `---
name: portable
description: A controlled bundle with an ordinary conversation.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}}
${missing ? 'tools: [missing_capability]\n' : ''}---
Return a short answer.`}], 'portable', [], missing ? ['missing_capability'] : []),
{name: missing ? 'test/missing' : library ? 'test/library' : 'test/portable', version: '1',
  description: missing ? 'A research agent that uses a search connection.' : library ? 'Shared helpers your agents can use.' : 'Personal notes and a learning companion.'},
library ? undefined : missing ? {research: {title: 'Research assistant', description: 'Find sources with a connected search tool.', entry: 'portable'}} : {
  first: {title: 'Personal notes', description: 'Keep a conversation for your notes.', entry: 'portable', icons: [{src: notesIcon, mimeType: 'image/svg+xml', sizes: ['any']}]},
  second: {title: 'Learning companion', description: 'Explore a topic with questions.', entry: 'portable'},
})

export async function clientUXFixture(account: HostChannel | ((machine: Machine) => Promise<HostChannel>), clientOrigin: string, token: string) {
  const clock = new SystemClock(), code = new JavaScript()
  const catalog = new ModelCatalog([new ControlledGeneration({connection: 'model', version: '1', provider: 'controlled', id: 'reader', operation: 'generation',
    input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
    context_length: 100000, max_output_tokens: 10000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
    defaults: {max_output_tokens: 1000}, pricing: null, source: 'Controlled client acceptance', observed_at: '2026-10-06'}, {
    definition: {name: 'generate', description: 'Controlled response', input: {}, output: {}}, prepare: input => input as Json,
    async execute() {return {isError: false, content: {status: 'completed', text: readableAnswer, calls: [], continuation: null, usage: null, metadata: null}}},
  })])
  const chat: Binding = {id: 'chat', version: '1', definition: {name: 'chat', title: 'Reading companion', description: 'A controlled conversation for reading, history and draft acceptance.'},
    port: {input: true, output: true, limits: {messages: 20000, bytes: 20_000_000, pending: 20000}}, resume: ({state}) => state,
    step: ({input, state, messages}) => {
      if (state !== true && isObject(input) && typeof input.seed === 'number') return {state: true, consume: [], calls: [],
        updates: Array.from({length: input.seed}, (_, i) => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: `answer-${i}`, content: `Saved answer ${i}\n\n` + 'A retained paragraph for reading position acceptance.\n\n'.repeat(1 + i % 7)}}})),
        result: {status: 'completed', content: null}}
      return {state: true, consume: [], calls: [], consumeMessages: messages.map(message => message.id), wait: true,
        updates: messages.map(message => ({kind: 'message' as const, content: typeof message.content === 'string' && /^Feed fragment \d+$/.test(message.content)
          ? `${message.content}\n\n` + 'A streaming paragraph changes the height of the same preview.\n'.repeat(8)
          : {type: 'response.completed', response: {id: `answer-${message.id}`, content: message.content === 'Show diagrams' ? diagramAnswer
            : isObject(message.content) && Array.isArray(message.content.parts) ? message.content
            : message.content === 'An external answer while reading' ? readableAnswer + '\n\n' + 'A wide retained paragraph uses the available feed width and wraps naturally as the window resizes. '.repeat(8) + '\n\n' + 'A long retained paragraph keeps the next execution scrollable.\n\n'.repeat(25)
              : readableAnswer}}}))}
    }}
  const native = compositionLoader(catalog, ['model'], code)
  const isHost = (value: Json) => isObject(value) && value.target === 'chat'
  const load: CompositionLoader = (read, root, permissions, resources) => isHost(read(root))
    ? hostAgentLoader(read, root, permissions, resources) : native(read, root, permissions, resources)
  load.describe = (read, root) => isHost(read(root)) ? {} : native.describe!(read, root)
  load.inspect = native.inspect!
  const machine = await compose(new MemoryStore(), [chat, ...catalog.bindings], 1, {load, clock})
  const entry = {target: 'chat', permissions: [], conversation: true as const}, limits = {calls: 8, steps: 32, concurrency: 1, timeout: 600000}
  await installHostAgent(machine, entry, {text: 'What would you like to explore?', suggestions: ['What can you help me with?', 'How do I get started?']})
  const agents = new Agents(machine, {entry, limits}, clock)
  const home = await agents.start(hostAgentId('chat'), undefined, 'home')
  const long = await agents.start(hostAgentId('chat'), {seed: 900}, 'long')
  await machine.run(long)
  const server = new Host(machine, {token, clientOrigin, entry, executionId: home, limits}, clock,
    [typeof account === 'function' ? await account(machine) : account])
  const url = await server.listen()
  return {machine, server, url, home, long}
}
