import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {documentValidator} from '../machine/control/schema-document.ts'
import {encode} from '../machine/memory/value.ts'

for (const version of ['2025-11-25', '2026-07-28']) test(`scoped MCP ${version} publishes enforceable foreign schemas and sends their original arguments to the admitted parent`, {timeout: 10000}, async t => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../adapters/mcp/delegation-worker.ts', import.meta.url))], {stdio: ['pipe', 'pipe', 'pipe']})
  let stderr = ''; child.stderr.on('data', chunk => {stderr += chunk.toString()})
  const exit = new Promise(resolve => child.once('exit', resolve)), lines = createInterface({input: child.stdout})[Symbol.asyncIterator]()
  t.after(async () => {
    child.stdin.end()
    await Promise.race([exit, delay(1500)])
    if (child.exitCode === null && child.signalCode === null) {child.kill('SIGTERM'); await exit}
    assert.equal(stderr, '')
  })
  const schema = {type: 'object', $defs: {value: {type: 'string', minLength: 2, 'x-display-order': 1}},
    properties: {value: {$ref: '#/$defs/value'}, literal: {const: {$ref: '#/instance-data'}}}, required: ['value'], additionalProperties: false}
  const draft7 = {$schema: 'http://json-schema.org/draft-07/schema#', type: 'object',
    properties: {values: {type: 'array', items: [{type: 'integer'}, {type: 'string'}], additionalItems: false}}, required: ['values']}
  child.stdin.write(JSON.stringify({type: 'configure', tools: [
    {name: 'foreign', description: 'Captured foreign Tool', input: {type: 'object', document: encode(schema)}},
    {name: 'draft7', description: 'Original dialect', input: {type: 'object', document: encode(draft7)}},
    {name: 'native', description: 'Captured scalar Tool', input: {type: 'string'}},
    {name: 'optional', description: 'Optional JSON input'},
  ]}) + '\n')
  const announcement = await lines.next()
  assert.equal(announcement.done, false, 'Worker must admit the complete valid catalog before advertising readiness')
  const ready = JSON.parse(announcement.value!)
  const headers: Record<string, string> = {'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + ready.token}
  const request = async (id: number, method: string, params: unknown) => {
    if (version === '2026-07-28') {
      headers['MCP-Protocol-Version'] = version; headers['Mcp-Method'] = method
      if (method === 'tools/call') headers['Mcp-Name'] = (params as {name: string}).name
      else delete headers['Mcp-Name']
      params = {...params as object, _meta: {
      'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': {name: 'Independent schema reader', version: '1'}}}
    }
    const response = await fetch(ready.url, {method: 'POST', headers, body: JSON.stringify({jsonrpc: '2.0', id, method, params}), signal: t.signal})
    const session = response.headers.get('mcp-session-id'); if (session) headers['Mcp-Session-Id'] = session
    return response.json()
  }
  const opened = await (version === '2026-07-28' ? request(0, 'server/discover', {})
    : request(0, 'initialize', {protocolVersion: version, clientInfo: {name: 'Independent schema reader', version: '1'}, capabilities: {}}))
  assert.ok(opened.result, JSON.stringify(opened))
  const listing = await request(1, 'tools/list', {})
  assert.ok(listing.result, JSON.stringify(listing))
  const listed = listing.result.tools
  const [foreign, originalDialect, native, optional] = listed
  assert.equal(foreign.inputSchema.properties.input.document, undefined)
  const validate = documentValidator(encode(foreign.inputSchema)), input = {value: 'valid', literal: {$ref: '#/instance-data'}}
  assert.equal(validate({input}), null)
  assert.match(validate({input: {value: 'x'}})!, /fewer than 2/)
  assert.match(validate({input, extra: true})!, /additional/)
  const tuple = documentValidator(encode(originalDialect.inputSchema))
  assert.equal(tuple({input: {values: [1, 'two']}}), null)
  assert.notEqual(tuple({input: {values: ['wrong', 'two']}}), null)
  assert.equal(documentValidator(encode(native.inputSchema))({input: 'scalar'}), null)
  assert.equal(documentValidator(encode(optional.inputSchema))({}), null)
  const refused = await request(2, 'tools/call', {name: 'foreign', arguments: {input: {value: 'x'}}})
  assert.equal(refused.error.code, -32602)
  const called = request(3, 'tools/call', {name: 'foreign', arguments: {input}})
  const proposal = JSON.parse((await lines.next()).value!)
  assert.equal(proposal.id, '1', 'Invalid input never reached the parent')
  assert.deepEqual(proposal.args, input)
  const outcome = {status: 'completed', content: {value: 'Original accepted result'}}
  child.stdin.write(JSON.stringify({type: 'result', id: proposal.id, outcome}) + '\n')
  assert.deepEqual(JSON.parse((await called).result.content[0].text), outcome)
})
