import {operation} from './fixtures/mcp.ts'
import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHash, randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {OAuthClient} from '../adapters/oauth/client.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {MCPConnectionResource} from '../components/mcp/resource.ts'
import {HostComponents} from '../composition/components.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'
import {MCPConnections} from '../components/mcp/connections.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {mcpAuthorization} from '../components/mcp/authorization.ts'
import {discoverRuntimes, inspectRuntime} from '../adapters/discovery/executables.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {ACPResource} from '../components/acp/resource.ts'
import {readACPConfiguration} from '../components/acp/configuration.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {compositionLoader} from '../composition/native.ts'
import {Communication} from '../composition/communication.ts'
import {UIHost} from '../composition/ui-host.ts'
import {instanceTools} from '../composition/instance.ts'
import {machineTool} from '../composition/machine-description.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {Agents, agentId} from '../machine/agents.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {setTimeout as delay} from 'node:timers/promises'

const signal = () => AbortSignal.timeout(15000)
async function fixture(t: TestContext, publicResult = false, metadata: 'well-known' | 'challenge' = 'well-known') {
  const directory = await mkdtemp(join(tmpdir(), 'berry-oauth-')), store = new MemoryStore(), machine = await compose(store, [], 1)
  const vault = new SecretVault('vault', join(directory, 'custody')), secrets = new Secrets(machine.state!, 'fixture-secrets')
  secrets.admit('vault', 'Isolated custody', vault)
  const destination = 'oauth:mcp:fixture', credential = 'RESOURCE_OAUTH'
  const managed = secrets.manage('fixture', [{name: credential, destination}])
  let now = Date.now(), exchanges = 0, refreshes = 0, registrations = 0, loseRefresh = false, scope = 'read', wrongIssuer = false
  let expectedRefresh = '', resource = '', rotateRefresh = true
  let calls = 0, effects = 0, rejectCall = false, rejectList = false
  let refreshGate: Promise<void> | undefined
  let exchangeGate: Promise<void> | undefined
  const codes = new Map<string, URL>(), tokens: string[] = []
  const server = createServer(async (request, response) => {
    try {
      const parts: Buffer[] = []
      for await (const part of request) parts.push(Buffer.from(part as Uint8Array))
      const text = Buffer.concat(parts).toString()
      response.setHeader('content-type', 'application/json')
      if (request.url === '/mcp') {
        if (request.method !== 'POST') {
          response.writeHead(metadata === 'challenge' ? 401 : 405,
            metadata === 'challenge' ? {'www-authenticate': `Bearer resource_metadata="${origin}/resource-metadata"`} : {}).end(); return
        }
        const message = JSON.parse(text)
        assert.equal(request.headers.authorization, 'Bearer ' + tokens.at(-1))
        if (message.id === undefined) {response.writeHead(202).end(); return}
        if (message.method === 'server/discover') {response.end(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'Legacy peer'}})); return}
        let result: unknown
        if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'oauth-fixture', version: '1'}}
        else if (message.method === 'tools/list') {
          if (rejectList) {rejectList = false; response.writeHead(401).end(); return}
          result = {tools: [{name: 'effect', inputSchema: {type: 'object'}}]}
        }
        else {
          assert.equal(message.method, 'tools/call'); calls++
          if (rejectCall) {response.writeHead(401).end(JSON.stringify({error: 'invalid_token'})); return}
          effects++; result = {content: [{type: 'text', text: publicResult ? 'Original connected-service result' : tokens.at(-1)}]}
        }
        response.end(JSON.stringify({jsonrpc: '2.0', id: message.id, result})); return
      }
      if (request.url === '/resource-metadata' || request.url?.startsWith('/.well-known/oauth-protected-resource')) {
        if (metadata === 'challenge' && request.url !== '/resource-metadata') {response.writeHead(404).end(); return}
        response.end(JSON.stringify({resource, authorization_servers: [origin]})); return
      }
      if (request.url?.startsWith('/.well-known/')) {
        response.end(JSON.stringify({issuer: wrongIssuer ? origin + '/other' : origin, authorization_endpoint: origin + '/authorize',
          token_endpoint: origin + '/token', registration_endpoint: origin + '/register', response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none']})); return
      }
      if (request.url === '/register') {
        registrations++
        response.writeHead(201).end(JSON.stringify({...JSON.parse(text), client_id: 'fixture-client'})); return
      }
      assert.equal(request.url, '/token'); assert.equal(request.method, 'POST')
      const params = new URLSearchParams(text)
      assert.equal(params.get('resource'), resource)
      assert.equal(params.get('client_id'), 'fixture-client')
      if (params.get('grant_type') === 'authorization_code') {
        exchanges++
        await exchangeGate
        const original = codes.get(params.get('code')!)
        assert.ok(original); codes.delete(params.get('code')!)
        assert.equal(params.get('redirect_uri'), original.searchParams.get('redirect_uri'))
        assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url'), original.searchParams.get('code_challenge'))
      } else {
        refreshes++
        await refreshGate
        assert.equal(params.get('grant_type'), 'refresh_token'); assert.equal(params.get('refresh_token'), expectedRefresh)
      }
      const rotating = params.get('grant_type') === 'authorization_code' || rotateRefresh
      if (rotating) expectedRefresh = 'refresh-private-' + randomUUID()
      if (params.get('grant_type') === 'refresh_token' && loseRefresh) {request.socket.destroy(); return}
      const token = 'access-private-' + randomUUID(); tokens.push(token)
      response.end(JSON.stringify({access_token: token, token_type: 'Bearer', expires_in: refreshes ? 3600 : 60,
        ...(rotating ? {refresh_token: expectedRefresh} : {}), scope}))
    } catch {response.writeHead(400).end(JSON.stringify({error: 'invalid_grant'}))}
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const bound = server.address(); assert.ok(bound && typeof bound !== 'string')
  const origin = `http://127.0.0.1:${bound.port}`; resource = origin + '/mcp'
  const configuration = {issuer: origin, resource, scopes: ['read']}, clients: OAuthClient[] = []
  const open = (custody = managed) => {const client = new OAuthClient(custody, credential, destination, configuration, fetch, () => now); clients.push(client); return client}
  const select = async () => ({store: 'vault', identity: vault.storeIdentity, revision: (await vault.inspect()).revision})
  const approve = (link: string) => {
    const url = new URL(link), code = randomUUID()
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(url.searchParams.get('resource'), resource)
    codes.set(code, url)
    return {code, state: url.searchParams.get('state')!, iss: origin}
  }
  t.after(async () => {
    await Promise.all(clients.map(client => client.close())); await machine.close(); vault.close()
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, {recursive: true, force: true})
  })
  const openImported = (name = 'IMPORTED') => {
    const client = new OAuthClient(secrets.manage('fixture', [{name, destination}]), name, destination,
      {...configuration, clientId: 'fixture-client'}, fetch, () => now)
    clients.push(client); return client
  }
  return {open, openImported, select, approve, managed, secrets, vault, store, origin, resource, directory, machine,
    counts: () => ({exchanges, refreshes, registrations}), advance: () => {now += 31000},
    loseRefresh: () => {loseRefresh = true}, scope: (value: string) => {scope = value}, wrongIssuer: () => {wrongIssuer = true}, tokens,
    rejectCall: () => {rejectCall = true}, effects: () => ({calls, effects}),
    rejectList: () => {rejectList = true},
    holdRefresh: (gate: Promise<void>) => {refreshGate = gate},
    retainRefresh: () => {rotateRefresh = false},
    holdExchange: (gate: Promise<void>) => {exchangeGate = gate},
    resourceFor: (client: OAuthClient) => new MCPConnectionResource('fixture', 'remote', {id: 'remote', transport: 'http', url: resource,
      tools: ['effect'], authorization: {secret: credential, issuer: origin, scopes: ['read']}}, undefined,
      {version: 'no-static-credentials', async use() {throw new Error('OAuth cannot fall back to static credentials')}}, fetch, client)}
}

test('OAuth login retains the selected custody before queueing', async t => {
  const f = await fixture(t), client = f.open(), selected = await f.select()
  const pending = client.begin(f.origin + '/callback', selected, signal())
  selected.identity = 'replacement-custody'
  const start = await pending
  await client.complete(f.approve(start.url), signal())
  assert.equal((await client.inspect()).status, 'ready')
})

test('OAuth callback retains the submitted code before queueing and exchange', async t => {
  const f = await fixture(t), client = f.open()
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  const parameters = f.approve(start.url), pending = client.complete(parameters, signal())
  parameters.code = randomUUID()
  await pending
  assert.equal((await client.inspect()).status, 'ready')
  assert.equal(f.counts().exchanges, 1)
})

test('OAuth import owns tokens and expiry before queueing', async t => {
  const f = await fixture(t), client = f.openImported()
  const value = {tokens: {access_token: 'original-fixture-token', token_type: 'Bearer', scope: 'read'}, expiresAt: null as number | null}
  const pending = client.import(value, null, await f.select(), signal())
  value.tokens.access_token = 'replacement-fixture-token'
  value.expiresAt = 1
  await pending
  assert.equal((await client.use(signal())).token, 'original-fixture-token')
  assert.deepEqual(f.counts(), {exchanges: 0, refreshes: 0, registrations: 0})
})

test('OAuth observation distinguishes an owned exchange from an abandoned durable intent', {timeout: 20000}, async t => {
  const f = await fixture(t), client = f.open(), gate = Promise.withResolvers<void>()
  t.after(() => gate.resolve())
  f.holdExchange(gate.promise)
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  const completion = client.complete(f.approve(start.url), signal())
  while (!f.counts().exchanges) {t.signal.throwIfAborted(); await new Promise(resolve => setTimeout(resolve, 5))}
  assert.equal((await client.inspect()).status, 'pending')
  assert.equal((await f.open().inspect()).status, 'reconnect')
  gate.resolve(); await completion
  assert.equal((await client.inspect()).status, 'ready')
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 0, registrations: 1})

  const refresh = Promise.withResolvers<void>()
  t.after(() => refresh.resolve())
  f.holdRefresh(refresh.promise); f.loseRefresh(); f.advance()
  const access = client.use(signal())
  const refused = assert.rejects(access, /refresh is unconfirmed/)
  while (!f.counts().refreshes) {t.signal.throwIfAborted(); await new Promise(resolve => setTimeout(resolve, 5))}
  assert.equal((await client.inspect()).status, 'pending')
  assert.equal((await f.open().inspect()).status, 'reconnect')
  refresh.resolve(); await refused
  assert.equal((await client.inspect()).status, 'reconnect')
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
})

test('OAuth import transfers a known client grant through custody CAS without login, replay or public tokens', async t => {
  const f = await fixture(t), source = f.open()
  const start = await source.begin(f.origin + '/callback', await f.select(), signal())
  await source.complete(f.approve(start.url), signal())
  const original = JSON.parse((await f.managed.read('RESOURCE_OAUTH', 'oauth:mcp:fixture'))!.value)
  const value = {tokens: original.tokens, expiresAt: original.expiresAt}
  const imported = f.openImported()
  assert.equal(await imported.importVersion(), null)
  await assert.rejects(source.import(value, await source.importVersion(), undefined, signal()), /original OAuth client/)
  await imported.import(value, null, await f.select(), signal())
  assert.equal((await imported.inspect()).status, 'ready')
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 0, registrations: 1})
  const admitted = await imported.use(signal()), firstVersion = await imported.importVersion()
  assert.equal(admitted.token, original.tokens.access_token)
  assert.notEqual(admitted.grant, original.id)
  await assert.rejects(imported.import(value, null, undefined, signal()), /custody changed/)
  f.advance()
  const refreshed = await imported.use(signal(), admitted.grant)
  assert.equal(refreshed.grant, admitted.grant)
  assert.notEqual(refreshed.token, admitted.token)
  await assert.rejects(imported.import(value, firstVersion, undefined, signal()), /custody changed/)
  assert.deepEqual(await f.openImported().use(signal(), admitted.grant), refreshed)
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
  const observation = JSON.stringify([await imported.inspect(), await f.secrets.snapshot()])
  for (const token of f.tokens) assert.equal(observation.includes(token), false)
  await imported.disconnect(signal())
  await assert.rejects(imported.use(signal(), admitted.grant), /original ready grant/)

  const rejected = f.openImported('REFUSED')
  for (const invalid of [
    {...value, expiresAt: NaN},
    {...value, tokens: {...value.tokens, scope: 'write'}},
    {...value, tokens: {...value.tokens, access_token: 'private-token\nheader'}},
    {tokens: {access_token: 'private-token', token_type: 'Bearer', scope: 'read'}, expiresAt: 1},
  ]) {
    await assert.rejects(rejected.import(invalid, null, await f.select(), signal()), error => {
      assert.ok(error instanceof Error); assert.doesNotMatch(error.message, /private-token/); return true
    })
    assert.equal(await rejected.importVersion(), null)
  }
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
})

test('Confirmed refresh without a replacement retains the original credential across restart', async t => {
  const f = await fixture(t), client = f.open()
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  const original = await client.use(signal())
  f.retainRefresh(); f.advance()
  const refreshed = await client.use(signal(), original.grant)
  assert.notEqual(refreshed.token, original.token)
  const reopened = f.open()
  await reopened.rejected(refreshed.grant, refreshed.token, signal())
  const second = await reopened.use(signal(), original.grant)
  assert.notEqual(second.token, refreshed.token)
  assert.equal(second.grant, original.grant)
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 2, registrations: 1})
})

test('The shared resource channel imports only the configured format and does not expose token values', async t => {
  const f = await fixture(t), source = f.open()
  const start = await source.begin(f.origin + '/callback', await f.select(), signal())
  await source.complete(f.approve(start.url), signal())
  const original = JSON.parse((await f.managed.read('RESOURCE_OAUTH', 'oauth:mcp:fixture'))!.value)
  const name = 'CHANNEL_IMPORT', destination = 'oauth:mcp:fixture'
  const owner = mcpAuthorization('fixture', {servers: [{id: 'remote', transport: 'http', url: f.resource, tools: [],
    authorization: {secret: name, issuer: f.origin, clientId: 'fixture-client', scopes: ['read']}}]},
    f.secrets.manage('fixture', [{name, destination}]), new SystemClock(), new Map([['remote', {label: 'Import fixture', description: 'Explicit fixture export',
      decode(value) {return JSON.parse(value)}}]]))
  t.after(() => owner.channel.close!())
  const observation = await owner.channel.read(signal()) as any
  assert.equal(observation.connections[0].import.version, null)
  const value = {action: 'import', connection: 'remote', credential: JSON.stringify({tokens: original.tokens, expiresAt: original.expiresAt}),
    version: null, store: await f.select()}
  const result = await owner.channel.send!(value, signal()) as any
  assert.equal(result.connections[0].status, 'ready')
  assert.ok(result.connections[0].import.version)
  assert.doesNotMatch(JSON.stringify(result), /access_token|refresh_token|fixture-client|private-/)
  await assert.rejects(owner.channel.send!(value, signal()), /custody changed/)
  const changed = {...value, version: null as string | null}, pending = owner.channel.send!(changed, signal())
  changed.version = result.connections[0].import.version
  await assert.rejects(pending, /custody changed/)
  assert.equal((await owner.clients.get('remote')!.use(signal())).token, original.tokens.access_token)
  await owner.channel.send!({action: 'disconnect', connection: 'remote'}, signal())
  assert.equal((await owner.channel.read(signal()) as any).connections[0].status, 'disconnected')
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 0, registrations: 1})
})

test('two ACP conversations reuse a connected OAuth service through captured Berry tools without sharing credentials or replaying revoked work', {skip: process.platform !== 'linux', timeout: 60000}, async t => {
  let close = async () => {}
  t.after(() => close()) // Close native owners before the OAuth fixture removes their workspace.
  const f = await fixture(t, true), client = f.open(), clock = new SystemClock(), code = new JavaScript()
  const pending = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(pending.url), signal())
  let connections!: MCPConnections
  const directory = join(f.directory, 'workspace'), home = join(f.directory, 'native-home'), bin = join(f.directory, 'bin')
  await Promise.all([mkdir(directory), mkdir(home), mkdir(bin)])
  const workspace = new Workspace(directory)
  await writeFile(join(bin, 'controlled-acp'), '#!' + process.execPath + '\n' + await readFile(new URL('./fixtures/acp-peer.mjs', import.meta.url), 'utf8'), {mode: 0o700})
  const scope = {platform: process.platform, paths: [bin], workspace: workspace.root}
  const profiles = [{id: 'controlled', title: 'Independent ACP peer', commands: {linux: ['controlled-acp']}, args: []}]
  const discovered = await discoverRuntimes(profiles, scope, signal())
  const runtime = await inspectRuntime(discovered.candidates[0]!, scope, profiles, signal())
  const config = readACPConfiguration({runtime, cwd: workspace.root, home, seconds: 30,
    session: {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}})
  const computer = new LocalComputerResource('computer', {PATH: process.env.PATH!}, clock, undefined, undefined, join(f.directory, 'owners'), workspace)
  const permissions = ['acp.session', 'creative.mcp', "machine.call.read", "machine.call.send", "machine.call.cancel", "machine.user.request", "machine.user.terminal", "machine.ui.unpublish",
    "machine.ui.publish", "machine.instance.read", "machine.instance.send", "machine.instance.state.read", "machine.instance.state.write", "machine.catalog.read"]
  let resource!: ACPResource, ui!: UIHost
  const runs: Promise<unknown>[] = []
  const machine = await compose(new MemoryStore(), async machine => {
    connections = new MCPConnections({component: 'creative'}, {servers: [{id: 'remote', transport: 'http', url: f.resource,
      tools: ['effect'], authorization: {secret: 'RESOURCE_OAUTH', issuer: f.origin, scopes: ['read']}}]}, undefined,
      {version: 'no-fallback', async use() {throw Error('No credential handoff')}}, fetch, new ComponentAccess(machine, clock, 'creative'), new Map([['remote', client]]))
    await connections.open()
    resource = new ACPResource('acp', computer, config, workspace.root, machine.state!, undefined, clock, workspace, machine.retain.bind(machine))
    ui = new UIHost(machine, clock)
    return [resource.sessionBinding, connections.scope('creative.mcp', ['remote']),
      machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(), components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()}),
      ...new Communication(machine, clock, permissions).bindings, ...ui.bindings, ...instanceTools(machine, ui.instanceScope)]
  }, 8, {clock, load: compositionLoader(new ModelCatalog([]), permissions, code)})
  close = async () => {await machine.close(); await resource.close(); await Promise.allSettled(runs); await ui.close(); await connections.close(); await computer.close(); await workspace.close(); await code.close()}
  const sources = await Promise.all(['conversation'].map(async name => ({path: name + '.md', content: await readFile(new URL('../bundles/acp/' + name + '.md', import.meta.url), 'utf8')})))
  const packageBytes = packageBundle(buildComposition(sources, 'conversation', [], permissions.filter(id => id !== 'creative.mcp' && id !== 'acp.session').concat('acp.session')),
    {name: 'test/connected-harness', version: '1'}, {conversation: {entry: 'conversation', title: 'Connected harness', description: 'Controlled OAuth witness'}})
  for (const name of ['alpha', 'beta', 'ungranted']) {
    const granted = permissions.filter(id => name !== 'ungranted' || id !== 'creative.mcp')
    const root = await machine.prepare(packageBytes, granted, {'acp.session': 'acp.session'})
    await machine.selectInstallation(name, 0, root)
  }
  const agents = new Agents(machine, {limits: {calls: 128, steps: 1024, concurrency: 4, timeout: 45000}}, clock)
  const ids = []
  for (const agent of agents.list()) {const id = await agents.open(agent.id); ids.push({id, granted: agent.id !== agentId('ungranted', 'conversation')}); runs.push(machine.run(id).catch(() => {}))}
  const responses = async (id: string) => (await machine.read(id, 0, 100)).records.filter(record => record.direction === 'output')
    .flatMap(record => {const value = record.content as any; return value?.type === 'response.completed' ? [value.response.content as string] : []})
  const wait = async (id: string, count: number) => {
    const end = Date.now() + 15000
    while ((await responses(id)).length < count && Date.now() < end) await delay(10)
    const found = await responses(id); assert.equal(found.length, count, JSON.stringify(machine.inspect(id))); return found.at(-1)!
  }
  f.advance()
  await Promise.all(ids.map(async ({id, granted}) => {
    await machine.send(id, {id: 'first', content: 'berry-resource:creative.mcp'})
    assert.match(await wait(id, 1), granted ? /Original connected-service result/ : /Resource call refused/)
    const children = machine.inspect(id).calls
    assert.equal(children.filter(call => call.target?.id === 'creative.mcp').length, granted ? 1 : 0)
  }))
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
  assert.deepEqual(f.effects(), {calls: 2, effects: 2})
  await client.disconnect(signal())
  const id = ids.find(item => item.granted)!.id
  await machine.send(id, {id: 'after-disconnect', content: 'berry-resource:creative.mcp'})
  assert.match(await wait(id, 2), /Resource (unavailable|call refused)/)
  assert.deepEqual(f.effects(), {calls: 2, effects: 2}, 'Revocation and reopening cannot replay an effect')
  const evidence = JSON.stringify(await machine.export()) + await readFile(join(home, 'native.log'), 'utf8')
  for (const token of f.tokens) assert.equal(evidence.includes(token), false)
  assert.doesNotMatch(evidence, /refresh-private-|code_verifier/)
})

test('OAuth uses real managed custody, PKCE and resource indicators; concurrent refresh preserves the original grant', async t => {
  const f = await fixture(t), client = f.open()
  assert.equal((await client.inspect()).status, 'disconnected')
  await client.discoverResource(signal())
  const start = await client.begin(f.origin + '/callback', await f.select(), signal()), callback = f.approve(start.url)
  assert.equal((await client.inspect()).status, 'pending')
  await assert.rejects(client.complete({...callback, state: 'wrong-state'}, signal()), /pending/)
  assert.equal(f.counts().exchanges, 0)
  await client.complete(callback, signal())
  await assert.rejects(client.complete(callback, signal()), /pending/)
  const original = await client.use(signal())
  f.advance()
  const concurrent = await Promise.all(Array.from({length: 6}, () => client.use(signal(), original.grant)))
  assert.ok(concurrent.every(value => value.grant === original.grant && value.token === concurrent[0]!.token))
  assert.notEqual(concurrent[0]!.token, original.token)
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
  await client.close()
  const restored = f.open()
  await restored.rejected(original.grant, original.token, signal())
  assert.deepEqual(await restored.use(signal(), original.grant), concurrent[0])
  assert.equal(f.counts().refreshes, 1, 'A late rejection of the old token cannot invalidate refreshed access')
  const records = []; for await (const record of f.store.read()) records.push(record)
  const publicData = JSON.stringify([records, await f.secrets.snapshot(), await restored.inspect()])
  const encrypted = await readFile(join(f.directory, 'custody', 'vault'))
  for (const token of f.tokens) {assert.equal(publicData.includes(token), false); assert.equal(encrypted.includes(Buffer.from(token)), false)}
  assert.equal(publicData.includes('code_verifier'), false); assert.equal(publicData.includes('refresh-private-'), false)
  await restored.disconnect(signal())
  await assert.rejects(restored.use(signal(), original.grant), /original ready grant/)
  assert.equal(f.counts().refreshes, 1)
})

test('header-only OAuth discovery completes login and one MCP effect through the original managed grant', async t => {
  const f = await fixture(t, true, 'challenge'), client = f.open()
  await client.discoverResource(signal())
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  const original = await client.use(signal()), resource = f.resourceFor(client)
  t.after(() => resource.close())
  await resource.open(signal())
  const catalog = await resource.discover(signal())
  const result = await resource.call({tool: 'effect', catalog: catalog.contracts.effect!, arguments: {}}, signal())
  assert.equal(result.isError, false)
  assert.deepEqual(f.effects(), {calls: 1, effects: 1})
  assert.equal((await client.use(signal())).grant, original.grant)
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
  const publicData = JSON.stringify([result, await f.machine.export(), await client.inspect()])
  for (const token of f.tokens) assert.equal(publicData.includes(token), false)
})

test('public connection observations follow the original OAuth owner without refreshing, connecting or disclosing credentials', async t => {
  const f = await fixture(t), client = f.open()
  const connections = new MCPConnections({component: 'fixture'}, {servers: [{id: 'remote', transport: 'http', url: f.resource,
    tools: [], authorization: {secret: 'RESOURCE_OAUTH', issuer: f.origin, scopes: ['read']}}]}, undefined,
  {version: 'fixture', async use() {throw new Error('Public reads cannot obtain credentials')}},
  async () => {throw new Error('Public reads cannot contact the provider')}, new ComponentAccess(f.machine, new SystemClock(), 'fixture'), new Map([['remote', client]]))
  t.after(() => connections.close())
  const read = async () => (await connections.observe(signal()) as any).connections[0]
  assert.equal((await read()).authorization.status, 'disconnected')
  const pending = await client.begin(f.origin + '/callback', await f.select(), signal())
  assert.equal((await read()).authorization.status, 'pending')
  await client.complete(f.approve(pending.url), signal())
  const before = f.counts(), saved = await Array.fromAsync(f.store.read())
  const connected = await read()
  assert.equal(connected.authorization.status, 'ready')
  assert.equal(connected.state, 'configured', 'A retained grant is not an opened transport')
  assert.deepEqual(connected.permittedTools, [])
  assert.deepEqual(connections.resources, [])
  f.advance(); await read()
  assert.deepEqual(f.counts(), before, 'Reading after token expiry cannot refresh credentials')
  assert.deepEqual(await Array.fromAsync(f.store.read()), saved, 'Observation is read-only')
  const evidence = JSON.stringify(connected)
  assert.ok(f.tokens.every(token => !evidence.includes(token)))
  assert.doesNotMatch(evidence, /RESOURCE_OAUTH|refresh-private/)
  await client.disconnect(signal())
  assert.equal((await read()).authorization.status, 'disconnected')
})

test('independent OAuth owners cannot both refresh one selected grant after reading the same ready revision', async t => {
  const f = await fixture(t), original = f.open()
  const start = await original.begin(f.origin + '/callback', await f.select(), signal())
  await original.complete(f.approve(start.url), signal()); f.advance()
  const held = await f.managed.read('RESOURCE_OAUTH', 'oauth:mcp:fixture')
  const gate = Promise.withResolvers<void>(); f.holdRefresh(gate.promise)
  const owner = () => {
    let first = true
    return f.open({...f.managed, async read(...args) {
      if (first) {first = false; return held}
      return f.managed.read(...args)
    }})
  }
  const calls = [owner().use(signal()), owner().use(signal())]
  const results = Promise.allSettled(calls)
  const stopped = Promise.withResolvers<void>()
  for (const call of calls) void call.catch(() => stopped.resolve())
  try {
    await Promise.race([stopped.promise, new Promise<void>((_, reject) => {
      const timeout = setTimeout(() => reject(new Error('Both owners entered the same pending refresh')), 1000)
      void stopped.promise.then(() => clearTimeout(timeout))
    })])
  } finally {gate.resolve(); await results}
  assert.equal(f.counts().refreshes, 1)
  assert.equal((await results).filter(result => result.status === 'fulfilled').length, 1)
  assert.equal((await f.open().inspect()).status, 'ready')
})

test('lost rotating refresh acknowledgement persists uncertainty and restart cannot replay the old refresh token', async t => {
  const f = await fixture(t), client = f.open()
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  f.advance(); f.loseRefresh()
  await assert.rejects(client.use(signal()), /not replayed/)
  assert.equal((await client.inspect()).status, 'reconnect')
  await client.close()
  await assert.rejects(f.open().use(signal()), /original ready grant/)
  assert.deepEqual(f.counts(), {exchanges: 1, refreshes: 1, registrations: 1})
})

test('OAuth refuses wrong issuer, expanded scopes and a new grant used through an old resource', async t => {
  const f = await fixture(t), client = f.open()
  let start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  const original = await client.use(signal())
  start = await client.begin(f.origin + '/callback', undefined, signal())
  await client.complete(f.approve(start.url), signal())
  await assert.rejects(client.use(signal(), original.grant), /original ready grant/)
  const current = await client.use(signal())
  assert.notEqual(current.grant, original.grant)
  f.scope('read write'); f.advance()
  await assert.rejects(client.use(signal()), /not replayed/)
  f.wrongIssuer()
  await assert.rejects(client.begin(f.origin + '/callback', undefined, signal()), /could not be prepared/)
  assert.equal(f.counts().exchanges, 2)
})

test('lost custody acknowledgements recover the committed value without a second code exchange', async t => {
  const f = await fixture(t)
  const client = f.open({...f.managed, async replace(...args) {
    await f.managed.replace(...args)
    throw new Error('Controlled lost store acknowledgement')
  }})
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  assert.equal((await client.inspect()).status, 'ready')
  assert.equal(f.counts().exchanges, 1)
})

test('real MCP requests retain OAuth grant identity across refresh and a 401 cannot replay a Tool', async t => {
  const f = await fixture(t), client = f.open()
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  const resource = f.resourceFor(client); t.after(() => resource.close())
  await resource.open(signal())
  const catalog = await resource.discover(signal()), identity = resource.identity
  f.advance()
  const result = await resource.call({tool: 'effect', catalog: catalog.contracts.effect!, arguments: {}}, signal())
  assert.equal(result.isError, false); assert.equal(resource.identity, identity)
  assert.equal(f.counts().refreshes, 1)
  assert.match(JSON.stringify(result), /secret withheld/)
  assert.ok(f.tokens.every(token => !JSON.stringify(result).includes(token)))
  f.rejectCall()
  await assert.rejects(resource.call({tool: 'effect', catalog: catalog.contracts.effect!, arguments: {}}, signal()), /effects may have occurred/)
  assert.deepEqual(f.effects(), {calls: 2, effects: 1})
  assert.equal(f.counts().refreshes, 1, 'An unauthorized effect cannot trigger token refresh and request replay')
  await client.disconnect(signal())
  await assert.rejects(f.resourceFor(client).open(signal()), /original ready grant/)
  assert.deepEqual(f.effects(), {calls: 2, effects: 1})
})

test('Control retries rejected OAuth discovery after one refresh of the same grant', async t => {
  const f = await fixture(t), client = f.open(), clock = new SystemClock()
  const start = await client.begin(f.origin + '/callback', await f.select(), signal())
  await client.complete(f.approve(start.url), signal())
  const connections = new MCPConnections({component: 'fixture'}, {servers: [{id: 'remote', transport: 'http', url: f.resource,
    tools: ['effect'], authorization: {secret: 'RESOURCE_OAUTH', issuer: f.origin, scopes: ['read']}}]}, undefined,
    {version: 'no-static-credentials', async use() {throw new Error('No static fallback')}}, fetch, new ComponentAccess(f.machine, clock, 'fixture'), new Map([['remote', client]]))
  t.after(() => connections.close())
  await connections.open()
  const binding = connections.scope('resource', ['remote']), target = operation(binding, 'effect').target
  f.rejectList(); connections.resources[0]!.invalidate()
  f.machine.supply([binding, {id: 'main', version: '1', definition: {name: 'main', description: 'One original effect'},
    step: ({state, results}) => state === null ? {state: true, consume: [], calls: [{target, args: {}}]}
      : {state, consume: results.map(r => r.id), calls: [], result: results[0]!.outcome}}])
  const id = await f.machine.start('main', undefined, ['resource'], {calls: 8, steps: 8, concurrency: 1, deadline: Date.now() + 20000})
  assert.equal((await f.machine.run(id)).status, 'completed')
  assert.deepEqual(f.effects(), {calls: 1, effects: 1})
  assert.equal(f.counts().refreshes, 1)
  assert.equal(f.machine.inspect(id).calls[0]!.attempts!.length, 1)
  assert.ok(f.tokens.every(token => !JSON.stringify(f.machine.inspect(id)).includes(token)))
})

test('configured MCP OAuth publishes callbacks through the real host and isolates two selected grants', async t => {
  const f = await fixture(t), root = join(f.directory, 'hosted-custody'), workspace = join(root, 'workspace')
  await mkdir(workspace, {recursive: true})
  const configuration = {packages: [{package: 'berry/vault@1'}, {package: 'berry/mcp@5', config: {servers: ['first', 'second'].map(id => ({
    id, transport: 'http', url: f.resource, tools: ['effect'], authorization: {secret: 'OAUTH_' + id, issuer: f.origin, scopes: ['read']},
  }))}}], capabilities: []}
  const store = new MemoryStore(), machine = await compose(store, [], 1)
  const owner = await new HostComponents({workspace, state: join(root, 'machine'), environment: {}}, undefined, configuration).open()
  let host: Host | undefined
  t.after(async () => {await host?.close(); await owner.close(); await machine.close()})
  await owner.bind(machine, [], {version: 'fixture', entries: () => []})
  const channels = owner.channels(machine), oauth = channels.find(channel => channel.name.startsWith('mcp-auth-'))!
  assert.ok(oauth?.callback, JSON.stringify(await channels.find(channel => channel.name === 'components')!.read(signal())))
  const secrets = channels.find(channel => channel.name === 'secrets')!
  const initial = await secrets.read(signal()) as SecretsSnapshot, selected = initial.stores[0]!
  const token = randomUUID().replaceAll('-', '')
  host = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}, new SystemClock(), channels)
  const url = await host.listen()
  const connect = async (connection: string) => {
    const latest = (await secrets.read(signal()) as SecretsSnapshot).stores[0]!
    const result = await oauth.send({action: 'connect', connection, redirectUri: url + `/resources/${oauth.name}/callback`,
      store: {store: selected.id, identity: selected.identity, revision: latest.revision}}, signal()) as {url: string}
    const parameters = f.approve(result.url), callback = new URL(new URL(result.url).searchParams.get('redirect_uri')!)
    for (const [key, value] of Object.entries(parameters)) callback.searchParams.set(key, value)
    const response = await fetch(callback)
    assert.equal(response.status, 200, await response.text())
  }
  await connect('first'); await connect('second')
  const projection = await oauth.read(signal()) as {connections: {id: string; status: string}[]}
  assert.deepEqual(projection.connections.map(c => c.status), ['ready', 'ready'])
  const snapshot = await secrets.read(signal()) as SecretsSnapshot
  assert.deepEqual(snapshot.entries.map(e => e.name).sort(), ['OAUTH_first', 'OAUTH_second'])
  await oauth.send({action: 'disconnect', connection: 'first'}, signal())
  assert.deepEqual((await oauth.read(signal()) as typeof projection).connections.map(c => c.status), ['disconnected', 'ready'])
  const evidence = JSON.stringify([await Array.fromAsync(store.read()), snapshot, projection])
  assert.ok(f.tokens.every(value => !evidence.includes(value)))
  assert.equal(f.counts().refreshes, 0, 'Reading setup and disconnecting never refresh another grant')
})
