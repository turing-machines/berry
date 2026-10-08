import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {TEIEmbeddingResource} from '../components/tei/resource.ts'
import {teiDescriptor, readTEIConfiguration} from '../components/tei/configuration.ts'
import {teiConfiguration, teiInfo, teiResponse} from './fixtures/embeddings.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {modelBindingVersion} from '../machine/models/resource.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Usage} from '../machine/usage.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {immutable, type Json} from '../machine/memory/value.ts'

const call = (id: string) => ({id, signal: AbortSignal.timeout(10000)})
const access = () => ({identity: 'controlled-access', signal: new AbortController().signal})
const input = {space: teiDescriptor('tei', teiConfiguration).embedding.space, purpose: 'document', texts: ['first', 'second']}

test('TEI keeps pipeline compatibility independent of endpoint and custody identity', () => {
  const first = new TEIEmbeddingResource('tei', teiConfiguration, undefined, access())
  const second = new TEIEmbeddingResource('another', {...teiConfiguration, url: 'https://other.example'}, undefined, {...access(), identity: 'another-account'})
  assert.equal(first.descriptor.embedding.space, second.descriptor.embedding.space)
  assert.notEqual(modelBindingVersion(first), modelBindingVersion(second))
  for (const change of [{query_prefix: 'new: '}, {pipeline_revision: 'changed'}, {revision: 'c'.repeat(40)}, {dimensions: 3}, {dtype: 'float16'}])
    assert.notEqual(teiDescriptor('tei', {...teiConfiguration, model: {...teiConfiguration.model, ...change}}).embedding.space, input.space)
  assert.equal(teiDescriptor('tei', {...teiConfiguration, model: {...teiConfiguration.model, max_inputs: 2}}).embedding.space, input.space)
  for (const url of ['http://remote.example', 'https://user:password@remote.example', 'https://remote.example/path?key=forbidden',
    'https://remote.example/path#fragment', 'https://remote.example/path/%2fother', 'https://remote.example//ambiguous'])
    assert.throws(() => readTEIConfiguration({...teiConfiguration, url}))
  for (const url of ['https://models.lan/services/embeddings', 'https://192.168.50.10:8443/team/tei/', 'https://provider.example/tenants/one/tei']) {
    const selected = readTEIConfiguration({...teiConfiguration, url})
    assert.equal(selected.url, url.replace(/\/$/, ''))
    const resource = new TEIEmbeddingResource('tei', selected, undefined, access())
    assert.equal(resource.descriptor.embedding.space, first.descriptor.embedding.space)
    assert.notEqual(modelBindingVersion(resource), modelBindingVersion(first))
  }
})

test('official SDK sends one explicit ordered batch; server drift and invalid results retain their observations', async t => {
  const previous = {key: process.env.OPENAI_API_KEY, headers: process.env.OPENAI_CUSTOM_HEADERS}
  process.env.OPENAI_API_KEY = 'controlled-ambient-key'
  process.env.OPENAI_CUSTOM_HEADERS = 'X-Ambient-Trap: controlled-header'
  t.after(() => {
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.key
    if (previous.headers === undefined) delete process.env.OPENAI_CUSTOM_HEADERS; else process.env.OPENAI_CUSTOM_HEADERS = previous.headers
  })
  let mode = 'ready', reads = 0
  const submissions: unknown[] = []
  const server = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, undefined, 'Unauthenticated local use must not inherit ambient OpenAI credentials')
    assert.equal(request.headers['x-ambient-trap'], undefined)
    response.setHeader('content-type', 'application/json')
    if (request.url === '/services/tei/info') {
      reads++; response.end(JSON.stringify({...teiInfo, ...(mode === 'drift' ? {model_sha: 'c'.repeat(40)} : {}), ...(mode === 'truncate' ? {auto_truncate: true} : {})})); return
    }
    assert.equal(request.url, '/services/tei/v1/embeddings')
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    submissions.push(JSON.parse(Buffer.concat(chunks).toString()))
    response.end(JSON.stringify(mode === 'invalid' ? {...teiResponse, data: [{...teiResponse.data[0], index: 0}, {...teiResponse.data[1], index: 0}]} : teiResponse))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const resource = new TEIEmbeddingResource('tei', {...teiConfiguration, url: 'http://127.0.0.1:' + (server.address() as {port: number}).port + '/services/tei/'}, undefined, access())
  const binding = new ModelCatalog([resource]).bindings[0]!
  assert.ok('tool' in binding)
  assert.equal((await binding.tool.execute({...input, space: 'retained-different-space'}, call('wrong-space'))).isError, true)
  assert.equal(reads, 0)
  const result = await binding.tool.execute(input, call('documents'))
  assert.deepEqual(result, {isError: false, content: {space: input.space, purpose: 'document', vectors: [[1, 0], [0, 1]],
    observation: {info: teiInfo, response: teiResponse}, usage: teiResponse.usage}})
  await binding.tool.execute({...input, purpose: 'query'}, call('queries'))
  assert.deepEqual(submissions, [
    {model: teiInfo.served_model_name, input: ['document: first', 'document: second'], dimensions: 2, encoding_format: 'float'},
    {model: teiInfo.served_model_name, input: ['query: first', 'query: second'], dimensions: 2, encoding_format: 'float'},
  ])
  for (const changed of ['drift', 'truncate']) {mode = changed; assert.equal((await binding.tool.execute(input, call(changed))).isError, true)}
  assert.equal(submissions.length, 2)
  mode = 'invalid'
  const invalid = await binding.tool.execute(input, call(mode))
  assert.equal(invalid.isError, true)
  assert.match(JSON.stringify(invalid), /invalid_embedding_response/)
  assert.deepEqual((invalid.content as {observation: {response: Json}}).observation.response,
    {...teiResponse, data: [{...teiResponse.data[0], index: 0}, {...teiResponse.data[1], index: 0}]})
})

test('TEI rechecks custody, preserves uncertainty and never retries or redirects a dispatched request', async t => {
  const history = await History.open(new MemoryStore(), () => 'tei-uncertainty'), state = new State(history), usage = new Usage(state, history.revision)
  t.after(() => history.close())
  let authorized = true, requests = 0
  const lifetime = new AbortController()
  const resource = new TEIEmbeddingResource('tei', teiConfiguration, 'fixture-key', {identity: 'key-one', signal: lifetime.signal,
    async authorize() {if (!authorized) throw new Error('Custody changed')}}, async (url, options) => {
    assert.equal(options?.redirect, 'error'); assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer fixture-key')
    if (String(url).endsWith('/info')) return Response.json(teiInfo)
    requests++; throw new Error('Response lost after accepted input')
  })
  const binding = new ModelCatalog([resource], [], usage).bindings[0]!; assert.ok('tool' in binding)
  authorized = false
  assert.equal((await binding.tool.execute(input, call('no-access'))).isError, true)
  assert.equal((await usage.read() as {unknown: number}).unknown, 0)
  authorized = true
  await assert.rejects(binding.tool.execute(input, call('lost')), /inference may have run/)
  assert.equal(requests, 1); assert.equal(binding.tool.recover, undefined)
  assert.equal((await usage.read() as {unknown: number}).unknown, 1)
  const restored = new ModelCatalog([resource], [], new Usage(state, history.revision)).bindings[0]!; assert.ok('tool' in restored)
  assert.equal((await restored.tool.execute(input, call('lost'))).isError, true)
  lifetime.abort()
  assert.equal((await restored.tool.execute(input, call('closed'))).isError, true)
  assert.equal(requests, 1)
  assert.deepEqual(immutable(resource.descriptor), resource.descriptor)
})
