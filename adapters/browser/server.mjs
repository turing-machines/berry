import {existsSync} from 'node:fs'
import {dirname} from 'node:path'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js'
import {bundledBrowsers, bundledChromium} from './distribution.ts'

// The shipped Node and browser belong to the same immutable release.
const browserRoot = bundledBrowsers(dirname(process.execPath))
const bundled = existsSync(browserRoot)
if (bundled) process.env.PLAYWRIGHT_BROWSERS_PATH = browserRoot
const {chromium} = await import('playwright-core')
const {default: {createConnection}} = await import('@playwright/mcp')
const executablePath = bundled ? bundledChromium(browserRoot, chromium.executablePath()) : chromium.executablePath()
const maxContexts = (() => {
  const n = Number(process.env.BERRY_BROWSER_MAX_CONTEXTS ?? 16)
  return Number.isSafeInteger(n) && n >= 1 && n <= 64 ? n : 16
})()

// Publish the operands consumed by each Playwright tab action. Berry validates
// this exact discovered schema before dispatch through the scoped MCP connection.
function normalizeTools(tools) {
  return tools.map(tool => {
    const inputSchema = structuredClone(tool.inputSchema)
    if (Array.isArray(inputSchema.required)) {
      inputSchema.required = inputSchema.required.filter(key => !Object.hasOwn(inputSchema.properties[key], 'default'))
    }
    if (tool.name === 'browser_tabs') {
      const {action, index, url} = inputSchema.properties
      return {...tool, inputSchema: {type: 'object', oneOf: action.enum.map(value => {
        const properties = {action: {const: value}}
        if (value === 'select' || value === 'close') properties.index = index
        if (value === 'new') properties.url = url
        return {type: 'object', properties, required: value === 'select' ? ['action', 'index'] : ['action'], additionalProperties: false}
      })}}
    }
    return {...tool, inputSchema}
  })
}

let cachedTools
async function listTools() {
  if (cachedTools) return cachedTools
  const schemaServer = await createConnection({browser: {browserName: 'chromium', isolated: false}},
    async () => {throw new Error('Schema discovery does not launch Chromium')})
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await schemaServer.connect(serverTransport)
  const client = new Client({name: 'berry-browser-schema', version: '1'})
  try {
    await client.connect(clientTransport)
    cachedTools = normalizeTools((await client.listTools()).tools)
    return cachedTools
  } finally {
    await client.close().catch(() => {})
    await schemaServer.close().catch(() => {})
  }
}

// One shared Chromium process hosts isolated Playwright BrowserContexts keyed
// by the host-supplied (sessionId, threadId) scope so parallel threads never
// share tabs, cookies, storage or active-tab focus.
let browser, openingBrowser
const contexts = new Map()
let closing = false

function ensureBrowser() {
  if (closing) return Promise.reject(new Error('Browser server is closing'))
  if (browser?.isConnected()) return Promise.resolve(browser)
  return openingBrowser ??= chromium.launch({
    headless: true, executablePath,
    ...(process.platform === 'linux' ? {args: ['--no-sandbox', '--disable-dev-shm-usage']} : {}),
  }).then(launched => {
    browser = launched
    launched.once('disconnected', () => {
      if (browser === launched) browser = undefined
      contexts.clear()
    })
    return launched
  }).finally(() => {openingBrowser = undefined})
}

async function closePeer(peer) {
  await peer.client.close().catch(() => {})
  await peer.server.close().catch(() => {})
  await peer.context.close().catch(() => {})
}

function acquireContext(scope) {
  const existing = contexts.get(scope)
  if (existing) return existing
  if (contexts.size >= maxContexts) return null
  const opening = (async () => {
    const active = await ensureBrowser()
    const context = await active.newContext()
    if (closing) {
      await context.close().catch(() => {})
      throw new Error('Browser server is closing')
    }
    const peerServer = await createConnection({browser: {browserName: 'chromium', isolated: false}}, async () => context)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await peerServer.connect(serverTransport)
    const client = new Client({name: 'berry-browser', version: '1'})
    await client.connect(clientTransport)
    const peer = {context, server: peerServer, client}
    context.once('close', () => {
      if (contexts.get(scope) === opening) contexts.delete(scope)
    })
    return peer
  })().catch(error => {
    if (contexts.get(scope) === opening) contexts.delete(scope)
    throw error
  })
  contexts.set(scope, opening)
  return opening
}

async function releasePrefix(prefix) {
  const matched = [...contexts.entries()].filter(([key]) => key === prefix || key.startsWith(prefix))
  for (const [key] of matched) contexts.delete(key)
  await Promise.allSettled(matched.map(async ([, pending]) => {
    const peer = await pending.catch(() => undefined)
    if (peer) await closePeer(peer)
  }))
}

let shutdown
function closeAll() {
  if (shutdown) return shutdown
  closing = true
  return shutdown = (async () => {
    const all = [...contexts.values()]
    contexts.clear()
    await Promise.allSettled(all.map(async pending => {
      const peer = await pending.catch(() => undefined)
      if (peer) await closePeer(peer)
    }))
    const running = browser ?? await openingBrowser?.catch(() => undefined)
    browser = undefined
    await running?.close().catch(() => {})
  })()
}

const server = new Server({name: 'berry-browser', version: '1'}, {capabilities: {tools: {}}})
server.setRequestHandler(ListToolsRequestSchema, async () => ({tools: await listTools()}))
server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const raw = request.params._meta?.berryScope
  const scope = typeof raw === 'string' && raw.length > 0 && raw.length <= 512 ? raw : 'default'
  const pending = acquireContext(scope)
  if (!pending) {
    return {isError: true, content: [{type: 'text', text: 'Browser context limit reached. Wait for other threads or sessions to finish before opening another browser.'}]}
  }
  const peer = await pending
  return peer.client.callTool({name: request.params.name, arguments: request.params.arguments}, undefined, {signal: extra.signal, timeout: 60000})
})
server.fallbackNotificationHandler = async notification => {
  if (notification.method !== 'notifications/berry/release') return
  const prefix = notification.params?.prefix
  if (typeof prefix === 'string' && prefix.length > 0 && prefix.length <= 512) await releasePrefix(prefix)
}

const transport = new StdioServerTransport()
transport.onclose = () => {void closeAll().finally(() => process.exit(0))}
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => {void closeAll().finally(() => process.exit(0))})
await server.connect(transport)
