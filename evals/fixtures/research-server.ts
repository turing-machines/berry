import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {z} from 'zod'
import {PublicHttp} from '../../adapters/http/client.ts'
import {readableHTML} from '../../adapters/http/html.ts'
import {serperSearch} from './serper.ts'

const key = process.env.SERPER_API_KEY
if (!key) throw new Error('The research server requires a Serper credential')
const server = new McpServer({name: 'research', version: '1'})
const http = new PublicHttp()
const text = (value: string) => ({content: [{type: 'text' as const, text: value}]})

server.registerTool('search', {description: 'Search primary technical documentation.', inputSchema: {query: z.string().min(1).max(4096)}},
  async ({query}, {signal}) => {
    const {results} = await serperSearch(key, query, 5, signal)
    if (!results.length) throw new Error('The search returned no sources')
    return text(JSON.stringify(results))
  })
server.registerTool('read_page', {description: 'Read a public primary source.', inputSchema: {url: z.string().url()}},
  async ({url}, {signal}) => {
    return http.stream(url, AbortSignal.any([signal, AbortSignal.timeout(25000)]), async (head, body) => {
      if (head.status !== 200) throw new Error('Reading ' + url + ' returned HTTP ' + head.status)
      // Long specification pages only contribute a bounded excerpt to the model context.
      const chunks: Buffer[] = []
      let remaining = 4194304
      for await (const chunk of body) {
        chunks.push(chunk.subarray(0, remaining))
        remaining -= chunks.at(-1)!.length
        if (!remaining) break
      }
      const excerpt = readableHTML(Buffer.concat(chunks).toString('utf8'), head.url).slice(0, 12000)
      if (!excerpt.trim()) throw new Error('Source page has no readable text')
      return text(JSON.stringify({url: head.url, text: excerpt}))
    })
  })
await server.connect(new StdioServerTransport())
