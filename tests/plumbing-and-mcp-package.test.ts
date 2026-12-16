import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import test from 'node:test'
import {Server, WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/server'
import {PublicHttp} from '../adapters/http/client.ts'
import {httpRequest} from '../adapters/http/request.ts'
import {Facilities} from '../host/facilities.ts'
import {openLocalRuntime} from '../host/local-runtime.ts'
import {RuntimeHost} from '../host/runtime-host.ts'

const mcpPkgDir = resolve(import.meta.dirname, '..', 'packages', 'mcp')

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'berry-plumbing-mcp-'))
  try {return await fn(dir)}
  finally {await rm(dir, {recursive: true, force: true}).catch(() => {})}
}

test('http.request over PublicHttp enforces policy, injects destination-bound secrets, strips cookies, and supports binary/verbs', async t => {
  const seen: {method: string; auth: string | undefined; body: string}[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      seen.push({method: req.method ?? '', auth: req.headers.authorization, body})
      if (req.url === '/binary') {
        res.writeHead(200, {'content-type': 'application/octet-stream', 'set-cookie': 'secret=1', 'x-proto': 'v1'})
        res.end(Buffer.from([0, 1, 2, 255]))
        return
      }
      res.writeHead(200, {'content-type': 'application/json', 'set-cookie': 'sid=hidden', 'mcp-session-id': 'sess-42'})
      res.end(JSON.stringify({method: req.method, echoed: body}))
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  t.after(() => new Promise<void>(r => server.close(() => r())))
  const baseUrl = `http://127.0.0.1:${(server.address() as {port: number}).port}`

  await withTempDir(async dir => {
    const pkgDir = join(dir, 'http-client')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/http-client', main: 'main.mjs#main'}))
    await writeFile(join(pkgDir, 'main.mjs'), `
      export async function main(input, ctx) {
        const res = await (await ctx.call('http_request', input)).wait()
        if (res.status !== 'completed') throw new Error(String(res.value))
        return res.value
      }
    `)

    const strictHost = await RuntimeHost.open({
      id: 'rt-http-strict',
      stateDir: join(dir, 'strict'),
      database: join(dir, 'strict.sqlite'),
      bindings: Facilities.standard([]).bindings,
    }, t.signal)
    t.after(() => strictHost.close())
    const denied = await (await strictHost.startPackageSession({kind: 'dir', path: pkgDir}, {url: baseUrl + '/test'}, {signal: t.signal})).wait()
    assert.equal(denied.status, 'failed')

    const secretValue = 'sk-top-secret-987654'
    const loopbackOp = httpRequest(new PublicHttp({allowLoopback: true}), {
      allowLoopback: true,
      async resolveSecret(name, origin) {
        assert.equal(name, 'API_TOKEN')
        assert.equal(origin, baseUrl)
        return secretValue
      },
    })
    const host = await RuntimeHost.open({
      id: 'rt-http-loopback',
      stateDir: join(dir, 'loop'),
      database: join(dir, 'loop.sqlite'),
      bindings: Facilities.standard([loopbackOp]).bindings,
    }, t.signal)
    t.after(() => host.close())

    const patchOut = await (await host.startPackageSession({kind: 'dir', path: pkgDir}, {
      url: baseUrl + '/items/1',
      method: 'PATCH',
      headers: {Authorization: {secret: 'API_TOKEN', prefix: 'Bearer '}, 'content-type': 'application/json'},
      body: '{"ok":true}',
    }, {signal: t.signal})).wait()
    assert.equal(patchOut.status, 'completed')
    const patchVal = patchOut.value as {status: number; headers: Record<string, string>; body: string}
    assert.equal(patchVal.status, 200)
    assert.equal(patchVal.headers['mcp-session-id'], 'sess-42')
    assert.equal(patchVal.headers['set-cookie'], undefined)
    assert.deepEqual(JSON.parse(patchVal.body), {method: 'PATCH', echoed: '{"ok":true}'})
    assert.equal(seen[0]?.auth, 'Bearer ' + secretValue)

    const delOut = await (await host.startPackageSession({kind: 'dir', path: pkgDir}, {url: baseUrl + '/items/1', method: 'DELETE'}, {signal: t.signal})).wait()
    assert.equal(delOut.status, 'completed')
    assert.equal(seen[1]?.method, 'DELETE')

    const binOut = await (await host.startPackageSession({kind: 'dir', path: pkgDir}, {url: baseUrl + '/binary'}, {signal: t.signal})).wait()
    assert.equal(binOut.status, 'completed')
    const binVal = binOut.value as {encoding: string; body: string; headers: Record<string, string>}
    assert.equal(binVal.encoding, 'base64')
    assert.deepEqual(Buffer.from(binVal.body, 'base64'), Buffer.from([0, 1, 2, 255]))
    assert.equal(binVal.headers['x-proto'], 'v1')
    assert.equal(binVal.headers['set-cookie'], undefined)

    const forbidden = await (await host.startPackageSession({kind: 'dir', path: pkgDir}, {url: baseUrl + '/x', headers: {Cookie: 'a=1'}}, {signal: t.signal})).wait()
    assert.equal(forbidden.status, 'failed')
  })
})

test('a session releases its background terminal even when no viewer ever attaches', async t => {
  await withTempDir(async dir => {
    const workspace = join(dir, 'workspace'), stateDir = join(dir, 'state')
    await mkdir(workspace)
    await writeFile(join(workspace, 'berry.json'), JSON.stringify({name: 'terminal-test', main: 'main.mjs#main'}))
    await writeFile(join(workspace, 'main.mjs'), `
      export async function main(input, ctx) {
        const opened = await (await ctx.call('terminal_open', {
          command: process.execPath, args: ['-e', 'process.stdin.resume()'],
        })).wait()
        if (opened.status !== 'completed') throw new Error(JSON.stringify(opened))
        return {state: opened.value.state, held: opened.value.held}
      }
    `)
    const rt = await openLocalRuntime({
      id: 'terminal-test', stateDir, workspace, database: join(stateDir, 'history.sqlite'), fullFacilities: true,
    }, t.signal)
    try {
      const out = await (await rt.host.startPackageSession({kind: 'dir', path: workspace}, {}, {signal: t.signal})).wait()
      assert.deepEqual(out, {status: 'completed', value: {state: 'running', held: false}})
      await t.waitFor(() => assert.ok(rt.host.host.runtime.idle))
      assert.equal(rt.terminals!.active, false)
    } finally {await rt.close()}
  })
})

test('computer.exec secret env + SecretGuard redaction and computer.write_stdin discard:true past 1 MiB', async t => {
  await withTempDir(async dir => {
    const workspace = join(dir, 'ws')
    const stateDir = join(dir, 'state')
    await mkdir(workspace, {recursive: true})

    const secretVal = 'BERRY_PIPE_SECRET_VALUE_XYZ123'
    const prev = process.env.TEST_PROCESS_SECRET
    process.env.TEST_PROCESS_SECRET = secretVal
    t.after(() => {
      if (prev === undefined) delete process.env.TEST_PROCESS_SECRET
      else process.env.TEST_PROCESS_SECRET = prev
    })

    const rt = await openLocalRuntime({
      id: 'rt-computer-discard',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      workspace,
    }, t.signal)
    t.after(() => rt.close())

    const pkgDir = join(dir, 'pipe-tester')
    await mkdir(pkgDir)
    await writeFile(join(pkgDir, 'berry.json'), JSON.stringify({name: 'acme/pipe-tester', main: 'main.mjs#main'}))
    await writeFile(join(pkgDir, 'main.mjs'), `
      async function run(ctx, target, args) {
        const out = await (await ctx.call(target, args)).wait()
        if (out.status !== 'completed') throw new Error(target + ': ' + JSON.stringify(out.value))
        return out.value
      }
      export async function main(input, ctx) {
        const redacted = await run(ctx, 'computer_exec', {
          command: process.execPath,
          args: ['-e', 'process.stdout.write("got:" + process.env.INJECTED + "\\\\n")'],
          environment: [{name: 'INJECTED', secret: 'TEST_PROCESS_SECRET'}],
        })

        const started = await run(ctx, 'computer_exec', {
          command: process.execPath,
          args: ['-e', 'const rl=require("readline").createInterface({input:process.stdin});rl.on("line",l=>{process.stdout.write(l+":"+"x".repeat(60000)+"\\\\n")})'],
          yield_time_ms: 0,
        })
        let cursor = started.cursor || 0
        let buf = started.stdout || ''
        let total = 0
        for (let i = 0; i < 24; i++) {
          let page = await run(ctx, 'computer_write_stdin', {
            process_id: started.process_id,
            after: cursor,
            ...(cursor > 0 ? {discard: true} : {}),
            chars: 'msg-' + i + '\\n',
            yield_time_ms: 10000,
          })
          buf += page.stdout || ''
          cursor = page.cursor
          while (!buf.includes('\\n')) {
            page = await run(ctx, 'computer_write_stdin', {
              process_id: started.process_id,
              after: cursor,
              ...(cursor > 0 ? {discard: true} : {}),
              yield_time_ms: 10000,
            })
            buf += page.stdout || ''
            cursor = page.cursor
          }
          const nl = buf.indexOf('\\n')
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          if (!line.startsWith('msg-' + i + ':')) throw new Error('Unexpected line ' + i)
          total += line.length
        }
        const ended = await run(ctx, 'computer_write_stdin', {process_id: started.process_id, terminate: true})
        return {redactedStdout: redacted.stdout, total, truncated: ended.truncated}
      }
    `)

    const out = await (await rt.host.startPackageSession({kind: 'dir', path: pkgDir}, {}, {signal: t.signal})).wait()
    assert.equal(out.status, 'completed', JSON.stringify(out))
    const val = out.value as {redactedStdout: string; total: number; truncated: boolean}
    assert.equal(val.redactedStdout.includes(secretVal), false)
    assert.equal(val.redactedStdout.includes('[secret withheld]'), true)
    assert.ok(val.total > 1_400_000, `Expected >1.4MB streamed without truncation, got ${val.total}`)
    assert.equal(val.truncated, false)
  })
})

test('berry.mcp package works end-to-end against real @modelcontextprotocol/server over Streamable HTTP and stdio (including durable restart)', async t => {
  // 1. Real Streamable HTTP MCP server using @modelcontextprotocol/server
  const httpTransports = new Map<string, WebStandardStreamableHTTPServerTransport>()
  let httpCalls = 0
  let httpDeleted = 0
  let seenAuth: string | undefined
  const httpServer = createServer(async (req, res) => {
    try {
      seenAuth = req.headers.authorization
      const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : undefined
      if (req.method === 'DELETE' && sid) {
        const existing = httpTransports.get(sid)
        if (existing) {httpTransports.delete(sid); httpDeleted++; await existing.close()}
        res.writeHead(200).end()
        return
      }
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const bodyBuf = Buffer.concat(chunks)
      const url = `http://127.0.0.1:${(httpServer.address() as {port: number}).port}${req.url ?? '/'}`
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v)
      }
      const webReq = new Request(url, {
        method: req.method ?? 'GET',
        headers,
        ...(req.method !== 'GET' && req.method !== 'HEAD' ? {body: bodyBuf} : {}),
      })
      let transport = sid ? httpTransports.get(sid) : undefined
      if (!transport) {
        if (sid) {res.writeHead(404).end('Session expired'); return}
        transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableJsonResponse: true,
          onsessioninitialized: id => {httpTransports.set(id, transport!)},
        })
        const mcp = new Server({name: 'real-http-mcp', version: '1.0.0'}, {capabilities: {tools: {}}})
        mcp.setRequestHandler('tools/list', () => ({
          tools: [{
            name: 'add',
            description: 'Add two numbers',
            inputSchema: {type: 'object', properties: {a: {type: 'number'}, b: {type: 'number'}}, required: ['a', 'b']},
          }],
        }))
        mcp.setRequestHandler('tools/call', request => {
          httpCalls++
          const args = request.params.arguments as {a: number; b: number}
          return {content: [{type: 'text', text: String(args.a + args.b)}]}
        })
        await mcp.connect(transport)
      }
      const webRes = await transport.handleRequest(webReq)
      res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()))
      const ab = await webRes.arrayBuffer()
      res.end(Buffer.from(ab))
    } catch (error) {
      res.writeHead(500).end(String(error))
    }
  })
  await new Promise<void>(r => httpServer.listen(0, '127.0.0.1', () => r()))
  t.after(async () => {
    for (const tr of httpTransports.values()) await tr.close().catch(() => {})
    await new Promise<void>(r => httpServer.close(() => r()))
  })
  const httpUrl = `http://127.0.0.1:${(httpServer.address() as {port: number}).port}/mcp`

  await withTempDir(async dir => {
    const workspace = join(dir, 'ws')
    const stateDir = join(dir, 'state')
    await mkdir(workspace, {recursive: true})

    // 2. Real Stdio MCP server script using @modelcontextprotocol/server + StdioServerTransport
    const stdioScript = join(workspace, 'stdio-mcp-server.mjs')
    const launchLog = join(workspace, 'stdio-launches.log')
    const sdkEntry = import.meta.resolve('@modelcontextprotocol/server')
    const stdioEntry = import.meta.resolve('@modelcontextprotocol/server/stdio')
    await writeFile(stdioScript, `
      import {appendFileSync} from 'node:fs'
      import {Server} from ${JSON.stringify(sdkEntry)}
      import {StdioServerTransport} from ${JSON.stringify(stdioEntry)}
      appendFileSync(${JSON.stringify(launchLog)}, process.pid + '\\n')
      let counter = 0
      const server = new Server({name: 'real-stdio-mcp', version: '1.0.0'}, {capabilities: {tools: {}}})
      server.setRequestHandler('tools/list', () => ({
        tools: [{
          name: 'bump',
          description: 'Increment stateful counter',
          inputSchema: {type: 'object', properties: {label: {type: 'string'}}, required: ['label']},
        }],
      }))
      server.setRequestHandler('tools/call', request => {
        counter++
        const label = request.params.arguments?.label ?? ''
        const envOk = process.env.MCP_KEY === 'STDIO_SECRET_TOKEN_777' ? 'auth-ok' : 'auth-missing'
        return {content: [{type: 'text', text: label + ':' + counter + ':' + envOk}]}
      })
      const transport = new StdioServerTransport()
      await server.connect(transport)
    `)

    const prevHttp = process.env.TEST_MCP_HTTP_KEY
    const prevStdio = process.env.TEST_MCP_STDIO_KEY
    process.env.TEST_MCP_HTTP_KEY = 'HTTP_SECRET_TOKEN_999'
    process.env.TEST_MCP_STDIO_KEY = 'STDIO_SECRET_TOKEN_777'
    t.after(() => {
      if (prevHttp === undefined) delete process.env.TEST_MCP_HTTP_KEY
      else process.env.TEST_MCP_HTTP_KEY = prevHttp
      if (prevStdio === undefined) delete process.env.TEST_MCP_STDIO_KEY
      else process.env.TEST_MCP_STDIO_KEY = prevStdio
    })

    // 3. Ordinary Berry agent depending on packages/mcp ("berry.mcp")
    const agentDir = join(dir, 'agent')
    await mkdir(agentDir)
    await writeFile(join(agentDir, 'berry.json'), JSON.stringify({
      name: 'acme/mcp-consumer',
      main: 'main.mjs#main',
      dependencies: {'berry.mcp': mcpPkgDir},
    }))
    await writeFile(join(agentDir, 'main.mjs'), `
      async function run(ctx, target, args) {
        const out = await (await ctx.call(target, args)).wait()
        if (out.status !== 'completed') throw new Error(target + ' [' + out.status + ']: ' + JSON.stringify(out.value))
        return out.value
      }
      export async function main(input, ctx) {
        const httpServer = {
          url: input.httpUrl,
          headers: {Authorization: {secret: 'TEST_MCP_HTTP_KEY', prefix: 'Bearer '}},
        }
        const httpTools = await run(ctx, 'berry.mcp/mcp_list', {server: httpServer})
        const sum1 = await run(ctx, 'berry.mcp/mcp_call', {server: httpServer, tool: 'add', arguments: {a: 19, b: 23}})
        const sum2 = await run(ctx, 'berry.mcp/mcp_call', {server: httpServer, tool: 'add', arguments: {a: 100, b: 5}})
        const httpClosed = await run(ctx, 'berry.mcp/mcp_close', {server: httpServer})

        const stdioServer = {
          command: process.execPath,
          args: [input.stdioScript],
          environment: [{name: 'MCP_KEY', secret: 'TEST_MCP_STDIO_KEY'}],
        }
        const stdioTools = await run(ctx, 'berry.mcp/mcp_list', {server: stdioServer})
        const bump1 = await run(ctx, 'berry.mcp/mcp_call', {server: stdioServer, tool: 'bump', arguments: {label: 'a'}})
        const bump2 = await run(ctx, 'berry.mcp/mcp_call', {server: stdioServer, tool: 'bump', arguments: {label: 'b'}})
        const stdioClosed = await run(ctx, 'berry.mcp/mcp_close', {server: stdioServer})
        return {
          httpToolNames: httpTools.tools.map(t => t.name),
          sum1: sum1.content[0].text,
          sum2: sum2.content[0].text,
          httpClosed: httpClosed.closed,
          stdioToolNames: stdioTools.tools.map(t => t.name),
          bump1: bump1.content[0].text,
          bump2: bump2.content[0].text,
          stdioClosed: stdioClosed.closed,
        }
      }
    `)

    const rt = await openLocalRuntime({
      id: 'rt-berry-mcp-e2e',
      stateDir,
      database: join(stateDir, 'history.sqlite'),
      workspace,
    }, t.signal)
    t.after(() => rt.close())

    await rt.host.deploy('acme/mcp-consumer', agentDir, t.signal)
    assert.deepEqual(rt.host.listPackages().items.map(p => p.name), ['acme/mcp-consumer'])
    const out = await (await rt.host.startPackageSession('acme/mcp-consumer', {httpUrl, stdioScript}, {signal: t.signal})).wait()
    assert.equal(out.status, 'completed', JSON.stringify(out))
    assert.deepEqual(out.value, {
      httpToolNames: ['add'],
      sum1: '42',
      sum2: '105',
      httpClosed: true,
      stdioToolNames: ['bump'],
      bump1: 'a:1:auth-ok',
      bump2: 'b:2:auth-ok',
      stdioClosed: true,
    })
    assert.equal(httpCalls, 2)
    assert.equal(httpDeleted, 1)
    assert.equal(seenAuth, 'Bearer HTTP_SECRET_TOKEN_999')
    const launches = (await readFile(launchLog, 'utf8')).trim().split('\n')
    assert.equal(launches.length, 1, 'Expected stdio MCP process to be spawned once and reused across list + 2 calls')
  })
})

test('berry.mcp recovers from HTTP 404 expired session and reattaches durable stdio MCP process across RuntimeHost restart', async t => {
  // 1. Streamable HTTP server whose active session we expire mid-flight
  const transports = new Map<string, WebStandardStreamableHTTPServerTransport>()
  let inits = 0
  const httpServer = createServer(async (req, res) => {
    const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : undefined
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const bodyBuf = Buffer.concat(chunks)
    const url = `http://127.0.0.1:${(httpServer.address() as {port: number}).port}${req.url ?? '/'}`
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
    let transport = sid ? transports.get(sid) : undefined
    if (!transport) {
      if (sid) {res.writeHead(404).end('Session expired'); return}
      inits++
      transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: id => {transports.set(id, transport!)},
      })
      const mcp = new Server({name: 'expiring-http-mcp', version: '1.0.0'}, {capabilities: {tools: {}}})
      mcp.setRequestHandler('tools/call', () => ({content: [{type: 'text', text: 'init-' + inits}]}))
      await mcp.connect(transport)
    }
    const webRes = await transport.handleRequest(new Request(url, {
      method: req.method ?? 'GET',
      headers,
      ...(req.method !== 'GET' && req.method !== 'HEAD' ? {body: bodyBuf} : {}),
    }))
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()))
    res.end(Buffer.from(await webRes.arrayBuffer()))
  })
  await new Promise<void>(r => httpServer.listen(0, '127.0.0.1', () => r()))
  t.after(async () => {
    for (const tr of transports.values()) await tr.close().catch(() => {})
    await new Promise<void>(r => httpServer.close(() => r()))
  })
  const httpUrl = `http://127.0.0.1:${(httpServer.address() as {port: number}).port}/mcp`

  await withTempDir(async dir => {
    const workspace = join(dir, 'ws')
    const stateDir = join(dir, 'state')
    await mkdir(workspace, {recursive: true})

    const stdioScript = join(workspace, 'durable-stdio.mjs')
    const launchLog = join(workspace, 'durable-launches.log')
    const sdkEntry = import.meta.resolve('@modelcontextprotocol/server')
    const stdioEntry = import.meta.resolve('@modelcontextprotocol/server/stdio')
    await writeFile(stdioScript, `
      import {appendFileSync} from 'node:fs'
      import {Server} from ${JSON.stringify(sdkEntry)}
      import {StdioServerTransport} from ${JSON.stringify(stdioEntry)}
      appendFileSync(${JSON.stringify(launchLog)}, process.pid + '\\n')
      let count = 0
      const server = new Server({name: 'durable-stdio', version: '1.0.0'}, {capabilities: {tools: {}}})
      server.setRequestHandler('tools/call', () => {
        count++
        return {content: [{type: 'text', text: 'tick-' + count}]}
      })
      await server.connect(new StdioServerTransport())
    `)

    const agentDir = join(dir, 'agent')
    await mkdir(agentDir)
    await writeFile(join(agentDir, 'berry.json'), JSON.stringify({
      name: 'acme/durable-mcp',
      main: 'main.mjs#main',
      dependencies: {'berry.mcp': mcpPkgDir},
    }))
    await writeFile(join(agentDir, 'main.mjs'), `
      async function run(ctx, target, args) {
        const out = await (await ctx.call(target, args)).wait()
        if (out.status !== 'completed') throw new Error(target + ': ' + JSON.stringify(out.value))
        return out.value
      }
      export async function main(input, ctx) {
        const httpSrv = {url: input.httpUrl}
        const stdioSrv = {command: process.execPath, args: [input.stdioScript]}
        const h1 = await run(ctx, 'berry.mcp/mcp_call', {server: httpSrv, tool: 'ping', arguments: {}})
        const s1 = await run(ctx, 'berry.mcp/mcp_call', {server: stdioSrv, tool: 'tick', arguments: {}})
        await ctx.io.write({stage: 'ready', h1: h1.content[0].text, s1: s1.content[0].text})
        const resume = await ctx.io.read()
        const h2 = await run(ctx, 'berry.mcp/mcp_call', {server: httpSrv, tool: 'ping', arguments: {}})
        const s2 = await run(ctx, 'berry.mcp/mcp_call', {server: stdioSrv, tool: 'tick', arguments: {}})
        await run(ctx, 'berry.mcp/mcp_close', {server: stdioSrv})
        return {
          h1: h1.content[0].text,
          h2: h2.content[0].text,
          s1: s1.content[0].text,
          s2: s2.content[0].text,
          resume: resume.value,
        }
      }
    `)

    const waitStatus = async (c: ReturnType<RuntimeHost['connect']>, id: string, status: string) => {
      const deadline = Date.now() + 20000
      for (;;) {
        const obs = await c.readSession(id, t.signal)
        if (obs.status === status || obs.status === 'failed') return obs
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${status}, last status: ${obs.status}`)
        await new Promise(r => setTimeout(r, 25))
      }
    }

    const dbPath = join(stateDir, 'history.sqlite')
    const rt1 = await openLocalRuntime({id: 'rt-durable-mcp', stateDir, database: dbPath, workspace}, t.signal)
    let rt1Closed = false
    t.after(async () => {if (!rt1Closed) await rt1.close().catch(() => {})})
    await rt1.host.deploy('acme/durable-mcp', agentDir, t.signal)
    const c1 = rt1.host.connect('operator', Number.MAX_SAFE_INTEGER)
    const started = await c1.startSession({binding: 'acme/durable-mcp', input: {httpUrl, stdioScript}, requestId: 'd-mcp', persist: true}, t.signal)
    const waiting = await waitStatus(c1, started.sessionId, 'waiting-for-input')
    assert.equal(waiting.status, 'waiting-for-input', JSON.stringify(waiting))
    c1.dispose()

    // Expire HTTP MCP session on server AND shut down the entire local runtime!
    for (const [id, tr] of transports) {transports.delete(id); await tr.close().catch(() => {})}
    rt1Closed = true
    await rt1.close()

    // Reopen a brand-new RuntimeHost on the exact same stateDir/database
    const rt2 = await openLocalRuntime({id: 'rt-durable-mcp', stateDir, database: dbPath, workspace}, t.signal)
    t.after(() => rt2.close())
    const c2 = rt2.host.connect('operator', Number.MAX_SAFE_INTEGER)
    t.after(() => c2.dispose())
    await c2.writeSessionInput(started.sessionId, {value: 'go', requestId: 'd-mcp-in'}, t.signal)
    const state = await waitStatus(c2, started.sessionId, 'completed')
    assert.equal(state.status, 'completed', JSON.stringify(state))
    assert.deepEqual(state.call.outcome, {
      status: 'completed',
      value: {
        h1: 'init-1',
        h2: 'init-2',
        s1: 'tick-1',
        s2: 'tick-2',
        resume: 'go',
      },
    })
    assert.equal(inits, 2)
    const launches = (await readFile(launchLog, 'utf8')).trim().split('\n')
    assert.equal(launches.length, 1, 'Expected durable stdio MCP process to survive RuntimeHost restart without respawning')
  })
})
