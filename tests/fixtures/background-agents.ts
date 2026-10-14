import {buildFile} from '../../composition/build.ts'
import {compose} from '../../composition/compose.ts'
import {Hosting} from '../../composition/hosting.ts'
import {Notifications} from '../../composition/notifications.ts'
import {compositionLoader} from '../../composition/native.ts'
import {stateTools} from '../../machine/state.ts'
import {Agents} from '../../machine/agents.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {GenerationInput} from '../../machine/models/generation.ts'
import type {CodeRuntime} from '../../machine/code.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {Json} from '../../machine/memory/value.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {ControlledGeneration} from './model-resource.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const model: GenerationDescriptor = {
  connection: 'reflection-model', version: '1', provider: 'controlled', id: 'reflection', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 32000, max_output_tokens: 1024, pricing: null, source: 'Controlled background routing fixture', observed_at: '2026-10-13',
  settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, required: ['max_output_tokens'], additionalProperties: false}, defaults: {max_output_tokens: 1024},
}
export const backgroundLimits = {calls: 24, steps: 96, concurrency: 1, timeout: 60000}
export const backgroundPermissions = ['machine.state.read', 'machine.state.write', 'machine.notification.publish', 'machine.schedule.next', model.connection]

// Real native compilation, public Agent admission, SQLite and owner resources.
// Only semantic judgment is scripted; its call count is directly observed.
export async function backgroundAgentsFixture(path: string, clock: Clock = new SystemClock(), code: CodeRuntime & {close(): Promise<void>} = new JavaScript(), packages = fileURLToPath(new URL('../../bundles/', import.meta.url))) {
  const requests: GenerationInput[] = []
  const catalog = new ModelCatalog([new ControlledGeneration(model, {
    definition: {name: 'generate', description: 'Controlled semantic decision'},
    prepare: input => ({input}),
    execute: async args => {
      const {input} = args as {input: GenerationInput}
      requests.push(input)
      const notify = String((input.input as {text: string}).text).includes('deadline')
      return {isError: false, content: {status: 'completed', text: JSON.stringify({notify,
        title: notify ? 'Review the approaching deadline' : '', text: notify ? 'The supplied notes identify a deadline tomorrow. Confirm the remaining review today.' : ''}),
        calls: [], continuation: null, usage: null, metadata: {controlled: true}}}
    },
  })])
  let hosting!: Hosting, notifications!: Notifications
  const open = () => compose(path, machine => {
    hosting = new Hosting(machine, clock, [], backgroundPermissions)
    notifications = new Notifications(machine, clock)
    return [...catalog.bindings, ...stateTools(machine.state!, 'background-example'), ...hosting.bindings, notifications.binding]
  }, 3, {clock, load: compositionLoader(catalog, backgroundPermissions, code)})
  let machine = await open()
  if (!machine.selections.length) {
    for (const [id, path, permissions] of [
      ['reflection', 'background-reflection', backgroundPermissions.filter(name => name !== 'machine.schedule.next')],
      ['inventory', 'inventory-monitor', backgroundPermissions.filter(name => name !== model.connection)],
    ] as const) {
      const bytes = await buildFile(join(packages, path, 'package.yaml'), backgroundPermissions)
      const root = await machine.prepare(bytes, permissions)
      await machine.selectInstallation(id, 0, root)
    }
    const bytes = buildComposition([{path: 'inbox.md', content: `---
name: inbox
description: Keep one conversation for human and scheduled input.
language: javascript
conversation: true
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 65536
    pending: 8
---
export default async function (input, tools, context) {
  for (;;) {
    const message = await context.receive();
    context.emit({type: 'response.completed', response: {id: 'reply:' + message.id, content: 'Checked: ' + message.content}});
  }
}`}], 'inbox')
    const root = await machine.prepare(packageBundle(bytes, {name: 'test/background-inbox', version: '1'}, {
      inbox: {title: 'Background inbox', description: 'Controlled conversation for timer provenance.', entry: 'inbox'},
    }), [])
    await machine.selectInstallation('inbox', 0, root)
  }
  const agents = () => new Agents(machine, {limits: backgroundLimits}, clock)
  const stop = async () => {await hosting.close(); await machine.close()}
  return {clock, code, requests, limits: backgroundLimits,
    get machine() {return machine}, get hosting() {return hosting}, get notifications() {return notifications}, get agents() {return agents()},
    agent: (name: string) => agents().list().find(item => item.name === name)!,
    write: async (key: string, value: Json) => {
      const held = await machine.state!.get('background-example', key)
      return machine.state!.set('background-example', key, held.version, value)
    },
    read: (key: string) => machine.state!.get('background-example', key),
    reopen: async () => {await stop(); machine = await open()},
    close: async () => {await stop(); await code.close()},
  }
}
