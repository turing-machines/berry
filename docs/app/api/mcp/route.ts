import {createMcpHandler, McpServer} from '@modelcontextprotocol/server'
import {registerSearchTool, registerSourceTools} from 'fumadocs-core/mcp'
import {source, docsLlms, search} from '@/lib/source'

const handler = createMcpHandler(() => {
  const mcp = new McpServer({name: 'berry-docs', version: '1.0.0'}, {capabilities: {tools: {listChanged: false}}})
  registerSourceTools(mcp, source, docsLlms)
  registerSearchTool(mcp, search)
  return mcp
})

export async function GET(request: Request) { return handler.fetch(request) }
export async function POST(request: Request) { return handler.fetch(request) }
export async function DELETE(request: Request) { return handler.fetch(request) }
