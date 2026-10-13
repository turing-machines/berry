import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {models} from '../../composition/models.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {htmlRenderer, jsonRenderer} from '../../composition/ui-renderers.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {descriptor} from '../../adapters/json-render/catalog.ts'
import {Agents} from '../../machine/agents.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import type {CodeRuntime} from '../../machine/code.ts'
import {offeredTools} from './model-calls.ts'

export const initialPermissions = ["machine.ui.publish", 'openrouter-haiku']
export const permittedTools = [...initialPermissions, 'higgsfield.mcp']
export const permissionDocument = {catalogId: descriptor.id, catalogVersion: descriptor.version,
  spec: {root: 'access', state: {}, elements: {access: {type: 'AgentPermissions', props: {
    reason: 'Create imagery with Higgsfield and show a preview of your NOCTURNE website.', suggestedTools: ['higgsfield.mcp', "machine.ui.publish"],
  }}}}}

// Shape of the observed Builder failure: catalog envelope fields were patched
// into an inline spec. Retain the invalid response; never silently repair it.
export const malformedPermissionText = 'Higgsfield is connected; this conversation still needs permission.\n```spec\n'
  + Object.entries({...permissionDocument.spec, catalogId: descriptor.id, catalogVersion: descriptor.version})
    .map(([key, value]) => JSON.stringify({op: 'add', path: '/' + key, value})).join('\n')
  + '\n```\nSign-in and conversation access are separate.'

// Real preparation, native model, publication, Host and HTTP. Only provider
// inference and the external Higgsfield effect are controlled.
export async function agentPermissionsFixture(store = new MemoryStore(), timeout = 60000,
  code: CodeRuntime & {close(): Promise<void>} = new JavaScript(), ceiling: readonly string[] | (() => readonly string[]) = permittedTools, additionalTools = 0) {
  const clock = new SystemClock(), requests: any[] = [], effects: string[] = []
  const extra=Array.from({length:additionalTools},(_,i)=>({id:`extra.read_${i}`,version:'controlled',tool:{definition:{name:`extra.read_${i}`,
    title:`Extra capability ${String(i).padStart(3,'0')}`,description:'An optional capability for checking long access lists.',input:{type:'object' as const,properties:{},additionalProperties:false}},
    execute:async()=>({isError:false,content:null})}}))
  let ui!: UIHost, hold: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const contextual = additionalTools ? ['machine.ui.update', 'machine.instance.send'] : []
  let stage: 'remember' | 'malformed' | 'publish' | 'replace' | 'load' | 'invoke' | 'answer' = 'remember'
  const catalog = models([new OpenRouterComponent()], {openrouter: 'controlled'}, async (_url, init) => {
    const request = JSON.parse(String(init!.body)); requests.push(request)
    const offered = offeredTools((request.tools ?? []).map((tool: any) => tool.function.name))
    if (hold) await hold.promise
    let message: any = {role: 'assistant', content: 'Remembered the NOCTURNE website.'}
    const call = (name: string, args: unknown) => ({role: 'assistant', content: null,
      tool_calls: [{id: 'fixture-' + requests.length, type: 'function', function: {name: offered.name(name), arguments: JSON.stringify(args)}}]})
    if (stage === 'malformed') {stage = 'answer'; message = {role: 'assistant', content: malformedPermissionText}}
    else if (stage === 'publish' || stage === 'replace') {
      const replacing = stage === 'replace', previous = replacing ? (await ui.surfaces.list())[0] : undefined
      stage = 'answer'
      const document = replacing ? {...permissionDocument, spec: {...permissionDocument.spec, elements: {access: {
        ...permissionDocument.spec.elements.access, props: {...permissionDocument.spec.elements.access.props, reason: 'A different purpose explicitly requested by the user.'},
      }}}} : permissionDocument
      // The authored output connection is part of its encoded provider label.
      message = call('machine.ui.publish_output', {format: 'json-render', title: replacing ? 'Updated Tool access' : 'Website Tool access', fallback: 'Choose access for the website conversation.',
        document: JSON.stringify(document), actions: [], ...(previous ? {previous: {surface: previous.surface, revision: previous.revision}} : {})})
    } else if (stage === 'load') {stage = 'invoke'; message = call('check_balance', {id: 'higgsfield.mcp'})}
    else if (stage === 'invoke') {
      stage = 'answer'
      const result = request.messages.findLast((item: any) => item.role === 'tool')
      const denied = /"permitted"\s*:\s*false/.test(String(result?.content))
      message = {role: 'assistant', content: denied ? 'Higgsfield access is not granted.' : 'NOCTURNE context is retained.'}
    } else if (stage === 'answer') message = {role: 'assistant', content: 'NOCTURNE context is retained.'}
    return Response.json({choices: [{finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message}]})
  }, ['openrouter-haiku'])
  const machine = await compose(store, machine => {
    ui = new UIHost(machine, clock, [htmlRenderer, jsonRenderer])
    return [...catalog.bindings, ...ui.bindings, ...extra, {id: 'higgsfield.mcp', version: 'controlled', tool: {definition: {
      name: 'higgsfield.mcp', title: 'Higgsfield', description: 'Read the controlled Higgsfield balance.',
      input: {type: 'object', properties: {}, additionalProperties: false}}, execute: async () => {
      effects.push('balance'); return {isError: false, content: {balance: 17}}
    }}}]
  }, 2, {clock, load: compositionLoader(catalog,()=>[...(typeof ceiling==='function'?ceiling():ceiling),...extra.map(item=>item.id),...contextual], code)})
  const bytes = packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Keep the website context and use explicitly granted Tools.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 8}}
tools: [check_balance, machine.ui.publish: {output: true}]
---
Remember the NOCTURNE website. Offer Tool access only through the installed component.`}, {path: 'check_balance.md', content: `---
name: check_balance
description: Read the selected provider through a nested workflow.
language: javascript
input: {type: object, properties: {id: {type: string}}, required: [id], additionalProperties: false}
tools: [call_provider]
---
export default (input, tools) => tools.call_provider(input)
`}, {path: 'call_provider.md', content: `---
name: call_provider
description: Use the user's selected provider under the workflow grant.
language: javascript
catalog: true
input: {type: object, properties: {id: {type: string}}, required: [id], additionalProperties: false}
---
export default async (input, tools, context) => {
  try {
    const selected = context.catalog().find(tool => tool.binding === input.id);
    return await tools[selected.name]({});
  } catch (_) {return {permitted: false};}
}`}], 'main', [], ["machine.ui.publish"]),
  {name: 'test/agent-permissions', version: '1'}, {builder: {title: 'Website builder', description: 'Website conversation', entry: 'main'}})
  const root = await machine.prepare(bytes, [...initialPermissions, ...(additionalTools ? ['machine.ui.update'] : [])])
  if (!machine.selections.some(item => item.id === 'builder')) await machine.selectInstallation('builder', 0, root)
  const entry = machine.installations.find(item => item.root === root)!.installation.exports[0]!
  const limits = {calls: 64, steps: 128, concurrency: 2, timeout}
  const agents = new Agents(machine, {entry, limits}, clock)
  const id = await agents.open(agents.list()[0]!.id)
  return {store, machine, ui, clock, code, entry, agents, id, root, limits, requests, effects,
    stage: (next: typeof stage) => {stage = next},
    hold: () => {hold = Promise.withResolvers<void>()},
    release: () => {hold?.resolve(); hold = undefined},
    close: async () => {hold?.resolve(); await ui.close(); await machine.close(); await code.close()}}
}
