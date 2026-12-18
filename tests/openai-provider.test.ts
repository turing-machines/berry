import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Logger, type LogRecord} from '../utils/log.ts'
import {get} from 'node:http'
import {createHash, randomUUID} from 'node:crypto'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {generateKeyPair, exportJWK, SignJWT} from 'jose'
import {openai} from '../adapters/models/openai/provider.ts'
import {chatGPTLogin} from '../adapters/models/openai/sign-in.ts'
import {LocalModels} from '../host/local-models.ts'
import {RuntimeHost} from '../host/runtime-host.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'
import {modelRequirement} from '../runtime/models/requirement.ts'
import {OperatorCredentials} from '../host/operator-credentials.ts'
import {readModelSettingsSpec} from '../runtime/control/call/telemetry.ts'
import type {InvocationContext} from '../runtime/control/executor.ts'

test('OpenAI discovers each account and dispatches the selected model using that same credential', async t => {
  let token = 'api-key', dispatched = 0
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token)
    assert.equal(init.redirect, 'error')
    if (String(url) === 'https://api.openai.com/v1/models') return Response.json(token === 'api-key'
      ? {data: [{id: 'ft:gpt-6.2-sol:lab:demo:1'}, {id: 'text-embedding-3-small'}, {id: 'gpt-image-demo'}]}
      : {models: [{slug: 'account-only', display_name: 'Plan model', visibility: 'list',
        supported_reasoning_levels: [{effort: 'ultra'}, {effort: 'max'}, {effort: 'low'}]}, {slug: 'hidden', visibility: 'hide'}]})
    assert.equal(String(url), 'https://api.openai.com/v1/responses')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, 'account-only')
    assert.equal(body.store, false)
    assert.equal(body.stream, true)
    assert.equal(body.reasoning?.effort, 'ultra')
    assert.equal(body.max_output_tokens, 32768)
    dispatched++
    const event = {type: 'response.completed', response: {status: 'completed', model: body.model, output: [
      {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Hello'}]}]}}
    return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}})
  })
  const models = new LocalModels(undefined, undefined, undefined, {OPENAI_API_KEY: ' \tapi-\r\nkey '})
  const {offers: keyCatalog} = await models.catalog(t.signal)
  assert.deepEqual(keyCatalog.map(row => row.kind), ['generation', 'embedding'])
  assert.equal(keyCatalog[0]!.contextTokens, 1050000)
  assert.deepEqual(readModelSettingsSpec(keyCatalog[0]!.configSchema)?.effort, ['low', 'medium', 'high', 'xhigh', 'max'])
  t.after(() => models.close())
  const [prior] = await Promise.all(keyCatalog.map(row => models.open(models.select(modelRequirement(row.kind, row))!, t.signal)))
  token = 'plan-access-token'
  await models.refresh({OPENAI_API_KEY: token})
  const {offers: planCatalog} = await models.catalog(t.signal)
  assert.deepEqual(planCatalog.map(row => row.model), ['account-only'])
  assert.deepEqual(readModelSettingsSpec(planCatalog[0]!.configSchema)?.effort, ['low', 'max', 'ultra'])
  const id = models.select(modelRequirement('generation', planCatalog[0]!))!
  const plan = await models.open(id, t.signal)
  assert.ok(plan)
  await models.refresh({OPENAI_API_KEY: token, GEMINI_API_KEY: 'unrelated'})
  assert.equal(await models.open(id, t.signal), plan)
  const ctx = {signal: t.signal, input: {instructions: 'Say hello', input: 'Hi',
    turns: [], notifications: [], tools: [], output: {type: 'string'}, config: {effort: 'ultra'}}} as unknown as InvocationContext
  const stale = await prior!.executor.execute(ctx)
  assert.equal('status' in stale && stale.status, 'failed')
  const result = await plan.executor.execute(ctx)
  assert.equal('status' in result && result.status, 'completed', JSON.stringify(result))
  assert.equal('value' in result && (result.value as {content: string}).content, 'Hello')
  assert.equal(dispatched, 1)
})

test('ChatGPT loopback validates identity, refreshes a rotating token once and revokes the saved account', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-chatgpt-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const custody = new OperatorCredentials(root, {})
  const issuer = 'https://auth.openai.com', client = 'issued-client'
  const {publicKey, privateKey} = await generateKeyPair('RS256')
  let url: URL, rejectIdentity = false, refreshes = 0, revocations = 0
  t.mock.method(globalThis, 'fetch', async (target: string | URL, init?: RequestInit) => {
    const endpoint = String(target)
    if (endpoint === issuer + '/.well-known/jwks.json') return Response.json({keys: [{...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256'}]})
    const body = new URLSearchParams(init?.body as string)
    if (endpoint.endsWith('/oauth/revoke')) {
      const primary = body.get('client_id') === client
      assert.equal(body.get('token'), primary ? 'rotated-refresh' : 'other-refresh')
      return new Response(null, {status: [403, 503][revocations++] ?? 200})
    }
    assert.equal(body.get('client_id'), client)
    assert.equal(endpoint, issuer + '/api/accounts/oauth/token')
    if (body.get('grant_type') === 'refresh_token') {
      assert.equal(body.get('refresh_token'), 'initial-refresh'); refreshes++
      return Response.json({access_token: 'renewed-access', refresh_token: 'rotated-refresh', token_type: 'Bearer', expires_in: 3600})
    }
    assert.equal(body.get('redirect_uri'), url.searchParams.get('redirect_uri'))
    assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), url.searchParams.get('code_challenge'))
    const id_token = await new SignJWT({nonce: rejectIdentity ? 'wrong' : url.searchParams.get('nonce'), email: 'test@example.com'})
      .setProtectedHeader({alg: 'RS256', kid: 'fixture'}).setAudience(client).setIssuer(issuer).setSubject('account').setExpirationTime('1h').sign(privateKey)
    return Response.json({id_token, access_token: 'first-access', refresh_token: 'initial-refresh', expires_in: 1, token_type: 'Bearer', scope: 'openid offline_access chatgpt.tokens.use.direct'})
  })
  await custody.connections(openai.key, 'model:openai', t.signal, async manager => {
    const login = async (id?: string) => {
      const attempt = await chatGPTLogin(manager.vault.storeIdentity, id ? await manager.account(id) : undefined)
      t.after(() => attempt.close())
      url = new URL(attempt.url)
      assert.equal(url.searchParams.get('client_id'), id ? client : 'dynamic_agent_client')
      const redirect = new URL(url.searchParams.get('redirect_uri')!)
      redirect.search = new URLSearchParams({state: url.searchParams.get('state')!, code: 'test-code', client_id: client}).toString()
      const status = await new Promise<number | undefined>((resolve, reject) => {
        get(redirect, {signal: t.signal, headers: {'sec-fetch-mode': 'navigate'}}, response => {
          response.resume(); response.on('end', () => resolve(response.statusCode))
        }).on('error', reject)
      })
      assert.equal(status, rejectIdentity ? 409 : 200)
      return attempt.authenticated
    }
    rejectIdentity = true
    await assert.rejects(login(), /could not be confirmed/)
    rejectIdentity = false
    const save = async (account: Awaited<ReturnType<typeof login>>) =>
      manager.change({action: 'add', label: account.label}, (await manager.list()).revision, account)
    const account = await login()
    await save(account)
    const {id} = (await manager.list()).items[0]!
    assert.deepEqual(Object.keys(await custody.environment(t.signal)), [])
    assert.deepEqual((await custody.list(t.signal)).entries, [])
    const access = (await custody.open(t.signal))[openai.key]
    assert.ok(typeof access === 'object')
    await manager.change({action: 'rename', id, label: 'Work'}, (await manager.list()).revision)
    await save({...account, client: 'other-client', subject: 'other-workspace', refresh: 'other-refresh'})
    const other = (await manager.list()).items[0]!.id
    assert.notEqual(other, id)
    await save(await login(id))
    assert.deepEqual((await manager.list()).items.map(item => [item.label, item.active]), [['Work', true], [account.label, false]])
    await assert.rejects(access.read('model:other', t.signal))
    assert.deepEqual(await Promise.all([access.read('model:openai', t.signal), access.read('model:openai', t.signal)]), ['renewed-access', 'renewed-access'])
    assert.equal(refreshes, 1)
    const remove = async (id: string) => manager.change({action: 'remove', id}, (await manager.list()).revision)
    await assert.rejects(remove(other), /Connection kept/)
    assert.equal((await manager.list()).items.length, 2)
    await remove(other)
    await assert.rejects(manager.account(other))
    await remove(id)
    assert.equal(revocations, 4)
    assert.deepEqual((await manager.vault.inspect()).entries, [])
    await assert.rejects(access.read('model:openai', t.signal))
  })
})

test('OpenAI closes nested arguments, preserves omission and reports refused proposals before execution', async t => {
  const {path, after} = await storageDirectory(t, 'berry-proposals-')
  const pkg = join(path, 'agent')
  await mkdir(pkg)
  await writeFile(join(pkg, 'agent.md'), '---\ntools: [record]\n---\nRecord entries.')
  const records: LogRecord[] = []
  const log = new Logger({level: 'debug', monotonic: () => performance.now(), timestamp: () => new Date().toISOString(),
    sink: {write(record) {records.push(record)}}})
  const value = {path: 'note', content: '\t"receipt ✓"\r\ncontent\n{"status":"failed"}\n'}
  const inputs: unknown[] = []
  const {models} = await openai.discover({identity: 'test', key: async () => 'test'}, t.signal, log, async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({data: [{id: 'gpt-6.2-astra'}]})
    const request = JSON.parse(String(init?.body))
    const [tool] = request.tools
    assert.equal(tool.strict, true)
    const item = tool.parameters.properties.entries.items
    assert.equal(item.additionalProperties, false)
    assert.deepEqual(item.required.sort(), ['label', 'replace'])
    assert.deepEqual(item.properties.replace.type, ['boolean', 'null'])
    const submit = (id: string, entries: unknown[]) => ({type: 'function_call', name: 'record', call_id: id,
      arguments: JSON.stringify({entries})})
    const receipt = request.input.find((item: {type: string}) => item.type === 'function_call_output')
    if (receipt) {
      const first = receipt.output.indexOf('\n')
      assert.deepEqual(JSON.parse(receipt.output.slice(0, first)), {status: 'completed', value: {path: value.path}})
      assert.equal(receipt.output.slice(first + 1), 'content\n' + value.content)
    }
    const output = receipt
      ? [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Recorded'}]}]
      : [submit('valid', [{label: 'first', replace: null}, {label: 'second', replace: false}]),
        submit('invalid', [{label: 'secret-payload', other: null}])]
    return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output}}) + '\n\n',
      {headers: {'content-type': 'text/event-stream'}})
  })
  const host = await RuntimeHost.open({id: 'proposals', stateDir: path, database: join(path, 'history.sqlite'), log,
    generation: models[0]!.binding, bindings: [{id: 'record', body: null, input: {type: 'object', additionalProperties: false,
      required: ['entries'], properties: {entries: {type: 'array', items: {type: 'object', additionalProperties: false,
        required: ['label'], properties: {label: {type: 'string'}, replace: {type: 'boolean'}}}}}},
      executor: {async execute(ctx) {inputs.push(ctx.input); return {status: 'completed', value}}}}]}, t.signal)
  after(() => host.close())
  const run = await host.startPackageSession({kind: 'dir', path: pkg}, 'Record', {signal: t.signal})
  assert.deepEqual(await run.wait(), {status: 'completed', value: 'Recorded'})
  assert.deepEqual(inputs, [{entries: [{label: 'first'}, {label: 'second', replace: false}]}])
  const refused = records.filter(r => r.name === 'tool.refused')
  assert.equal(refused.length, 1)
  assert.equal(refused[0]!.attributes.reason, 'schema')
  assert.equal(refused[0]!.attributes.rootId, run.sessionId)
  const executed = records.filter(r => r.name === 'tool.execute')
  assert.equal(executed.length, 1)
  const receipt = records.find(r => r.name === 'call.outcome' && r.attributes.callId === executed[0]!.attributes.callId)
  assert.equal(receipt?.attributes.bytes, Buffer.byteLength(JSON.stringify({status: 'completed', value})))
  assert.equal(JSON.stringify(records).includes('secret-payload'), false)
})

test('a lost generation connection resumes after the accepted tool result without repeating its effect', {timeout: 15000}, async t => {
  const {path, after} = await storageDirectory(t, 'berry-inference-')
  const pkg = join(path, 'agent')
  await mkdir(pkg)
  await writeFile(join(pkg, 'agent.md'), '---\ntools: [record]\n---\nRecord the change and confirm it.')
  const requests: string[] = []
  let effects = 0
  const {models} = await openai.discover({identity: 'test', key: async () => 'test'}, t.signal, undefined, async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({data: [{id: 'gpt-6.2-astra'}]})
    requests.push(String(init?.body))
    if (requests.length === 2) return new Response(new ReadableStream({
      start(controller) {controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"draft"}\n\n'))},
      pull(controller) {controller.error(Object.assign(new Error('socket closed'), {code: 'UND_ERR_SOCKET'}))},
    }), {headers: {'content-type': 'text/event-stream'}})
    if (requests.length > 2 && requests.length <= 5) {
      const code = requests.length === 5 ? 'ERR_HTTP2_STREAM_ERROR' : 'ECONNRESET'
      throw new TypeError('fetch failed', {cause: Object.assign(new Error('private transport detail'), {code})})
    }
    const output = requests.length === 1 ? [{type: 'function_call', name: 'record', call_id: 'write', arguments: '{}'}]
      : [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Recorded'}]}]
    return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output}}) + '\n\n',
      {headers: {'content-type': 'text/event-stream'}})
  })
  const host = await RuntimeHost.open({id: 'retry', stateDir: path, database: join(path, 'history.sqlite'),
    generation: models[0]!.binding, bindings: [{id: 'record', input: {type: 'object'}, output: {}, body: null,
      executor: {async execute() {effects++; return {status: 'completed', value: 'write receipt'}}}}]}, t.signal)
  after(() => host.close())
  const run = await host.startPackageSession({kind: 'dir', path: pkg}, 'Record', {signal: t.signal})
  assert.deepEqual(await run.wait(), {status: 'completed', value: 'Recorded'})
  assert.equal(effects, 1)
  assert.equal(requests.length, 6)
  assert.match(requests[1]!, /write receipt/)
  assert.equal(new Set(requests.slice(1)).size, 1)
})

test('a full media request keeps the latest image and resumes without another tool or summary call', async t => {
  const {OpenAIGeneration} = await import('../adapters/models/openai/generation.ts')
  const {assembleControl} = await import('../runtime/runtime.ts')
  const {createGenerationExecutor} = await import('../runtime/routines/generation.ts')
  const {SystemClock} = await import('../adapters/clock/system.ts')
  const requests: string[] = []
  const model = new OpenAIGeneration({model: 'test', responseModel: 'test', settings: {type: 'object'},
    inputModalities: ['text', 'image'], maxOutputTokens: 128, requestBytes: 8192, responseBytes: 8192},
  {identity: 'fixture', async key() {return 'key'}}, async (_, init) => {
    const n = requests.push(String(init?.body))
    const output = n <= 3 ? {type: 'function_call', call_id: 'p' + n, name: 'inspect', arguments: '{}'}
      : {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'done'}]}
    const event = {type: 'response.completed', response: {status: 'completed', model: 'test', output: [output]}}
    return new Response('data: ' + JSON.stringify(event) + '\n\n', {headers: {'content-type': 'text/event-stream'}})
  })
  const image = (n: number) => Buffer.alloc(3400, n).toString('base64')
  let effects = 0
  const runtime = assembleControl({id: 'media', identify: randomUUID, clock: new SystemClock(),
    limits: {receipts: 16, sessions: 1, calls: 16, dispatches: 2, cleanupMs: 100, valueBytes: 65536, io: {messages: 4, bytes: 4096}},
    bindings: [model.binding('model'),
      {id: 'work', body: {tools: ['inspect']}, imports: {inspect: 'inspect', __model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})},
      {id: 'inspect', body: null, input: {type: 'object'}, executor: {async execute() {
        const part = {raw: image(++effects), mediaType: 'image/png'}
        return {status: 'completed', value: effects === 2 ? 'landmark' : {parts: [part, part]}}
      }}},
    ]})
  t.after(() => runtime.close())
  const session = await runtime.start('work', 'start', {permissions: ['work', 'inspect', 'model'], deadline: Date.now() + 30000})
  assert.deepEqual((await session.attachment!.done).thread.call.outcome, {status: 'completed', value: 'done'})
  assert.equal(effects, 3)
  assert.equal(requests.length, 4)
  assert.equal(requests[1]!.split(image(1)).length, 2)
  const last = requests.at(-1)!
  assert.ok(last.includes('landmark') && last.includes('pruned') && !last.includes(image(1)) && last.includes(image(3)))
})

test('OpenAI honors the first terminal stream event across SDK error and response envelopes', async t => {
  const event = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n'
  const failure = (code: string | null) => ({code, message: 'private provider detail'})
  const exhausted = {...failure('credit_balance_exhausted'), type: 'insufficient_quota'}
  const scenarios = [
    {wire: Response.json({error: failure(null)}, {status: 413}), error: 'request_bytes_exceeded'},
    {wire: Response.json({error: failure('context_length_exceeded')}, {status: 413}), error: 'context_length_exceeded'},
    {wire: Response.json({error: exhausted}, {status: 429, headers: {'retry-after': '5'}}), error: 'credit_balance_exhausted'},
    {wire: 'event: error\n' + event({type: 'error', error: exhausted}), error: 'credit_balance_exhausted'},
    {wire: event({type: 'response.failed', response: {error: {...failure('untrusted_provider_detail'), type: 'insufficient_quota'}}}), error: 'insufficient_quota'},
    {wire: event({type: 'response.incomplete', response: {incomplete_details: {reason: 'max_output_tokens'}, usage: {input_tokens: 10, total_tokens: 52}}}), error: 'output_length_exceeded'},
    {wire: event({type: 'response.incomplete', response: {incomplete_details: {reason: 'content_filter'}}}), error: 'generation_refused'},
    {wire: event({type: 'response.failed', response: {error: failure('service_unavailable')}}), error: 'service_unavailable', retry: true},
    {wire: event({type: 'response.failed', response: {error: failure('context_length_exceeded')}}), error: 'context_length_exceeded'},
    {wire: 'event: error\n' + event({type: 'error', ...failure('server_error')}), error: 'server_error', retry: true},
    {wire: event({error: failure('rate_limit_exceeded')}), error: 'rate_limit_exceeded', retry: true},
    {wire: 'event: error\n' + event({type: 'error', ...failure(null)}), error: 'provider_unavailable', retry: true},
    {wire: event({type: 'error', ...failure('context_length_exceeded')}), error: 'context_length_exceeded'},
    {wire: event({error: failure('invalid_prompt')}), error: 'provider_failed'},
    {wire: event({type: 'error', ...failure('untrusted_provider_detail')}), error: 'provider_failed'},
  ]

  let wire: string | Response
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
    if (String(url) === 'https://api.openai.com/v1/models') return Response.json({data: [{id: 'gpt-6.2-astra'}]})
    return wire instanceof Response ? wire : new Response(wire, {headers: {'content-type': 'text/event-stream', 'retry-after': '5'}})
  })
  const models = new LocalModels(undefined, undefined, undefined, {OPENAI_API_KEY: 'api-key'})
  const {offers} = await models.catalog(t.signal)
  assert.equal(offers[0]!.contextTokens, 1050000)
  assert.equal(readModelSettingsSpec(offers[0]!.configSchema)?.maxOutputTokens, 128000)
  t.after(() => models.close())
  const binding = await models.open(models.select(modelRequirement('generation', offers[0]!))!, t.signal)
  assert.ok(binding)
  const {executor} = binding

  const execute = () => executor.execute({signal: t.signal, input: {
    instructions: 'Answer', input: 'Hi', turns: [], notifications: [], tools: [], output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  for (const scenario of scenarios) {
    wire = scenario.wire
    const before = Date.now()
    const result = await execute()
    assert.doesNotMatch(JSON.stringify(result), /private provider detail|untrusted_provider_detail/)
    if (scenario.retry) {
      assert.ok('retryAt' in result && result.retryAt >= before + 5000 && result.retryMode === 'temporary', scenario.error)
      assert.equal((result.failure as {error: string}).error, scenario.error)
    } else {
      assert.ok('status' in result && result.status === 'failed', scenario.error)
      assert.equal((result.value as {error: string}).error, scenario.error)
      if (scenario.error === 'output_length_exceeded') assert.deepEqual((result.value as {usage: unknown}).usage, {inputTokens: 10, totalTokens: 52})
    }
  }

  // Stream framing and repeated metadata are not part of the decoded answer.
  wire = event({type: 'response.in_progress', padding: 'x'.repeat(65536)}).repeat(128)
    + event({type: 'response.completed', response: {status: 'completed', output: [
      {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Complete'}]}]}})
    + 'event: error\n' + event(failure('server_error'))
  const result = await execute()
  assert.ok('status' in result && result.status === 'completed')
  assert.equal((result.value as {content: string}).content, 'Complete')
})

test('OpenAI projects pure string tools as native custom_tool_call on GPT-5/6+ and wraps them on older models', async t => {
  const {OpenAIGeneration} = await import('../adapters/models/openai/generation.ts')
  const tool = {id: 'files_edit', description: 'Apply patch.', input: {type: 'string', minLength: 1}, output: {type: 'object'}}
  const requests: Record<string, unknown>[] = []
  const gpt6 = new OpenAIGeneration({model: 'gpt-6.2-astra', responseModel: 'gpt-6.2-astra', settings: {type: 'object'},
    inputModalities: ['text'], maxOutputTokens: 128, requestBytes: 16384, responseBytes: 16384},
  {identity: 'fixture', async key() {return 'key'}}, async (_, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    requests.push(body)
    const output = requests.length === 1
      ? [{type: 'custom_tool_call', call_id: 'call_patch_1', name: 'files_edit', input: '*** Begin Patch\n*** End Patch'}]
      : [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Patched'}]}]
    return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output}}) + '\n\n',
      {headers: {'content-type': 'text/event-stream'}})
  })

  const first = await gpt6.execute({signal: t.signal, input: {
    instructions: 'Edit', input: 'Patch it', turns: [], notifications: [], tools: [tool], output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.ok('status' in first && first.status === 'completed')
  assert.deepEqual(requests[0]!.tools, [{type: 'custom', name: 'files_edit', description: 'Apply patch.'}])
  const firstValue = first.value as {calls: unknown[]; state: unknown; content: unknown}
  assert.deepEqual(firstValue.calls, [{id: 'call_patch_1', binding: 'files_edit', input: '*** Begin Patch\n*** End Patch'}])

  // Native signed-state turn replies with custom_tool_call_output.
  const turn = {id: 't1', notifications: [], response: {content: firstValue.content, calls: firstValue.calls, state: firstValue.state, usage: null},
    results: [{id: 'call_patch_1', outcome: {status: 'completed', value: {files: [{path: 'a.ts'}]}}}]}
  const second = await gpt6.execute({signal: t.signal, input: {
    instructions: 'Edit', input: 'Patch it', turns: [turn], notifications: [], tools: [tool], output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in second && second.status, 'completed')
  const secondInput = requests[1]!.input as Record<string, unknown>[]
  assert.ok(secondInput.some(item => item.type === 'custom_tool_call' && item.call_id === 'call_patch_1'))
  assert.ok(secondInput.some(item => item.type === 'custom_tool_call_output' && item.call_id === 'call_patch_1'))

  // Portable replay (portable: 1, null state) onto GPT-6 emits custom_tool_call + custom_tool_call_output.
  const portableTurn = {...turn, response: {...turn.response, state: null}}
  const third = await gpt6.execute({signal: t.signal, input: {
    instructions: 'Edit', input: 'Patch it', portable: 1, turns: [portableTurn], notifications: [], tools: [tool], output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in third && third.status, 'completed')
  const thirdInput = requests[2]!.input as Record<string, unknown>[]
  assert.ok(thirdInput.some(item => item.type === 'custom_tool_call' && item.call_id === 'call_p0_0' && item.input === '*** Begin Patch\n*** End Patch'))
  assert.ok(thirdInput.some(item => item.type === 'custom_tool_call_output' && item.call_id === 'call_p0_0'))

  // Older models (e.g. gpt-4.1) declare standard function tool wrapped in {input} and replay portably as function_call.
  let legacyBody: Record<string, unknown> | undefined
  const gpt4 = new OpenAIGeneration({model: 'gpt-4.1', responseModel: 'gpt-4.1', settings: {type: 'object'},
    inputModalities: ['text'], maxOutputTokens: 128, requestBytes: 16384, responseBytes: 16384},
  {identity: 'fixture', async key() {return 'key'}}, async (_, init) => {
    legacyBody = JSON.parse(String(init?.body)) as Record<string, unknown>
    const output = [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Done'}]}]
    return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output}}) + '\n\n',
      {headers: {'content-type': 'text/event-stream'}})
  })
  const fourth = await gpt4.execute({signal: t.signal, input: {
    instructions: 'Edit', input: 'Patch it', portable: 1, turns: [portableTurn], notifications: [], tools: [tool], output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in fourth && fourth.status, 'completed')
  assert.equal((legacyBody!.tools as {type: string}[])[0]!.type, 'function')
  const fourthInput = legacyBody!.input as Record<string, unknown>[]
  assert.ok(fourthInput.some(item => item.type === 'function_call' && item.call_id === 'call_p0_0'))
  assert.ok(fourthInput.some(item => item.type === 'function_call_output' && item.call_id === 'call_p0_0'))
})

test('OpenAI projects deferredTools into a hosted tool_search namespace on GPT-5.4+ and shares static prompt_cache_key across sessions', async t => {
  const {OpenAIGeneration} = await import('../adapters/models/openai/generation.ts')
  const core = {id: 'files_read', description: 'Read file.', input: {type: 'object', additionalProperties: false, required: ['path'], properties: {path: {type: 'string'}}}, output: {type: 'object'}}
  const extra = {id: 'terminal_list', description: 'List terminals.', input: {type: 'object', additionalProperties: false, properties: {}}, output: {type: 'object'}}
  const requests: Record<string, unknown>[] = []
  const gpt6 = new OpenAIGeneration({model: 'gpt-6.1-terra', responseModel: 'gpt-6.1-terra', settings: {type: 'object'},
    inputModalities: ['text'], maxOutputTokens: 128, requestBytes: 16384, responseBytes: 16384},
  {identity: 'fixture', async key() {return 'key'}}, async (_, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    requests.push(body)
    const output = requests.length === 1
      ? [
        {type: 'tool_search_call', id: 'tsc_1', call_id: null, execution: 'server', status: 'completed', arguments: {paths: ['deferred'], query: 'terminal_list'}},
        {type: 'tool_search_output', id: 'tso_1', call_id: null, execution: 'server', status: 'completed', tools: []},
        {type: 'function_call', call_id: 'call_term_1', namespace: 'deferred', name: 'terminal_list', arguments: '{}'},
      ]
      : [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'None'}]}]
    return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output}}) + '\n\n',
      {headers: {'content-type': 'text/event-stream'}})
  })

  const first = await gpt6.execute({sessionId: 'session-alpha', signal: t.signal, input: {
    instructions: 'Work', input: 'List terminals', turns: [], notifications: [], tools: [core, extra], deferredTools: ['terminal_list'],
    output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.ok('status' in first && first.status === 'completed')
  assert.deepEqual(requests[0]!.tools, [
    {type: 'function', name: 'files_read', description: 'Read file.', parameters: {type: 'object', additionalProperties: false, required: ['path'], properties: {path: {type: 'string'}}}, strict: true},
    {type: 'namespace', name: 'deferred', description: 'Additional tools (load via tool_search): terminal_list', tools: [
      {type: 'function', name: 'terminal_list', description: 'List terminals.', parameters: {type: 'object', additionalProperties: false, properties: {}, required: []}, strict: true, defer_loading: true},
    ]},
    {type: 'tool_search'},
  ])
  const firstValue = first.value as {calls: unknown[]; state: unknown; content: unknown}
  assert.deepEqual(firstValue.calls, [{id: 'call_term_1', binding: 'terminal_list', input: {}}])

  // A different session with the exact same static prefix shares prompt_cache_key.
  const otherSession = await gpt6.execute({sessionId: 'session-beta', signal: t.signal, input: {
    instructions: 'Work', input: 'Different user task', turns: [], notifications: [], tools: [core, extra], deferredTools: ['terminal_list'],
    output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in otherSession && otherSession.status, 'completed')
  assert.equal(requests[0]!.prompt_cache_key, requests[1]!.prompt_cache_key)

  // Portable replay onto GPT-6 preserves the deferred namespace on function_call; native replay preserves server search blocks.
  const turn = {id: 't1', notifications: [], response: {content: firstValue.content, calls: firstValue.calls, state: firstValue.state, usage: null},
    results: [{id: 'call_term_1', outcome: {status: 'completed', value: {terminals: []}}}]}
  const nativeReplay = await gpt6.execute({sessionId: 'session-alpha', signal: t.signal, input: {
    instructions: 'Work', input: 'List terminals', turns: [turn], notifications: [], tools: [core, extra], deferredTools: ['terminal_list'],
    output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in nativeReplay && nativeReplay.status, 'completed')
  const nativeInput = requests[2]!.input as Record<string, unknown>[]
  assert.ok(nativeInput.some(item => item.type === 'tool_search_call') && nativeInput.some(item => item.type === 'tool_search_output'))

  const portableReplay = await gpt6.execute({sessionId: 'session-alpha', signal: t.signal, input: {
    instructions: 'Work', input: 'List terminals', portable: 1, turns: [{...turn, response: {...turn.response, state: null}}],
    notifications: [], tools: [core, extra], deferredTools: ['terminal_list'], output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in portableReplay && portableReplay.status, 'completed')
  const portableInput = requests[3]!.input as Record<string, unknown>[]
  assert.ok(portableInput.some(item => item.type === 'function_call' && item.namespace === 'deferred' && item.name === 'terminal_list'))

  // Changing instructions changes prompt_cache_key; older models (gpt-4.1) flatten deferredTools without tool_search.
  let legacyBody: Record<string, unknown> | undefined
  const gpt4 = new OpenAIGeneration({model: 'gpt-4.1', responseModel: 'gpt-4.1', settings: {type: 'object'},
    inputModalities: ['text'], maxOutputTokens: 128, requestBytes: 16384, responseBytes: 16384},
  {identity: 'fixture', async key() {return 'key'}}, async (_, init) => {
    legacyBody = JSON.parse(String(init?.body)) as Record<string, unknown>
    return new Response('data: ' + JSON.stringify({type: 'response.completed', response: {status: 'completed', output: [
      {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Ok'}]}]}}) + '\n\n',
    {headers: {'content-type': 'text/event-stream'}})
  })
  const legacy = await gpt4.execute({sessionId: 'session-alpha', signal: t.signal, input: {
    instructions: 'Different', input: 'Hi', turns: [], notifications: [], tools: [core, extra], deferredTools: ['terminal_list'],
    output: {type: 'string'}, config: {},
  }} as unknown as InvocationContext)
  assert.equal('status' in legacy && legacy.status, 'completed')
  assert.notEqual(legacyBody!.prompt_cache_key, requests[0]!.prompt_cache_key)
  assert.deepEqual((legacyBody!.tools as {type: string; name: string}[]).map(tool => [tool.type, tool.name]),
    [['function', 'files_read'], ['function', 'terminal_list']])
})
