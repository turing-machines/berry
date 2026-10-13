import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Json} from '../machine/memory/value.ts'
import {fileBytes, readFile} from '../machine/files.ts'
import {MCPConnections} from '../components/mcp/connections.ts'
import {downloadTool} from '../components/web/download.ts'
import {buildComposition} from '../native/build.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SecretVault} from './fixtures/secrets.ts'

test('a prepared agent loads a component connection, uses its MCP catalog and retains media through ordinary calls', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-resource-journey-')), path = join(directory, 'history.sqlite')
  const clock = new SystemClock(), custody = new SecretVault(join(directory, 'vault'))
  const code = new JavaScript()
  let generations = 0, downloads = 0, connections = 0, requests = 0, mediaURL = ''
  const bytes = Buffer.from('controlled-original-media'), providerURL = 'https://provider.example.com/mcp'
  const send: typeof fetch = async (url, options) => {
    assert.equal(String(url), providerURL)
    if (options?.method !== 'POST') return new Response(null, {status: 405})
    const message = JSON.parse(String(options.body))
    if (message.id === undefined) return new Response(null, {status: 202})
    if (message.method === 'server/discover') return Response.json({jsonrpc: '2.0', id: message.id,
      error: {code: -32601, message: 'Legacy peer'}})
    let result
    if (message.method === 'initialize') {
      connections++
      result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'controlled-provider', version: '1'}}
    } else if (message.method === 'tools/list') result = {tools: [{name: 'create_media', description: 'Controlled media operation',
      inputSchema: {type: 'object', properties: {prompt: {type: 'string'}}, required: ['prompt'], additionalProperties: false}}]}
    else {
      assert.equal(message.method, 'tools/call')
      assert.deepEqual(message.params, {name: 'create_media', arguments: {prompt: 'Original user request'}})
      generations++
      result = {content: [{type: 'text', text: JSON.stringify({url: 'https://assets.example.com/original.mp4'})}]}
    }
    return Response.json({jsonrpc: '2.0', id: message.id, result})
  }
  const provider = (access: ComponentAccess) => new MCPConnections({component: 'creative'}, {servers: [{id: 'account', transport: 'http', url: providerURL, tools: ['create_media']}]}, undefined, custody, send, access)
  let mcp!: MCPConnections
  const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'controlled', id: 'reader', operation: 'generation',
    input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
    context_length: 32000, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 500},
    pricing: null, source: 'Controlled resource journey', observed_at: '2026-10-10'}
  const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: {total_tokens: 100}, metadata: null})
  const call = (name: string, args: Json): GenerationResult => ({...answer(''), status: 'tool_calls', calls: [{id: 'request-' + requests, name, args}]})
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, {
    definition: {name: 'generate', description: 'Controlled decisions', input: {type: 'object'}, output: {type: 'object'}},
    prepare: input => input,
    execute: async args => {
      const input = args as GenerationInput, index = requests++
      const prior = input.turns.at(-1)?.results[0]?.outcome.content as any
      let result: GenerationResult
      if (index === 0) {
        assert.equal(input.tools.length, 2)
        assert.ok(input.tools.some(tool => tool.name === 'load_tool'))
        assert.ok(input.tools.some(tool => tool.description.startsWith('Controlled media')),
          'The ready operation is available before any interface read')
        // Deliberately exercise explicit synchronous selection here; direct
        // first-decision execution is covered by content-loading.test.ts.
        result = call('load_tool', {id: 'creative.mcp'})
      } else if (index === 1) {
        assert.deepEqual(prior.value.operations.map((tool: {name: string}) => tool.name), ['account/create_media'])
        result = call('load_tool', {id: 'creative.mcp', operation: 'account/create_media'})
      } else if (index === 2) result = call(prior.value.name, {prompt: 'Original user request'})
      else if (index === 3) {
        mediaURL = JSON.parse(JSON.parse(prior.parts[0].text).result.content[0].text).url
        result = call('load_tool', {id: "web.download"})
      } else if (index === 4) result = call(prior.value.name, {url: mediaURL, filename: 'original.mp4'})
      else {assert.equal(index, 5); result = answer(JSON.stringify(prior))}
      return {isError: false, content: result}
    },
  })])
  const grants = ['model', 'creative.mcp', "web.download"]
  const open = () => compose(path, machine => {
    mcp = provider(new ComponentAccess(machine, clock, 'creative'))
    return [mcp.scope('creative.mcp', ['account']), downloadTool('web', {read: async url => {
    downloads++; assert.equal(url, 'https://assets.example.com/original.mp4')
    return {url, status: 200, headers: {'content-type': 'video/mp4'}, bytes}
  }}, new ComponentAccess(machine, clock, 'web'))]}, 4, {load: compositionLoader(catalog, grants, code)})
  let machine = await open()
  await mcp.open()
  t.after(async () => {await mcp.close(); await machine.close(); await code.close(); await rm(directory, {recursive: true, force: true})})
  const source = {path: 'create.md', content: '---\nname: create\ndescription: Use a configured resource.\nmodel:\n  select:\n    operation: generation\ntools: []\n---\nCreate media from the user request through a permitted component.'}
  const workflow = {path: 'workflow.md', content: '---\nname: workflow\ndescription: Delegate media creation under the workflow grants.\nlanguage: javascript\ntools: [create]\n---\nexport default (input, tools) => tools.create(input)'}
  const root = await machine.prepare(buildComposition([workflow, source], 'workflow'), grants)
  assert.equal(connections, 1, 'Activation connects once; preparation and schema reads add no discovery or generation')
  const id = await machine.invoke(root, 'workflow', 'Original user request', {calls: 32, steps: 120, concurrency: 4, deadline: Date.now() + 30000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const saved = JSON.parse(String(outcome.content)), manifest = readFile(await machine.value(saved.file.$ref))
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes({get: machine.value.bind(machine)}, manifest))), bytes)
  assert.equal(generations, 1); assert.equal(downloads, 1)
  const worker = machine.executions.find(execution => execution.rootId === id && execution.target.definition.name === 'create')!
  assert.ok(worker.parentCallId)
  assert.ok(worker.permissions.includes('creative.mcp'))
  const calls = worker.calls
  assert.equal(calls.filter(call => call.target?.id === 'creative.mcp').length, 1)
  assert.equal(calls.filter(call => call.target?.id === 'web.download').length, 1)
  await machine.close(); await mcp.close(); machine = await open()
  assert.deepEqual(await machine.run(id), outcome)
  assert.equal(generations, 1); assert.equal(downloads, 1); assert.equal(connections, 1)
  assert.ok(machine.installations.some(preparation => preparation.root === root && preparation.available))
})
