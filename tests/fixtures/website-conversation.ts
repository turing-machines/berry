import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {models} from '../../composition/models.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {htmlRenderer, jsonRenderer} from '../../composition/ui-renderers.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {Agents} from '../../machine/agents.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import type {CodeRuntime} from '../../machine/code.ts'

// Real preparation, native model, Host and HTTP for one installed website
// conversation. Only provider inference is controlled; it causes no effects.
export async function websiteConversation(store = new MemoryStore(), timeout = 60000,
  code: CodeRuntime & {close(): Promise<void>} = new JavaScript()) {
  const clock = new SystemClock(), requests: any[] = [], effects: string[] = []
  let ui!: UIHost
  const catalog = models([new OpenRouterComponent()], {openrouter: 'controlled'}, async (_url, init) => {
    requests.push(JSON.parse(String(init!.body)))
    const content = requests.length === 1 ? 'Remembered the NOCTURNE website.' : 'NOCTURNE context is retained.'
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content}}]})
  }, ['openrouter-haiku'])
  const grants = ['openrouter-haiku']
  const machine = await compose(store, machine => {
    ui = new UIHost(machine, clock, [htmlRenderer, jsonRenderer])
    return [...catalog.bindings, ...ui.bindings]
  }, 2, {clock, load: compositionLoader(catalog, grants, code)})
  const bytes = packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Keep the website context.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 8}}
---
Remember the NOCTURNE website.`}], 'main'),
  {name: 'test/website-conversation', version: '1'}, {builder: {title: 'Website builder', description: 'Website conversation', entry: 'main'}})
  const root = await machine.prepare(bytes, grants)
  if (!machine.selections.some(item => item.id === 'builder')) await machine.selectInstallation('builder', 0, root)
  const entry = machine.installations.find(item => item.root === root)!.installation.exports[0]!
  const limits = {calls: 64, steps: 128, concurrency: 2, timeout}
  const agents = new Agents(machine, {entry, limits}, clock)
  const id = await agents.open(agents.list()[0]!.id)
  return {store, machine, ui, clock, code, entry, agents, id, root, limits, requests, effects,
    close: async () => {await ui.close(); await machine.close(); await code.close()}}
}
