import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {HttpServiceDriver} from '../../composition/http-service.ts'

import {instanceTools} from '../../composition/instance.ts'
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
export async function instanceUIFixture(store: Store = new MemoryStore()) {
  const clock = new SystemClock(), code = new JavaScript(), requests: unknown[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const request = JSON.parse(init!.body as string)
    const offered = offeredTools((request.tools ?? []).map((tool: any) => tool.function.name))
    requests.push(request)
    const {messages,pending} = modelCalls(request.messages.filter((message: any) => !(typeof message.content === 'string' && message.content.startsWith('Execution budget'))))
    if(pending.size) return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Waiting for notes.'}}]})
    const last = messages.at(-1), text = String(messages.findLast((message: any) => message.role === 'user')?.content)
    if (messages.some((message: any) => message.role === 'system' && String(message.content).includes('Serve an explicitly attached interface.'))) {
      return Response.json({choices:[{finish_reason:last.role === 'tool' ? 'stop' : 'tool_calls', message:last.role === 'tool'
        ? {role:'assistant',content:'Service interface ready.'}
        : {role:'assistant',content:null,tool_calls:[{id:"machine.service.serve",type:'function',function:{name:offered.name("machine.service.serve"),arguments:JSON.stringify({root:text,name:'service_conversation',index:'file:///site.html',scope:'instance'})}}]}}]})
    }
    const message = last.role === 'tool' ? {role: 'assistant', content: last.content}
      : {role: 'assistant', content: null, tool_calls: [{id: 'notes', type: 'function', function: {
        name: text.startsWith('save: ') ? 'save' : 'read_notes', arguments: JSON.stringify(text.startsWith('save: ') ? {note: text.slice(6)} : {}),
      }}]}
    return Response.json({choices: [{finish_reason: last.role === 'tool' ? 'stop' : 'tool_calls', message}], usage: {prompt_tokens: 20, completion_tokens: 10}})
  }, ['openrouter-haiku'])
  const grants = ['openrouter-haiku', "machine.state.read", "machine.state.write", "machine.instance.read", "machine.ui.unpublish", "machine.instance.state.read", "machine.instance.state.write", "machine.ui.update", "machine.instance.send", "machine.package.start", "machine.service.serve"]
  let ui!: UIHost, hosting!: Hosting
  const machine = await compose(store, machine => {
    ui = new UIHost(machine, clock)
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock)], grants, ui.instanceScope)
    return [...catalog.bindings, ...ui.bindings, ...hosting.bindings, ...instanceTools(machine,ui.instanceScope), ...stateTools(machine.state!, 'user'),
      ...new Development(developmentAccess(machine),grants,{calls:32,steps:96,concurrency:2,timeout:180000},clock).bindings]
  }, 2, {load: compositionLoader(catalog, grants, code)})
  const sources = [{path: 'notebook.md', content: `---
name: notebook
description: An instance with conversation and graphical notes.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}}
tools: [save, read_notes]
---
Save or read notes for this instance using the offered tools.`}, ...[false, true].map(write => ({path: `${write ? 'save' : 'read_notes'}.md`, content: `---
name: ${write ? 'save' : 'read_notes'}
description: ${write ? 'Save' : 'Read'} notes in this explicitly bound instance.
language: javascript
input: ${write ? '{type: object, properties: {note: {type: string}}, required: [note], additionalProperties: false}' : '{type: object, properties: {}, additionalProperties: false}'}
output: {type: object}
tools: [machine.instance.read, machine.state.read${write ? ", machine.state.write" : ''}]
---
export default async function(input, tools) { const instance=await tools["machine.instance.read"]({}); const key='notes:'+instance.instanceId;
  const result=await tools["machine.state.read"]({key});
  ${write ? `return tools["machine.state.write"]({key,version:result.version,value:[...(result.value || []),input.note]});` : 'return result;'} }` } ))]
  const document = html.replace("deliver('save', document.querySelector('#note').value)", "deliver('save', {note: document.querySelector('#note').value})").replace("deliver('load', null)", "deliver('load', {})")
    .replace('</body>', `${Array.from({length:40},(_,i)=>`<p>Saved note ${i+1}</p>`).join('')}</body>`)
  const resources = [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(document).toString('base64')}]
  const offer = {name: 'notes', title: 'Instance notes', fallback: 'Notes shared with this agent instance.', format: 'html' as const, scope: 'instance' as const,
    entry: 'notebook', index: 'file:///index.html', actions: ['save', 'load'].map(name => ({name, entry: name === 'save' ? 'save' : 'read_notes', uses: 32,
      limits: {calls: 8, steps: 24, concurrency: 1, timeout: 30000}}))}
  const root = await machine.prepare(packageBundle(buildComposition(sources, 'notebook', ['save', 'read_notes'], ["machine.instance.read", "machine.state.read", "machine.state.write"], [], resources, [offer]), {name:'test/notebook',version:'1'}, {notebook:{title:'Notebook',description:'Conversation and graphical notes',entry:'notebook'}}), grants)
  if (!machine.selections.some(item => item.id === 'notebook')) await machine.selectInstallation('notebook', 0, root)
  const entry = machine.installations.find(item => item.root === root)!.installation.exports.find(item => item.name === 'notebook')!
  const agents = new Agents(machine, {entry, limits: {calls: 32, steps: 96, concurrency: 2, timeout: 180000}}, clock)
  const start = (id: string) => agents.start(agents.entry!, undefined, id)
  const chat = async (instanceId: string, content: string, id: string) => {
    let latest = machine.queries.latest(instanceId)
    if (machine.inspect(latest).outcome) latest = await agents.resume(latest)
    const after = (await machine.read(latest)).cursor
    await machine.send(latest, {id, content})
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
