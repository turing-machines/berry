const PROTOCOL_VERSION = '2025-03-26'
const CLIENT_INFO = {name: 'berry.mcp', version: '1.0.0'}
const STATE_KEY = 'berry.mcp.connections'
const DEFAULT_TIMEOUT_MS = 30000
const STDIO_LIFETIME_MS = 900000

const environmentSchema = {
  type: 'array',
  items: {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
      name: {type: 'string', minLength: 1},
      value: {type: 'string'},
      secret: {type: 'string'},
    },
  },
}

const serverSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    url: {type: 'string', minLength: 1},
    headers: {
      type: 'object',
      additionalProperties: {
        oneOf: [
          {type: 'string'},
          {
            type: 'object',
            required: ['secret'],
            additionalProperties: false,
            properties: {secret: {type: 'string', minLength: 1}, prefix: {type: 'string'}},
          },
        ],
      },
    },
    command: {type: 'string', minLength: 1},
    args: {type: 'array', items: {type: 'string'}},
    cwd: {type: 'string', minLength: 1},
    environment: environmentSchema,
    timeoutMs: {type: 'integer', minimum: 1, maximum: 120000},
  },
}

async function invoke(ctx, target, input) {
  const handle = await ctx.call(target, input)
  const outcome = await handle.wait()
  if (outcome.status !== 'completed') {
    const msg = typeof outcome.value === 'string' ? outcome.value : JSON.stringify(outcome.value)
    throw new Error(target + ': ' + msg)
  }
  return outcome.value
}

function serverKey(server) {
  if (typeof server.url === 'string' && server.url) return 'http:' + server.url
  if (typeof server.command === 'string' && server.command) {
    return 'stdio:' + JSON.stringify([server.command, server.args || [], server.cwd || ''])
  }
  throw new Error('MCP server requires either url (Streamable HTTP) or command (stdio)')
}

async function readConnections(ctx) {
  const res = await invoke(ctx, 'state_read', {key: STATE_KEY})
  const map = res && res.value && typeof res.value === 'object' ? {...res.value} : {}
  return {map, version: res && typeof res.version === 'number' ? res.version : 0}
}

async function writeConnections(ctx, map, version) {
  await invoke(ctx, 'state_write', {key: STATE_KEY, value: map, version})
}

function parseSseMessages(body) {
  const messages = []
  const blocks = body.split(/\r?\n\r?\n/)
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/)
    const data = []
    for (let j = 0; j < lines.length; j++) {
      if (lines[j].startsWith('data:')) data.push(lines[j].slice(5).trimStart())
    }
    if (!data.length) continue
    const payload = data.join('\n').trim()
    if (!payload || payload === '[DONE]') continue
    messages.push(JSON.parse(payload))
  }
  return messages
}

function extractRpcResult(messages, targetId) {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (!msg || typeof msg !== 'object') continue
    if (msg.id !== targetId) continue
    if (msg.error) {
      const code = msg.error.code !== undefined ? ' (' + msg.error.code + ')' : ''
      throw new Error((msg.error.message || 'MCP error') + code)
    }
    return msg.result
  }
  throw new Error('MCP server returned no JSON-RPC response for id ' + targetId)
}

async function httpPost(ctx, server, sessionId, payload) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(server.headers || {}),
  }
  if (sessionId) headers['mcp-session-id'] = sessionId
  return await invoke(ctx, 'http_request', {
    url: server.url,
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    timeoutMs: server.timeoutMs || DEFAULT_TIMEOUT_MS,
  })
}

function parseHttpBody(res) {
  const ct = (res.headers && res.headers['content-type'] || '').toLowerCase()
  if (ct.includes('text/event-stream')) return parseSseMessages(res.body || '')
  const trimmed = (res.body || '').trim()
  if (!trimmed) return []
  const parsed = JSON.parse(trimmed)
  return Array.isArray(parsed) ? parsed : [parsed]
}

async function openHttp(ctx, server) {
  const initRes = await httpPost(ctx, server, null, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO},
  })
  if (initRes.status < 200 || initRes.status >= 300) {
    throw new Error('MCP HTTP initialize failed: HTTP ' + initRes.status + ' ' + (initRes.body || '').slice(0, 200))
  }
  extractRpcResult(parseHttpBody(initRes), 1)
  const sessionId = initRes.headers && initRes.headers['mcp-session-id'] || null
  const notifyRes = await httpPost(ctx, server, sessionId, {jsonrpc: '2.0', method: 'notifications/initialized'})
  if (notifyRes.status < 200 || notifyRes.status >= 300) {
    throw new Error('MCP HTTP notifications/initialized failed: HTTP ' + notifyRes.status)
  }
  return {kind: 'http', url: server.url, sessionId, nextId: 2}
}

async function stdioSend(ctx, conn, chars, waitMs) {
  const req = {
    process_id: conn.process_id,
    after: conn.cursor,
    yield_time_ms: waitMs,
  }
  if (conn.cursor > 0) req.discard = true
  if (chars) req.chars = chars
  const page = await invoke(ctx, 'computer_write_stdin', req)
  if (page.stdout) conn.buffer += page.stdout
  conn.cursor = page.cursor
  return page
}

async function stdioReadResponse(ctx, conn, targetId, timeoutMs, firstPage) {
  const maxPolls = Math.ceil(timeoutMs / DEFAULT_TIMEOUT_MS) + 16
  let page = firstPage
  for (let attempt = 0; attempt < maxPolls; attempt++) {
    let nl = conn.buffer.indexOf('\n')
    while (nl >= 0) {
      const line = conn.buffer.slice(0, nl).replace(/\r$/, '').trim()
      conn.buffer = conn.buffer.slice(nl + 1)
      if (line) {
        const msg = JSON.parse(line)
        if (msg && msg.id === targetId) {
          if (msg.error) {
            const code = msg.error.code !== undefined ? ' (' + msg.error.code + ')' : ''
            throw new Error((msg.error.message || 'MCP error') + code)
          }
          return msg.result
        }
      }
      nl = conn.buffer.indexOf('\n')
    }
    if (page && page.state !== 'running' && !page.more) {
      const detail = page.stderr ? ': ' + page.stderr.trim() : ''
      throw new Error('MCP stdio server exited (code ' + page.exitCode + ')' + detail)
    }
    page = await stdioSend(ctx, conn, null, Math.min(timeoutMs, DEFAULT_TIMEOUT_MS))
  }
  throw new Error('MCP stdio request timed out waiting for response id ' + targetId)
}

async function stdioRequest(ctx, conn, method, params, timeoutMs) {
  const id = conn.nextId++
  const payload = {jsonrpc: '2.0', id, method}
  if (params !== undefined) payload.params = params
  const firstPage = await stdioSend(ctx, conn, JSON.stringify(payload) + '\n', Math.min(timeoutMs, DEFAULT_TIMEOUT_MS))
  return await stdioReadResponse(ctx, conn, id, timeoutMs, firstPage)
}

async function openStdio(ctx, server) {
  const spawnReq = {
    command: server.command,
    yield_time_ms: 0,
    timeout: STDIO_LIFETIME_MS,
  }
  if (server.args) spawnReq.args = server.args
  if (server.cwd) spawnReq.cwd = server.cwd
  if (server.environment) spawnReq.environment = server.environment
  const started = await invoke(ctx, 'computer_exec', spawnReq)
  const conn = {
    kind: 'stdio',
    process_id: started.process_id,
    cursor: started.cursor || 0,
    buffer: started.stdout || '',
    nextId: 1,
  }
  const timeoutMs = server.timeoutMs || DEFAULT_TIMEOUT_MS
  await stdioRequest(ctx, conn, 'initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: CLIENT_INFO,
  }, timeoutMs)
  await stdioSend(ctx, conn, JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n', 0)
  return conn
}

async function request(ctx, server, method, params) {
  const key = serverKey(server)
  const {map, version} = await readConnections(ctx)
  let conn = map[key] ? {...map[key]} : null
  const timeoutMs = server.timeoutMs || DEFAULT_TIMEOUT_MS

  if (typeof server.url === 'string' && server.url) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!conn || conn.kind !== 'http') conn = await openHttp(ctx, server)
      const id = conn.nextId++
      const body = {jsonrpc: '2.0', id, method}
      if (params !== undefined) body.params = params
      const res = await httpPost(ctx, server, conn.sessionId, body)
      if (attempt === 0 && res.status === 404 && conn.sessionId) {
        conn = null
        continue
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error('MCP HTTP ' + method + ' failed: HTTP ' + res.status + ' ' + (res.body || '').slice(0, 200))
      }
      map[key] = conn
      await writeConnections(ctx, map, version)
      return extractRpcResult(parseHttpBody(res), id)
    }
  }

  if (!conn || conn.kind !== 'stdio') {
    conn = await openStdio(ctx, server)
  }
  const result = await stdioRequest(ctx, conn, method, params, timeoutMs)
  map[key] = conn
  await writeConnections(ctx, map, version)
  return result
}

export async function mcp_list(input, ctx) {
  const result = await request(ctx, input.server, 'tools/list', {})
  return {tools: Array.isArray(result && result.tools) ? result.tools : []}
}

mcp_list.description = 'Initialize (if needed) and list tools exposed by a stdio or Streamable HTTP MCP server.'
mcp_list.input = {
  type: 'object',
  required: ['server'],
  additionalProperties: false,
  properties: {server: serverSchema},
}

export async function mcp_call(input, ctx) {
  const params = {name: input.tool, arguments: input.arguments || {}}
  return await request(ctx, input.server, 'tools/call', params)
}

mcp_call.description = 'Invoke a tool on a stdio or Streamable HTTP MCP server, reusing the initialized session.'
mcp_call.input = {
  type: 'object',
  required: ['server', 'tool'],
  additionalProperties: false,
  properties: {
    server: serverSchema,
    tool: {type: 'string', minLength: 1},
    arguments: {type: 'object'},
  },
}

export async function mcp_close(input, ctx) {
  const key = serverKey(input.server)
  const {map, version} = await readConnections(ctx)
  const conn = map[key]
  if (!conn) return {closed: false}
  delete map[key]
  await writeConnections(ctx, map, version)
  if (conn.kind === 'stdio') {
    await invoke(ctx, 'computer_write_stdin', {process_id: conn.process_id, terminate: true})
  } else if (conn.kind === 'http' && conn.sessionId) {
    try {
      await invoke(ctx, 'http_request', {
        url: conn.url,
        method: 'DELETE',
        headers: {'mcp-session-id': conn.sessionId, ...(input.server.headers || {})},
      })
    } catch {}
  }
  return {closed: true}
}

mcp_close.description = 'Terminate a stdio MCP server process or close a Streamable HTTP MCP session.'
mcp_close.input = {
  type: 'object',
  required: ['server'],
  additionalProperties: false,
  properties: {server: serverSchema},
}
