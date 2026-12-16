import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {matchRoute, routes} from '../server/routes.ts'
import {sessionMethods} from '../server/session-api.ts'
import {launch} from './fixtures/cli-runtime.ts'
import {exercise} from './fixtures/runtime-wire.ts'

test('the public session contract works through stdio and HTTP on the same runtime', {timeout: 90000}, async t => {
  const released = process.env.BERRY_WIRE_CLIENT
  const client: typeof exercise = released ? (await import(pathToFileURL(released).href)).exercise : exercise
  // Replay each released wire client unchanged. The candidate runtime owns
  // the test agent's source contract, including its durable input operation.
  const project = fileURLToPath(new URL('./fixtures/wire-agent/', import.meta.url))
  // Released clients register their own directory cleanup. Close every host
  // they borrowed before that cleanup runs, including on a failed exchange.
  await using hosts = new AsyncDisposableStack()
  const {methods, requests} = await client(t, (context, profile, file, store, environment, ...options) =>
    launch({signal: context.signal, after: hosts.defer.bind(hosts)}, profile, file ? project : undefined, store,
      {...environment, NODE_OPTIONS: '--import=' + new URL('./fixtures/web-chat-model.mjs', import.meta.url).href}, ...options))
  // A new method needs a client scenario. Previously shipped clients only
  // exercise operations that existed when they were published.
  if (!released) {
    assert.deepEqual([...methods].sort(), Object.keys(sessionMethods).sort())
    const reached = requests.map(({method, path}) => {
      const route = matchRoute(method, path)
      assert.ok(route, method + ' ' + path)
      return route.id
    })
    assert.deepEqual([...new Set(reached)].sort(), Object.keys(routes).sort())
  }
})
