import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {parse} from 'yaml'
import {buildFile} from '../composition/build.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {models} from '../composition/models.ts'
import {machineTool} from '../composition/machine-description.ts'
import {UIHost} from '../composition/ui-host.ts'
import {jsonRenderer} from '../composition/ui-renderers.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {Host} from '../composition/host.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {address} from '../machine/memory/value.ts'

test('the actual Assistant package supplies permission instructions and the current installed catalog to its conversation', async t => {
  const configuration = parse(readFileSync('assemblies/assistant.yaml', 'utf8'))
  const external: string[] = configuration.permissions.filter((id: string) => !id.startsWith('openrouter-'))
  const permissions = [...external, 'openrouter-haiku-stream', 'openrouter-haiku', 'openrouter-jev']
  const code = new JavaScript(), clock = new SystemClock(), requests: any[] = []
  const catalog = models([new OpenRouterComponent()], {openrouter: 'controlled'}, async (_url, init) => {
    const body = JSON.parse(String(init!.body)); requests.push(body)
    assert.equal(body.stream, true)
    const content = 'Controlled response; this test checks the supplied instructions and catalog, not model behavior.'
    return new Response('data: '+JSON.stringify({choices: [{index: 0, delta: {role: 'assistant', content}, finish_reason: 'stop'}]})+'\n\ndata: [DONE]\n\n',
      {headers: {'content-type': 'text/event-stream'}})
  }, ['openrouter-haiku-stream', 'openrouter-haiku', 'openrouter-jev'])
  let ui!: UIHost, published!: Binding
  const machine = await compose(new MemoryStore(), machine => {
    ui = new UIHost(machine, clock, [jsonRenderer])
    const description = machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'},
      environment: new Map(), components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()})
    const actual = [...catalog.bindings, ...ui.bindings, description]
    published = ui.bindings.find(item => item.id === 'show_ui')!
    return [...actual, ...external.filter(id => !actual.some(binding => binding.id === id)).map(id => ({id, version: 'controlled', tool: {
      definition: {name: id.replaceAll(/[^a-zA-Z0-9_-]/g, '_'), description: 'Unused operation in the Assistant preparation witness.'},
      execute: async () => {throw new Error('Unexpected operation: '+id)},
    }}))]
  }, 2, {clock, load: compositionLoader(catalog, permissions, code, new Map([
    ['host.platform', 'linux'], ['host.runtime', '/controlled/node'], ['composition.workspace', '/controlled/workspace'],
  ]))})
  const limits = {calls: 16, steps: 32, concurrency: 2, timeout: 30000}
  const host = new Host(machine, {limits, token: 'actual-assistant-permissions-controlled-token'}, clock)
  t.after(async () => {await host.close(); await ui.close(); await code.close()})
  const bytes = await buildFile('bundles/assistant/manifest.yaml', external)
  const preparation = await machine.prepare(bytes, permissions)
  const installed = machine.installations.find(item => item.root === preparation)!
  assert.equal(installed.available, true, installed.reason)
  assert.equal(address(installed.installation.bindings.find(item => item.id === 'show_ui')), address(targetOf(published)))
  assert.ok('tool' in published && published.tool.content)
  const content = published.tool.content
  const index = content.get(content.root) as any
  const json = index.formats.find((format: any) => format.format === 'json-render')
  assert.ok(json)
  const guide = JSON.stringify(content.get(json.catalogs[0].content.$ref))
  assert.match(guide, /AgentPermissions/)
  await machine.selectInstallation('assistant', 0, preparation)
  const agents = new Agents(machine, {limits}, clock)
  await host.listen()
  const id = await agents.start(agents.list().find(agent => agent.name === 'assistant')!.id, undefined, 'permission-witness')
  await agents.sendInput(id, {id: 'connect', content: 'подключи Higgsfield'}, {...limits, deadline: clock.now()+limits.timeout})
  for (let i = 0; i < 1000 && !machine.inspect(id).outcome && (!requests.length || machine.inspect(id).status !== 'idle'); i++) await delay(5)
  assert.equal(requests.length, 1, JSON.stringify({status: machine.inspect(id).status, outcome: machine.inspect(id).outcome}))
  const prompt = requests[0].messages.find((message: any) => message.role === 'system').content
  assert.match(prompt, /offer the installed AgentPermissions component directly in the feed/)
  assert.match(prompt, /only the user's choice changes it/)
  assert.ok(requests[0].tools.some((item: any) => item.function.name === 'load_tool'))
  assert.equal(machine.inspect(id).permissions.includes('higgsfield.mcp'), false)
})
