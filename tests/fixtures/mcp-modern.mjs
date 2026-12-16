import {Server} from '@modelcontextprotocol/server'
import {serveStdio} from '@modelcontextprotocol/server/stdio'
import {appendFileSync} from 'node:fs'

appendFileSync('launches', 'once\n')
serveStdio(() => {
  const server = new Server({name: 'modern-stdio-fixture', version: '1'}, {capabilities: {tools: {}}})
  server.setRequestHandler('tools/list', () => ({tools: [{name: 'echo', inputSchema: {type: 'object',
    properties: {value: {type: 'integer'}}, required: ['value'], additionalProperties: false}}], ttlMs: 60000, cacheScope: 'private'}))
  server.setRequestHandler('tools/call', request => {
    appendFileSync('effects', request.params.name + '\n')
    return {content: [{type: 'text', text: process.env.FIXTURE_SECRET ?? 'Original modern stdio response'}], structuredContent: request.params.arguments}
  })
  return server
}, {legacy: 'reject'})
