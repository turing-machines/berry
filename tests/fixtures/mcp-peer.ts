import {type TestContext} from 'node:test'
import {createServer, type RequestListener} from 'node:http'
import {MCPConnection} from '../../adapters/mcp/resource.ts'

export async function mcpPeer(t: TestContext, handle: RequestListener, request: typeof fetch = fetch) {
  const http = createServer(handle)
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const bound = http.address()
  if (!bound || typeof bound === 'string') throw new Error('Expected an HTTP port')
  const resource = new MCPConnection({id: 'peer', transport: 'http',
    url: `http://127.0.0.1:${bound.port}/mcp`, tools: ['*']}, {scope: 'fixture/peer', fetch: request})
  t.after(async () => {await resource.close(); http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve()))})
  return resource
}
