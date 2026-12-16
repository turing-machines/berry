import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {json} from 'node:stream/consumers'
import {promisify} from 'node:util'
import {resolve} from 'node:path'
import {pythonExecutable} from '../adapters/runners/python.ts'
import {Listener} from '../server/listener.ts'
import {ApiError, Berry} from '../sdk/node/index.ts'

test('only a local runtime can open a view on localhost', async t => {
  const view = 'http://agent.localhost:9000/view?file=one'
  const listener = new Listener(async (_req, res) => {
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({url: view}))
  })
  const local = new Berry({url: await listener.listen(), token: 'test'})
  const remote = new Berry({url: 'https://runtime.example', token: 'test'}, 1024, async () => Response.json({url: view}))
  try {
    assert.equal(await local.openSessionView('one', undefined, t.signal), view)
    await assert.rejects(remote.openSessionView('one', undefined, t.signal), /browser-reachable/)
    await promisify(execFile)(pythonExecutable(), ['-c', `from berry import Berry
from berry.protocol import view_address
import sys
assert Berry(url=sys.argv[1], token="test").open_session_view("one") == sys.argv[2]
try:
    view_address({"url": sys.argv[2]}, "runtime.example")
except ValueError as exc:
    assert "browser-reachable" in str(exc)
else:
    raise AssertionError("remote runtime returned a loopback view")
`, local.url, view], {signal: t.signal, timeout: 5000, env: {...process.env, PYTHONPATH: resolve('sdk/python')}})
  } finally {local.dispose(); remote.dispose(); await listener.close()}
})

test('SDKs accept additional response data and refuse an unknown execution event', {timeout: 10000}, async t => {
  const accepted = {sessionId: 'original', receipt: {request: 'order', revision: 1, input: null, metadata: {}}, metadata: {}}
  const retry = {type: 'retry', value: {reason: 'Provider busy', attempt: 2, at: 12345}}
  const problem = {status: 410, body: {error: {code: 'absent', reason: 'HISTORY_EXPIRED', domain: 'runtime', message: 'History expired'}}}
  const listener = new Listener(async (req, res) => {
    if (req.url?.includes('/untyped/')) {
      res.writeHead(410, {'content-type': 'text/plain'}).end(JSON.stringify(problem.body))
      return
    }
    if (req.headers.accept !== 'text/event-stream') {
      const reply = req.url?.endsWith('/input') ? {...accepted.receipt, revision: 2 ** 53} : accepted
      // JSON accepts equivalent numeric spellings regardless of the client's native number types.
      res.writeHead(202, {'content-type': 'application/json'}).end(JSON.stringify(reply).replace('"revision":1,', '"revision":1e0,'))
      return
    }
    res.writeHead(200, {'content-type': 'text/event-stream'})
    if (req.url?.includes('/expired/')) {
      const body = {error: {...problem.body.error, metadata: {}}, metadata: {}}
      res.end('event: problem\r\ndata: ' + JSON.stringify({...problem, body}) + '\r\n\r\n')
      return
    }
    const events = req.method === 'POST'
      ? [{type: 'admitted', value: accepted}, retry, {type: 'outcome', value: {status: 'completed', value: await json(req), metadata: {}}}]
      : [{type: 'approval_required', value: 'confirm'}]
    for (const event of events) res.write('data: ' + JSON.stringify({...event, ...problem}) + '\n\n')
    res.end()
  })
  const url = await listener.listen(), client = new Berry({url, token: 'test'})
  try {
    const original = {sessionId: 'original', receipt: {request: 'order', revision: 1, input: null}}
    assert.deepEqual(await client.startSession({binding: 'order', input: null, requestId: 'order'}, t.signal), original)
    const input = {items: [5]}, options = {requestId: 'order'}
    const stream = client.startSession({binding: 'order', input, ...options}, t.signal, {stream: true})
    input.items[0] = 7
    options.requestId = 'next'
    const events = await Array.fromAsync(stream)
    assert.deepEqual(events.map(event => event.type), ['admitted', 'retry', 'outcome'])
    assert.deepEqual(events[0]?.value, original)
    assert.deepEqual(events[1], retry)
    assert.ok(events[2]?.type === 'outcome')
    assert.deepEqual(Object.keys(events[2]).sort(), ['type', 'value'])
    assert.deepEqual(events[2].value.value, {binding: 'order', input: {items: [5]}, requestId: 'order'})
    await assert.rejects(Array.fromAsync(client.streamSessionEvents('original', {}, t.signal)), /Invalid session event/)
    await assert.rejects(Array.fromAsync(client.streamSessionEvents('expired', {}, t.signal)), /History expired/)
    await assert.rejects(Array.fromAsync(client.streamSessionEvents('untyped', {}, t.signal)),
      (error: unknown) => error instanceof ApiError && error.problem.status === 410 && error.problem.reason !== 'HISTORY_EXPIRED')
    await assert.rejects(client.writeSessionInput('original', {value: 0, requestId: 'order'}, t.signal), /Invalid runtime receipt/)
    await promisify(execFile)(pythonExecutable(), ['-c', `from berry import APIError, Berry
import sys
client = Berry(url=sys.argv[1], token="test")
receipt = client.start_session({"binding":"order","input":None,"requestId":"order"})
assert receipt == {"sessionId":"original","receipt":{"request":"order","revision":1,"input":None}}
data, options = {"items":[5]}, {"requestId":"order"}
stream = client.start_session({"binding":"order","input":data, **options}, stream=True)
data["items"][0] = 7
options["requestId"] = "next"
events = list(stream)
assert [e["type"] for e in events] == ["admitted", "retry", "outcome"] and events[0]["value"] == receipt
assert all(set(event) == {"type", "value"} for event in events)
assert events[1]["value"] == {"reason":"Provider busy","attempt":2,"at":12345}
assert events[2]["value"]["value"] == {"binding":"order","input":{"items":[5]},"requestId":"order"}
try:
    list(client.stream_session_events("original"))
except ValueError as exc:
    assert str(exc) == "Invalid session event"
else:
    raise AssertionError("unknown execution event was accepted")
try:
    list(client.stream_session_events("expired"))
except APIError as exc:
    assert exc.status == 410 and exc.problem["reason"] == "HISTORY_EXPIRED" and "metadata" not in exc.problem
else:
    raise AssertionError("stream refusal was lost")
try:
    list(client.stream_session_events("untyped"))
except APIError as exc:
    assert exc.status == 410 and not exc.problem
else:
    raise AssertionError("missing HTTP refusal")
try:
    client.write_session_input("original", {"value":0,"requestId":"order"})
except ValueError as exc:
    assert str(exc) == "Invalid runtime receipt"
else:
    raise AssertionError("invalid revision was accepted")
`, url], {signal: t.signal, env: {...process.env, PYTHONPATH: resolve('sdk/python')}})
  } finally {client.dispose(); await listener.close()}
})
