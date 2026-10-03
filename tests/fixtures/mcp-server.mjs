import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {ListToolsRequestSchema, CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'
import {appendFileSync} from 'node:fs'

const server = new Server({name: 'controlled-fixture', version: '1'}, {capabilities: {tools: {listChanged: true}}})
appendFileSync('launches', 'once\n')
let version = 1
const tools = () => [
  {name: 'echo', inputSchema: {type: 'object', $defs: {value: {oneOf: [{type: 'string', minLength: version}, {type: 'integer', minimum: 10}]}},
    properties: {value: {$ref: '#/$defs/value'}}, required: ['value'], additionalProperties: false},
  outputSchema: {type: 'object', properties: {value: {}}, required: ['value'], additionalProperties: false}},
  ...['change', 'uncertain', 'forbidden', 'bad_output'].map(name => ({name, inputSchema: {type: 'object', additionalProperties: false},
    ...(name === 'bad_output' ? {outputSchema: {type: 'object', properties: {count: {type: 'integer'}}, required: ['count']}} : {})})),
]
server.setRequestHandler(ListToolsRequestSchema, request => request.params?.cursor === 'remaining'
  ? {tools: tools().slice(1)} : {tools: tools().slice(0, 1), nextCursor: 'remaining'})
server.setRequestHandler(CallToolRequestSchema, async request => {
  const name = request.params.name
  appendFileSync('effects', name + '\n')
  if (name === 'uncertain') process.exit(0)
  if (name === 'change') {version++; await server.notification({method: 'notifications/tools/list_changed'})}
  if (name === 'bad_output') return {content: [{type: 'text', text: 'Complete invalid output evidence'}], structuredContent: {count: 'invalid'}}
  return {content: [{type: 'text', text: process.env.FIXTURE_SECRET ?? name}],
    structuredContent: name === 'echo' ? {value: request.params.arguments.value} : {$ref: 'sha256:' + 'a'.repeat(64)}}
})
await server.connect(new StdioServerTransport())
