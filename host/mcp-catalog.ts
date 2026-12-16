import {mcpPolicy, type MCPConfiguration} from '../adapters/mcp/configuration.ts'
import {readBoundedFile} from '../adapters/files/archive.ts'
import {decodeUtf8} from '../utils/utf8.ts'

// The operator selects the catalog. Each host grants access to its transports.
export async function configuredMCP(path: string, signal: AbortSignal): Promise<readonly MCPConfiguration[]> {
  const policy = mcpPolicy(JSON.parse(decodeUtf8(await readBoundedFile(path, 1048576, signal))))
  if (policy.connect) throw new Error('MCP configuration selects operator-owned servers')
  return policy.servers ?? []
}
