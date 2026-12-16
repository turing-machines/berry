import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {test} from 'node:test'
import {systemEnvironment} from '../adapters/secrets/environment.ts'
import {sessionMessages} from '../cli/session-messages.ts'
import {Berry} from '../sdk/node/index.ts'
import {cliInvocation, runCli, selectRuntime} from './fixtures/cli-process.ts'
import {installed, multiplexers, startMultiplexer, until} from './fixtures/multiplexer.ts'

const project = resolve('examples/tui-chat')
const model = new URL('./fixtures/web-chat-model.mjs', import.meta.url).href

for (const mux of multiplexers) test(`five Berry sessions in one ${mux} keep independent terminals and histories`, {timeout: 150000}, async t => {
  if (!await installed(mux)) return t.skip(`${mux} is not installed`)
  const root = await mkdtemp(join(tmpdir(), 'berry-mux-'))
  const name = 'berry-' + randomUUID().slice(0, 8)
  const env = {...systemEnvironment(process.env, ['ComSpec', 'NODE_COMPILE_CACHE']), HOME: root, USERPROFILE: root,
    APPDATA: join(root, 'AppData', 'Roaming'), LOCALAPPDATA: join(root, 'AppData', 'Local'),
    XDG_RUNTIME_DIR: root, BERRY_CONFIG_DIR: join(root, 'berry'), BERRY_SERVER_TOKEN: randomUUID(), BERRY_AUTO_UPDATE: '0', TERM: 'xterm-256color',
    ZELLIJ_CONFIG_DIR: join(root, 'config'), ZELLIJ_SOCKET_DIR: join(root, 'sockets'),
    BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'fixture',
    NODE_OPTIONS: '--import=' + model}
  const cleanup = new AsyncDisposableStack()
  t.after(() => cleanup.disposeAsync())
  cleanup.defer(() => rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}))
  cleanup.defer(async () => {await runCli(['runtime', 'stop'], env, {cwd: project})})
  if (process.platform === 'win32') await Promise.all([env.APPDATA, env.LOCALAPPDATA].map(path => mkdir(path, {recursive: true})))
  await selectRuntime(env, 'local', project)
  const openPane = await startMultiplexer(mux, root, name, project, env, t.signal, cleanup)
  async function open(label: string, args: string[]) {
    const [command, argv] = cliInvocation(process.env, args)
    const pane = await openPane(label, [command, ...argv])
    return {write: pane.write, shows: (expected: string) => until(pane.read, expected, t.signal)}
  }
  const host = await runCli(['runtime', 'start', '.', '--json'], env, {cwd: project, signal: t.signal})
  assert.equal(host.code, 0, host.errors)
  const {url, entries} = JSON.parse(host.output)
  const client = new Berry({url, token: env.BERRY_SERVER_TOKEN})
  cleanup.defer(() => client.dispose())
  const first = await open('first', ['run', project])
  await first.shows('Berry Chat')
  await first.write('seed-0\r')
  await first.shows('Assistant: seed-0')
  const {items} = await client.listSessions({}, t.signal)
  assert.equal(items.length, 1)
  const sessions = [{id: items[0]!.id, pane: first}]
  for (let i = 1; i < 5; i++) {
    const {sessionId} = await client.startSession({binding: entries.main, input: null, requestId: randomUUID()}, t.signal)
    await client.writeSessionInput(sessionId, {value: 'seed-' + i, requestId: randomUUID()}, t.signal)
    const pane = await open('peer-' + i, ['session', 'open', sessionId])
    await pane.shows('Assistant: seed-' + i)
    sessions.push({id: sessionId, pane})
  }
  assert.equal(new Set(sessions.map(session => session.id)).size, sessions.length)
  const turn = (i: number) => `reply-${i} ✓`
  async function exchange(i: number, line: string, reply: string) {
    const {pane} = sessions[i]!
    await pane.write(line + '\r')
    const screen = await pane.shows('Assistant: ' + reply)
    assert.ok(screen.includes('You: ' + line), screen)
    for (const j of sessions.keys()) if (j !== i) assert.ok(!screen.includes('seed-' + j), screen)
  }
  for (const i of sessions.keys()) await exchange(i, turn(i), `seed-${i} / ${turn(i)}`)
  await first.write('\x1d')
  for (let i = 1; i < sessions.length; i++) await exchange(i, 'again', `seed-${i} / ${turn(i)} / again`)
  sessions[0]!.pane = await open('reopened', ['session', 'open', sessions[0]!.id])
  await sessions[0]!.pane.shows('Assistant: seed-0 / ' + turn(0))
  await exchange(0, 'again', 'seed-0 / ' + turn(0) + ' / again')

  for (const [i, {id}] of sessions.entries()) {
    const messages = await sessionMessages(client.history, id, 20, t.signal)
    const seed = 'seed-' + i, reply = seed + ' / ' + turn(i)
    assert.deepEqual(messages.map(({role, text}) => [role, text]), [
      ['user', seed], ['assistant', seed], ['user', turn(i)], ['assistant', reply],
      ['user', 'again'], ['assistant', reply + ' / again'],
    ])
  }
})
