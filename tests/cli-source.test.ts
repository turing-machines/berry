import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test, type TestContext} from 'node:test'
import {createServer, type RequestListener} from 'node:http'
import {once} from 'node:events'
import {Pty} from '../adapters/computer/pty.ts'
import {Berry} from '../sdk/client/api.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {runHost} from './fixtures/run-host.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'
import {cliInvocation, runCli, selectRuntime, terminalLine} from './fixtures/cli-process.ts'

function terminalCLI(env: NodeJS.ProcessEnv, args: string[], rows = 24) {
  const environment = {...process.env, ...env, BERRY_AUTO_UPDATE: '0', TERM: 'xterm-256color', PAGER: 'less'}
  const [command, argv] = cliInvocation(environment, args)
  return new Pty({command, args: argv, cwd: process.cwd(), timeout: 15000, bytes: 65536, terminal: {cols: 100, rows}},
    environment, new SystemClock())
}

test('a direct file export receives the selected attachment in its input slot', async t => {
  const {path} = await storageDirectory(t, 'berry-file-')
  const source = join(path, 'read.mjs')
  await writeFile(source, 'export function inspect(input) { return input.file?.$ref ?? null }')
  const result = await runCli([source + '#inspect', '--input', '{"file":null}', '--files',
    JSON.stringify([{at: '/file', path: source}]), '--json'], {BERRY_CONFIG_DIR: path}, {signal: t.signal})
  assert.equal(result.code, 0, result.errors)
  assert.match(JSON.parse(result.output), /^sha256:[a-f0-9]{64}$/)
})

test('a named Python tool compiles and model access is required to run its caller', {skip: process.platform === 'win32', timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-terminal-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const env = {BERRY_CONFIG_DIR: directory, OPENROUTER_API_KEY: 'private-test-key', BERRY_LOG: ''}
  const source = join(directory, 'MAIN.md')
  // A named Python export also needs the compiler's Python helper in the installed CLI.
  await writeFile(join(directory, 'count.py'), 'def count(text: str) -> int:\n    return len(text.split())\n')
  await writeFile(source, '---\ninputSchema: {}\ntools: [./count.py#count]\n---\nCount the words.')
  const named = await runCli(['check', source, '--json'], env, {signal: t.signal})
  assert.equal(named.code, 0, named.errors)
  const refused = await runCli([source, '--json'], {...env, OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', BERRY_MODEL_PROVIDER: ''}, {input: 'Hello', signal: t.signal})
  assert.equal(refused.code, 1)
  assert.match(refused.errors, /berry runtime models/)
})

test('separate CLI processes can reconnect and finish the same remote session', {timeout: 30000}, async t => {
  const stop = new AbortController(), listening = Promise.withResolvers<string>()
  const deadline = Date.now() + 25000
  let executions = 0, identity = 0
  const running = runHost({extensions: [], requestBytes: 32768,
    authenticate: token => token === 'test' ? {scope: 'client', entries: ['echo'], permissions: ['echo'], deadline} : undefined,
    configure: () => ({id: 'fixture', identify: () => 'cli-test-' + ++identity, clock: new SystemClock(), limits: {receipts: 8, sessions: 2, calls: 4,
      dispatches: 2, cleanupMs: 1000, valueBytes: 32768, io: {messages: 2, bytes: 1024}},
    bindings: [{id: 'echo', body: null, executor: {release: async () => {}, execute: async ctx => {
      executions++
      const message = await ctx.io.read()
      if (!message.done) await ctx.io.write(message.value)
      await ctx.io.read()
      return {status: 'completed', value: ctx.input}
    }}}]})}, stop.signal, listening.resolve)
  t.after(async () => {stop.abort(); await running})
  const url = await Promise.race([listening.promise, running.then(() => {throw new Error('Host closed before listening')})])
  const env = {BERRY_CONFIG_DIR: (await storageDirectory(t, 'berry-cli-endpoint-')).path, BERRY_SERVER_TOKEN: 'test'}
  await selectRuntime(env, url)
  const cli = (...args: string[]) => runCli(args, env, {signal: t.signal})
  const start = ['run', 'echo', '--background', '--input', '41', '--request-id', 'one', '--json']
  const first = await cli(...start), replay = await cli(...start)
  assert.equal(first.code, 0, first.errors)
  assert.deepEqual(replay, first)
  const {sessionId: id} = JSON.parse(first.output)
  const human = await cli(...start.filter(arg => arg !== '--json'))
  assert.equal(human.code, 0, human.errors)
  assert.match(id, /^sha256:[0-9a-f]{64}$/)
  const displayed = id.slice('sha256:'.length, 'sha256:'.length + 12)
  assert.equal(human.output.trim(), displayed)
  const listed = await cli('session', 'list')
  assert.equal(listed.code, 0, listed.errors)
  const [header, rule, row] = listed.output.trim().split('\n')
  assert.match(header!, /^Session ID\s+Active\s+Title\s+Agent\s+Status\s+Persist\s+Created \(UTC\)$/)
  assert.match(rule!, /^─+$/)
  const [listedId, , , listedAgent, , persist] = row!.split(/\s{2,}/)
  assert.equal(listedId, displayed)
  assert.equal(listedAgent, 'echo')
  assert.equal(persist, 'No')
  assert.equal(executions, 1)
  // These two admissions collide at four digits in this runtime incarnation.
  const foreground = terminalCLI(env, ['run', 'echo', '--input', '42', '--request-id', 'collision-155368'])
  let short: string
  try {
    const ready = await terminalLine(foreground, 'You: 42', t.signal)
    assert.match(ready[0]!, /^Berry\s+\/\s+[a-f0-9]{12}$/)
    short = ready[0]!.slice(-12)
    await foreground.write('hello\r', false, t.signal)
    const lines = await terminalLine(foreground, 'Assistant: hello', t.signal)
    assert.deepEqual(lines.filter(line => /^(You|Assistant):/.test(line)), ['You: 42', 'You: hello', 'Assistant: hello'])
    assert.doesNotMatch(lines.join('\n'), /Input accepted\.|Sending…|Waiting for reply…/)
    await foreground.write('unsent draft', false, t.signal)
    await terminalLine(foreground, /│ unsent draft\s+│/, t.signal)
    await foreground.write('\x04', false, t.signal)
    await foreground.done
    assert.equal(foreground.status.exitCode, 0)
  } finally {await foreground.stop()}
  const reopened = terminalCLI(env, ['session', 'open', short])
  try {
    const lines = await terminalLine(reopened, 'Assistant: hello', t.signal)
    assert.deepEqual(lines.filter(line => /^(You|Assistant):/.test(line)), ['You: 42', 'You: hello', 'Assistant: hello'])
    await reopened.write('\x04', false, t.signal)
    await reopened.done
    assert.equal(reopened.status.exitCode, 0)
  } finally {await reopened.stop()}
  const messages = await cli('session', 'messages', short, '--json')
  assert.equal(messages.code, 0, messages.errors)
  assert.match(messages.output, /hello/)
  const other = JSON.parse((await cli('session', 'read', short, '--json')).output).id
  assert.ok(other.startsWith('sha256:' + displayed.slice(0, 4)))
  const ambiguous = await cli('session', 'stop', displayed.slice(0, 4))
  assert.notEqual(ambiguous.code, 0)
  assert.match(ambiguous.errors, /ambiguous session ID/i)
  const missing = await cli('session', 'stop', '000000000000')
  assert.notEqual(missing.code, 0)
  assert.match(missing.errors, /no session matches/i)
  const remaining = await cli('session', 'list', '--json')
  assert.equal(remaining.code, 0, remaining.errors)
  assert.deepEqual(JSON.parse(remaining.output).items.map((item: {id: string}) => item.id).sort(), [id, other].sort())
  const stopped = await cli('session', 'stop', other.slice('sha256:'.length), '--json')
  assert.equal(stopped.code, 0, stopped.errors)
  assert.equal(JSON.parse(stopped.output).id, other)
  const inspecting = await cli('session', 'read', id, '--json')
  assert.equal(inspecting.code, 0, inspecting.errors)
  assert.equal(JSON.parse(inspecting.output).id, id)
  // Wait for the output observer to receive the write before ending input;
  // a completed volatile session may release before a later attachment.
  const output = Promise.withResolvers<void>()
  const observing = runCli(['session', 'events', id], env, {signal: t.signal, stdout: text => {
    if (text.includes('"type":"output"')) output.resolve()
  }})
  const written = await cli('session', 'input', 'write', displayed, '--input', 'Hello, Berry! ✓', '--request-id', 'input')
  assert.equal(written.code, 0, written.errors)
  assert.ok(written.output.includes('berry session open ' + displayed), written.output)
  await Promise.race([output.promise, observing.then(result => {throw new Error('Observer closed before output: ' + result.errors)})])
  const client = new Berry({url, token: 'test'})
  try {await client.closeSessionInput(id, t.signal)} finally {client.dispose()}
  const events = await observing
  assert.equal(events.code, 0, events.errors)
  const frames = events.output.trim().split('\n').map(line => JSON.parse(line)).filter(frame => !['activity', 'progress', 'telemetry'].includes(frame.type))
  assert.equal(typeof frames[0].position, 'string')
  assert.deepEqual(frames, [
    {type: 'output', value: 'Hello, Berry! ✓', position: frames[0].position}, {type: 'outcome', value: {status: 'completed', value: 41}},
  ])
  assert.equal(executions, 2)
})

async function cliEndpoint(t: TestContext, respond: RequestListener) {
  const server = createServer(respond)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening', {signal: t.signal})
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const env = {BERRY_CONFIG_DIR: (await storageDirectory(t, 'berry-cli-endpoint-')).path, BERRY_SERVER_TOKEN: 'test'}
  await selectRuntime(env, 'http://127.0.0.1:' + address.port)
  return env
}

const session = (id: string, status: string) => ({id, status, persist: false, revision: 1, generation: 1, createdAt: 1, updatedAt: 1})

test('session list scrolls on demand, keeps filters and reserves cursors for JSON', {timeout: 30000}, async t => {
  const cursor = 'opaque'.repeat(36), waiting = Promise.withResolvers<void>()
  const requests: {after?: string; since?: number; limit: number; status: string; sort: string}[] = []
  const env = await cliEndpoint(t, async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const query = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(query)
    if (query.after === 'pending') {waiting.resolve(); return}
    const start = query.after === cursor ? 8 : 1
    const items = Array.from({length: Math.min(query.limit ?? 7, 7)}, (_, i) => session('row-' + (start + i), 'waiting-for-input'))
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({items, next: start === 1 ? cursor : 'pending'}))
  })
  const args = ['session', 'list', '--since', '1d', '--status', 'waiting-for-input', '--sort', 'created']
  const plain = await runCli([...args, '--limit', '1'], env, {signal: t.signal})
  assert.equal(plain.code, 0, plain.errors)
  assert.match(plain.output, /row-1\s/)
  assert.equal(plain.output.trim().split('\n').length, 3)
  const json = await runCli([...args, '--limit', '1', '--json'], env, {signal: t.signal})
  assert.equal(JSON.parse(json.output).next, cursor)

  const direct = terminalCLI(env, [...args, '--after', cursor, '--no-pager'])
  try {
    await direct.done
    assert.equal(direct.status.exitCode, 0)
    const output = (await direct.read()).screen!.lines.join('\n')
    assert.match(output, /row-8\s/)
    assert.doesNotMatch(output, /--after|q quit/)
  } finally {await direct.stop()}
  requests.length = 0
  const term = terminalCLI(env, args, 10)
  try {
    const rows = await terminalLine(term, /q quit/, t.signal)
    assert.match(rows.join('\n'), /row-1\s/)
    assert.doesNotMatch(rows.join('\n'), /opaque|--after/)
    assert.equal(requests.length, 1)
    const first = requests[0]!
    assert.ok(first.since && first.sort === 'created' && first.status === 'waiting-for-input')
    await term.write(' ', false, t.signal)
    await terminalLine(term, /^row-14\s/, t.signal)
    assert.deepEqual(requests[1], {...first, after: cursor})
    await term.write('\x1b[A', false, t.signal)
    await terminalLine(term, /^row-7\s/, t.signal)
    await term.write('b', false, t.signal)
    await terminalLine(term, /^row-1\s/, t.signal)
    await term.write('  ', false, t.signal)
    await waiting.promise
    assert.equal(requests.length, 3)
    await term.write('q', false, t.signal)
    await term.done
    assert.equal(term.status.exitCode, 0)
  } finally {await term.stop()}
})

test('stop --all follows the selected runtime catalog and reports partial failures', {timeout: 30000}, async t => {
  const requests: string[] = []
  const env = await cliEndpoint(t, async (request, response) => {
    const path = request.url!
    requests.push(path)
    if (path === '/sessions/list') {
      const chunks = []
      for await (const bytes of request) chunks.push(bytes)
      const {after} = JSON.parse(Buffer.concat(chunks).toString())
      const page = after === undefined
        ? {items: [session('first', 'running'), session('finished', 'completed')], next: 'older'}
        : {items: [session('denied', 'waiting'), session('last', 'waiting-for-input')], next: null}
      response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(page))
    } else if (path === '/sessions/denied/stop') response.writeHead(403).end()
    else response.writeHead(200, {'content-type': 'application/json'}).end('null')
  })

  for (const args of [[], ['first', '--all']]) {
    assert.equal((await runCli(['session', 'stop', ...args], env, {signal: t.signal})).code, 2)
  }
  assert.deepEqual(requests, [])
  const result = await runCli(['session', 'stop', '--all', '--json'], env, {signal: t.signal})
  assert.equal(result.code, 1)
  assert.deepEqual(JSON.parse(result.output), {requested: 2, failed: 1})
  assert.match(result.errors, /denied/)
  assert.deepEqual(requests, ['/sessions/list', '/sessions/first/stop', '/sessions/list', '/sessions/denied/stop', '/sessions/last/stop'])
})

test('interrupted admission gives one recovery command for the last confirmed state', {timeout: 25000}, async t => {
  let accepted = false
  const env = await cliEndpoint(t, (_request, response) => {
    response.writeHead(200, {'content-type': 'text/event-stream'})
    if (accepted) response.write('data: ' + JSON.stringify({type: 'admitted', value: {sessionId: 'retry-once', receipt: {request: 'run', input: null, revision: 1}}}) + '\n\n')
    response.end()
  })

  const run = () => runCli(['run', 'echo', '--request-id', 'retry-once'], env, {signal: t.signal})
  const before = await run()
  assert.equal(before.code, 1)
  assert.match(before.errors, /--request-id retry-once/)
  assert.doesNotMatch(before.errors, /berry session read|Reference:/)
  accepted = true
  const after = await run()
  assert.equal(after.code, 1)
  assert.ok(after.errors.includes('berry session read retry-once'), after.errors)
  assert.doesNotMatch(after.errors, /--request-id|Reference:/)
})
