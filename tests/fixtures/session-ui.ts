import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {HttpServiceDriver} from '../../composition/http-service.ts'

import {sessionTools} from '../../composition/session.ts'
import {modelCalls, offeredTools} from './model-calls.ts'
import { models } from '../../composition/models.ts'
import { compose } from '../../composition/compose.ts'
import { UIHost } from '../../composition/ui-host.ts'
import {Hosting} from '../../composition/hosting.ts'
import { buildComposition } from '../../native/build.ts'
import { compositionLoader } from '../../composition/native.ts'
import {packageBundle} from '../../machine/package.ts'
import { Agents } from '../../machine/agents.ts'
import { stateTools } from '../../machine/state.ts'
import { MemoryStore } from '../../adapters/stores/memory.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { JavaScript } from '../../adapters/code/javascript.ts'
import type { Store } from '../../machine/history/store.ts'
import { html } from './presentation.ts'
import { isObject } from '../../utils/object.ts'
import {Development, developmentAccess} from '../../composition/development.ts'

// Actual native conversation + code handlers. Only provider replies are
// controlled; both interfaces reach the same retained domain state through Tools.
export async function sessionUIFixture(store: Store = new MemoryStore()) {
  const clock = new SystemClock(), code = new JavaScript(), requests: unknown[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const request = JSON.parse(init!.body as string)
    const offered = offeredTools((request.tools ?? []).map((tool: any) => tool.function.name))
    requests.push(request)
    const {messages,pending} = modelCalls(request.messages.filter((message: any) => !(typeof message.content === 'string' && message.content.startsWith('Allowance:'))))
    if(pending.size) return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Waiting for notes.'}}]})
    const last = messages.at(-1), text = String(messages.findLast((message: any) => message.role === 'user')?.content)
    if (messages.some((message: any) => message.role === 'system' && String(message.content).includes('Serve an explicitly attached interface.'))) {
      return Response.json({choices:[{finish_reason:last.role === 'tool' ? 'stop' : 'tool_calls', message:last.role === 'tool'
        ? {role:'assistant',content:'Service interface ready.'}
        : {role:'assistant',content:null,tool_calls:[{id:"machine.service.serve",type:'function',function:{name:offered.name("machine.service.serve"),arguments:JSON.stringify({root:text,name:'service_conversation',index:'file:///site.html',scope:'session'})}}]}}]})
    }
    const message = last.role === 'tool' ? {role: 'assistant', content: last.content}
      : {role: 'assistant', content: null, tool_calls: [{id: 'notes', type: 'function', function: {
        name: text.startsWith('save: ') ? 'save' : 'read_notes', arguments: JSON.stringify(text.startsWith('save: ') ? {note: text.slice(6)} : {}),
      }}]}
    return Response.json({choices: [{finish_reason: last.role === 'tool' ? 'stop' : 'tool_calls', message}], usage: {prompt_tokens: 20, completion_tokens: 10}})
  }, ['openrouter-haiku'])
  const grants = ['openrouter-haiku', "machine.state.read", "machine.state.write", "machine.session.read", "machine.ui.unpublish", "machine.session.state.read", "machine.session.state.write", "machine.ui.update", "machine.ui.send", "machine.package.start", "machine.service.serve"]
  let ui!: UIHost, hosting!: Hosting
  const machine = await compose(store, machine => {
    ui = new UIHost(machine, clock)
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock)], grants, ui.sessionScope)
    return [...catalog.bindings, ...ui.bindings, ...hosting.bindings, ...sessionTools(machine,ui.sessionScope), ...stateTools(machine.state!, 'user'),
      ...new Development(developmentAccess(machine),grants,{calls:32,steps:96,concurrency:2,timeout:180000},clock).bindings]
  }, 2, {load: compositionLoader(catalog, grants, code)})
  const sources = [{path: 'notebook.md', content: `---
name: notebook
description: A session with conversation and graphical notes.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}}
tools: [save, read_notes]
---
Save or read notes for this session using the offered tools.`}, ...[false, true].map(write => ({path: `${write ? 'save' : 'read_notes'}.md`, content: `---
name: ${write ? 'save' : 'read_notes'}
description: ${write ? 'Save' : 'Read'} notes in this explicitly bound session.
language: javascript
input: ${write ? '{type: object, properties: {note: {type: string}}, required: [note], additionalProperties: false}' : '{type: object, properties: {}, additionalProperties: false}'}
output: {type: object}
tools: [machine.session.read, machine.state.read${write ? ", machine.state.write" : ''}]
---
export default async function(input, tools) { const session=await tools["machine.session.read"]({}); const key='notes:'+session.session;
  const result=await tools["machine.state.read"]({key});
  ${write ? `return tools["machine.state.write"]({key,version:result.version,value:[...(result.value || []),input.note]});` : 'return result;'} }` } ))]
  const document = html.replace("deliver('save', document.querySelector('#note').value)", "deliver('save', {note: document.querySelector('#note').value})").replace("deliver('load', null)", "deliver('load', {})")
    .replace('</body>', `${Array.from({length:40},(_,i)=>`<p>Saved note ${i+1}</p>`).join('')}</body>`)
  const resources = [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(document).toString('base64')}]
  const offer = {name: 'notes', title: 'Session notes', fallback: 'Notes shared with this agent session.', format: 'html' as const, scope: 'session' as const,
    entry: 'notebook', index: 'file:///index.html', actions: ['save', 'load'].map(name => ({name, entry: name === 'save' ? 'save' : 'read_notes', uses: 32,
      limits: {calls: 8, steps: 24, concurrency: 1, timeout: 30000}}))}
  const root = await machine.prepare(packageBundle(buildComposition(sources, 'notebook', ['save', 'read_notes'], ["machine.session.read", "machine.state.read", "machine.state.write"], [], resources, [offer]), {name:'test/notebook',version:'1'}, {notebook:{title:'Notebook',description:'Conversation and graphical notes',entry:'notebook'}}), grants)
  if (!machine.selections.some(item => item.id === 'notebook')) await machine.selectInstallation('notebook', 0, root)
  const entry = machine.installations.find(item => item.root === root)!.installation.exports.find(item => item.name === 'notebook')!
  const agents = new Agents(machine, {entry, limits: {calls: 32, steps: 96, concurrency: 2, timeout: 180000}}, clock)
  const start = (id: string) => agents.start(agents.entry!, undefined, id)
  // Input continues an ended session on its recorded binding; its answer
  // follows the accepted input.
  const chat = async (sessionId: string, content: string, id: string) => {
    const {executionId: latest, sequence: after} = await machine.sendThread(sessionId, {id, content}, {calls: 32, steps: 96, concurrency: 2, deadline: clock.now() + 180000})
    const running = machine.run(latest)
    try {
      for await (const page of machine.subscribe(latest, {after, signal: AbortSignal.timeout(10000)})) {
        for (const record of page.records) if (record.direction === 'output' && isObject(record.content)
          && record.content.type === 'response.completed' && isObject(record.content.response)
          && record.content.response.content !== 'Waiting for notes.') return record.content.response.content
        if (page.outcome) throw new Error(JSON.stringify(page.outcome))
      }
      throw new Error('Missing conversation response')
    } finally {await machine.cancel(latest); await running}
  }
  return {machine, ui, hosting, store, clock, code, agents, entry, root, sources, resources, offer, grants, requests, chat, start,
    close: async () => {await hosting.services.close(); await ui.close(); await machine.close(); await code.close()}}
}
