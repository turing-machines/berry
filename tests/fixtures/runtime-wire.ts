import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import type {TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import type {launch} from './cli-runtime.ts'

// This client's only runtime dependency is Node. Qualification replays its
// released bytes against a candidate, including the actual packaged CLI.
export async function exercise(t: TestContext, open: typeof launch) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-wire-'))
  t.after(() => rm(directory, {recursive: true, force: true, maxRetries: 5}))
  const operator = 'isolated-wire-operator'
  const host = await open(t, directory, directory, undefined, {BERRY_MANAGEMENT_TOKEN: operator,
    OPENROUTER_API_KEY: 'fixture-wire', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: ''}, undefined, ['--stdio'])
  const {stdin, stdout} = host.child
  const lines = createInterface({input: stdout})[Symbol.asyncIterator]()
  const next = async () => {
    const line = await lines.next()
    assert.equal(line.done, false, host.diagnostics())
    return JSON.parse(line.value!)
  }
  const methods = new Set<string>()
  let sequence = 0
  const request = (method: string, params: unknown) => {
    methods.add(method)
    const id = ++sequence
    stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n')
    return id
  }
  const replies = new Map<number, any>()
  const queuedEvents = new Map<number, any[]>()
  const pump = async () => {
    const message = await next()
    if (message.method === 'session.event') {
      const id = message.params.request as number
      const list = queuedEvents.get(id) ?? []
      list.push(message.params.event)
      queuedEvents.set(id, list)
      return
    }
    replies.set(message.id, message)
  }
  const reply = async (id: number) => {
    while (!replies.has(id)) await pump()
    const message = replies.get(id)!
    replies.delete(id)
    assert.equal(message.jsonrpc, '2.0')
    assert.equal(message.id, id)
    return message
  }
  const call = async (method: string, params: unknown) => {
    const message = await reply(request(method, params))
    assert.ok(Object.hasOwn(message, 'result'), method + ': ' + JSON.stringify(message.error))
    return message.result
  }
  const event = async (id: number) => {
    for (;;) {
      const list = queuedEvents.get(id)
      if (list?.length) {
        const nextEv = list.shift()!
        if (nextEv.type === 'telemetry' || nextEv.type === 'progress' || nextEv.type === 'activity') continue
        return nextEv
      }
      await pump()
    }
  }
  const requests: {method: string; path: string}[] = []
  const httpRequest = (url: string, init: RequestInit) => {
    const {pathname, search} = new URL(url)
    requests.push({method: init.method ?? 'GET', path: pathname + search})
    return fetch(url, init)
  }
  const headers = {authorization: 'Bearer ' + host.token}
  const action = async (method: string, path: string) => {
    const res = await httpRequest(host.url + path, {method, headers, signal: t.signal})
    assert.equal(res.status, 200, path)
    return res.json()
  }
  const post = (url: string, data: unknown) => httpRequest(url, {method: 'POST', signal: t.signal,
    headers: {authorization: 'Bearer ' + host.token, 'content-type': 'application/json'}, body: JSON.stringify(data)})

  const runtime = await call('readRuntime', {})
  assert.match(runtime.id, /^[0-9a-f]{8}-[0-9a-f-]{27}$/)
  assert.deepEqual(await action('GET', '/runtime'), runtime)

  stdin.write('invalid\n[]\n')
  assert.equal((await next()).error.code, -32700)
  assert.equal((await next()).error.code, -32600)
  stdin.write(JSON.stringify([{jsonrpc: '2.0', method: 'listSessions'}, {jsonrpc: '2.0', id: 'bad', method: 'constructor'},
    {jsonrpc: '2.0', id: 'params', method: 'readSession', params: []}, {jsonrpc: '2.0', id: 'operator', method: 'setDefaultModel'}]) + '\n')
  const errors = await next()
  assert.deepEqual(errors.map((v: {id: string; error: {code: number}}) => [v.id, v.error.code]).sort(),
    [['bad', -32601], ['operator', -32601], ['params', -32602]])

  for (const [method, path] of [['POST', '/models/list'], ['PUT', '/models/default'], ['GET', '/config'], ['PATCH', '/config']] as const) {
    const denied = await httpRequest(host.url + path, {method, headers: {authorization: 'Bearer ' + host.token}, signal: t.signal})
    assert.equal(denied.status, 403)
    assert.equal((await denied.json()).error.code, 'authority')
  }
  const admin = {authorization: 'Bearer ' + operator, 'content-type': 'application/json'}
  const endpoint = host.url + '/config'
  const before = await (await httpRequest(endpoint, {headers: admin, signal: t.signal})).json()
  const change = {method: 'PATCH', headers: admin, signal: t.signal,
    body: JSON.stringify({expected: before.revision, config: {compaction: {enabled: false}}})}
  const applied = await httpRequest(endpoint, change)
  assert.equal(applied.status, 200)
  assert.equal((await applied.json()).config.compaction.enabled, false)
  assert.equal((await httpRequest(endpoint, change)).status, 409)
  const filter = {kind: 'generation', provider: 'openrouter'}
  const models = await httpRequest(host.url + '/models/list', {method: 'POST', headers: admin, body: JSON.stringify(filter), signal: t.signal})
  assert.equal(models.status, 200)
  const rows = await models.json()
  assert.ok(Array.isArray(rows) && rows.length > 0)
  const choice = {...filter, model: rows[0].model}
  const chosen = await httpRequest(host.url + '/models/default', {method: 'PUT', headers: admin, body: JSON.stringify(choice), signal: t.signal})
  assert.equal(chosen.status, 200)
  assert.deepEqual(await chosen.json(), {...choice, selected: true})
  const snapshot = await httpRequest(host.url + '/models/list', {method: 'POST', headers: admin, body: '{"view":"settings"}', signal: t.signal})
  assert.equal(snapshot.status, 200)
  const settings = await snapshot.json()
  assert.ok(settings.providers.some((row: {provider: string; connected: boolean}) => row.provider === choice.provider && row.connected))
  assert.deepEqual(settings.models.find((row: {kind: string}) => row.kind === choice.kind), {...choice, selected: true})
  const badModel = await httpRequest(host.url + '/models/default', {method: 'PUT', headers: admin, body: JSON.stringify({provider: 'openrouter'}), signal: t.signal})
  assert.equal(badModel.status, 400)
  assert.equal((await badModel.json()).error.code, 'invalid')
  const admission = {binding: host.entries.main!, input: null, persist: true}
  const params = {...admission, input: '原'.repeat(24000), requestId: 'cross-wire', recordWorkspace: true}
  const obsolete = await post(host.url + '/sessions', {binding: params.binding, input: null, options: {id: 'obsolete'}})
  assert.equal(obsolete.status, 400)
  assert.equal((await post(host.url + '/sessions', {...params, requestId: ''})).status, 400)
  stdin.write(JSON.stringify({jsonrpc: '2.0', id: 'obsolete', method: 'start', params}) + '\n')
  assert.equal((await next()).error.code, -32601)
  const run = request('startSession', {...params, stream: true})
  const admitted = await event(run)
  assert.equal(admitted.type, 'admitted')
  const accepted = admitted.value, session = accepted.sessionId, path = '/sessions/' + encodeURIComponent(session)
  const historyPath = '/history/' + encodeURIComponent(session)
  const replay = await post(host.url + '/sessions', params)
  assert.equal(replay.status, 202)
  assert.deepEqual(await replay.json(), accepted)
  assert.deepEqual(await call('startSession', params), accepted)
  assert.equal((await call('readSession', {sessionId: session})).id, session)

  const text = 'reply €', input = {value: text, requestId: 'one-input'}
  assert.equal((await action('GET', path)).id, session)
  const invalid = await reply(request('writeSessionInput', {sessionId: session, ...input, requestId: '€'.repeat(171)}))
  assert.equal(invalid.error.code, -32602)
  const received = await post(host.url + path + '/input', input)
  assert.equal(received.status, 200)
  const published = await event(run)
  assert.equal(published.type, 'output')
  assert.equal(published.value, text)
  assert.ok(published.position)
  const outcome = {type: 'outcome', value: {status: 'completed', value: text}}
  assert.deepEqual(await event(run), outcome)
  assert.deepEqual(await reply(run), {jsonrpc: '2.0', id: run, result: null})
  assert.deepEqual(await call('writeSessionInput', {sessionId: session, ...input}), await received.json())
  const attach = request('streamSessionEvents', {sessionId: session, after: published.position})
  assert.deepEqual(await event(attach), outcome)
  assert.equal((await reply(attach)).result, null)

  const late = {value: 'too late', requestId: 'after-completion'}
  const refused = (await reply(request('writeSessionInput', {sessionId: session, ...late}))).error
  const http = await post(host.url + path + '/input', late)
  assert.equal(http.status, 409)
  assert.equal(refused.code, -32000)
  assert.equal(refused.data.reason, 'SESSION_FINISHED')
  assert.deepEqual(refused.data, (await http.json()).error)
  const page = await call('history.readEntries', {sessionId: session, limit: 100})
  assert.deepEqual(page, await (await post(host.url + historyPath + '/entries', {limit: 100})).json())
  const original = page.entries.find((row: {type: string}) => row.type === 'call.input')
  const content = {position: original.position, ref: original.input.$ref}
  assert.equal(await call('history.readValue', {sessionId: session, ...content}), params.input)
  const search = await call('history.searchEntries', {sessionIds: [session], query: text})
  assert.equal(search.coverage[0].session, session)
  assert.ok(search.matches.some((hit: {excerpt: string}) => hit.excerpt.includes(text)))
  assert.equal(await (await post(host.url + historyPath + '/value', content)).json(), params.input)
  assert.deepEqual(await (await post(host.url + '/history/search', {sessionIds: [session], query: text})).json(), search)
  assert.equal((await (await post(host.url + '/sessions/list', {persist: true})).json()).items[0].id, session)
  const audio = await httpRequest(host.url + path + '/audio', {headers, signal: t.signal})
  assert.equal(audio.status, 426)
  await audio.body?.cancel()
  const invalidRun = await post(host.url + '/resources/ag-ui/events', {})
  assert.equal(invalidRun.status, 400)
  assert.equal((await invalidRun.json()).error.code, 'invalid')
  const waitStatus = async (session: string, status: string) => {
    while ((await call('readSession', {sessionId: session})).status !== status) await delay(20, undefined, {signal: t.signal})
  }
  const fork = {requestId: 'fork-cross-wire', position: original.position, mode: 'call', allowEffects: true}
  const branch = await call('forkSession', {sessionId: session, ...fork})
  assert.notEqual(branch.sessionId, session)
  const repeated = await post(host.url + path + '/fork', fork)
  assert.equal(repeated.status, 202)
  assert.deepEqual(await repeated.json(), branch)
  const targetSession = {sessionId: branch.sessionId}
  await call('writeSessionInput', {...targetSession, ...input, value: 'independent'})
  await waitStatus(branch.sessionId, 'completed')
  assert.equal((await call('readSession', targetSession)).call.outcome.value, 'independent')
  const inherited = (await call('history.readEntries', {...targetSession, ancestors: true, limit: 1})).entries[0]
  assert.equal(inherited.call, original.call)
  assert.equal(await call('history.readValue', {...targetSession, ...content, position: inherited.position}), params.input)
  await call('deleteSession', targetSession)

  const view = await call('startSession', {binding: host.entries.view, input: 'interactive', requestId: 'view', persist: true})
  await waitStatus(view.sessionId, 'waiting-for-input')
  const viewPath = '/sessions/' + encodeURIComponent(view.sessionId)
  assert.equal(await call('renameSession', {sessionId: view.sessionId, title: 'Wire session'}), null)
  assert.equal((await action('GET', viewPath)).title, 'Wire session')
  const renamed = await httpRequest(host.url + viewPath + '/title', {method: 'PUT', headers: {...headers, 'content-type': 'application/json'},
    body: JSON.stringify({title: 'Renamed over HTTP'}), signal: t.signal})
  assert.equal(renamed.status, 200)
  assert.equal((await call('readSession', {sessionId: view.sessionId})).title, 'Renamed over HTTP')
  const viewModels = await call('listSessionModels', {sessionId: view.sessionId})
  assert.ok(Array.isArray(viewModels.models))
  assert.deepEqual(await action('GET', viewPath + '/models'), viewModels)
  assert.deepEqual(await call('configureSession', {sessionId: view.sessionId, config: {effort: 'high'}}), {config: {effort: 'high'}})
  const patchRes = await httpRequest(host.url + viewPath + '/config', {method: 'PATCH', headers: {...headers, 'content-type': 'application/json'}, body: JSON.stringify({config: {effort: null}}), signal: t.signal})
  assert.equal(patchRes.status, 200)
  assert.deepEqual(await patchRes.json(), {})
  const {url} = await call('openSessionView', {sessionId: view.sessionId})
  const viaHttp = await post(host.url + '/sessions/' + encodeURIComponent(view.sessionId) + '/view', {})
  assert.equal(viaHttp.status, 200)
  assert.deepEqual(await viaHttp.json(), {url})
  const document = await fetch(url, {signal: t.signal})
  assert.equal(document.status, 200)
  assert.match(await document.text(), /Wire example/)
  const shared = host.url + '/views' + new URL(url).pathname
  const asset = await httpRequest(shared, {headers: {authorization: 'Bearer ' + host.token}, signal: t.signal})
  assert.equal(asset.status, 200)
  assert.match(await asset.text(), /Wire example/)
  const viewCall = await post(new URL('api/calls/session', shared).href, {requestId: 'inspect'})
  assert.equal(viewCall.status, 202)
  assert.deepEqual(await viewCall.json(), {persist: true, status: 'waiting-for-input'})
  await call('closeSessionInput', {sessionId: view.sessionId})
  await waitStatus(view.sessionId, 'completed')
  const endedView = await post(host.url + '/sessions/' + encodeURIComponent(view.sessionId) + '/view', {})
  assert.equal(endedView.status, 200)
  const saved = (await endedView.json()).url
  assert.notEqual(saved, url)
  assert.match(await (await fetch(saved, {signal: t.signal})).text(), /Wire example/)
  const invalidView = (await reply(request('openSessionView', {sessionId: session, surface: 'invalid'}))).error
  assert.equal(invalidView.code, -32602)
  assert.equal(invalidView.data.code, 'invalid')

  const start = async (id: string) => {
    const {sessionId: saved} = await call('startSession', {...admission, requestId: id})
    await waitStatus(saved, 'waiting-for-input')
    return {sessionId: saved}
  }
  const {sessionId: parent} = await call('startSession', {binding: host.entries.parent, input: null, requestId: 'parent', persist: true})
  let child: string | undefined
  while (!child) {
    const state = await call('readSession', {sessionId: parent})
    assert.equal(state.call.outcome, null)
    if (state.call.suspension?.wait.operation === 'call') child = state.call.suspension.wait.id
    else await delay(20, undefined, {signal: t.signal})
  }
  assert.equal(await call('stopCurrentChildCall', {sessionId: parent, callId: child}), null)
  await waitStatus(parent, 'completed')
  // The original child can confirm cancellation or lose contact after dispatch.
  // Its parent must receive the outcome recorded for that exact child.
  const stopped = (await call('readSession', {sessionId: parent})).call.outcome.value
  assert.ok(stopped === 'cancelled' || stopped === 'unknown')
  const records = (await call('history.readEntries', {sessionId: parent})).entries
  assert.ok(records.some((row: {call: string; outcome?: {status: string}}) => row.call === child && row.outcome?.status === stopped))

  const binary = await start('binary')
  const form = new FormData(), bytes = Uint8Array.of(0, 255, 11, 128)
  form.append('command', JSON.stringify({command: {value: {file: null}, requestId: 'bytes'},
    files: [{at: '/file', filename: 'sample.bin', mediaType: 'application/octet-stream', bytes: bytes.length}]}))
  form.append('0', new Blob([bytes], {type: 'application/octet-stream'}), 'sample.bin')
  const binaryPath = host.url + '/sessions/' + encodeURIComponent(binary.sessionId)
  const upload = await httpRequest(binaryPath + '/input', {method: 'POST', headers: {authorization: 'Bearer ' + host.token}, body: form, signal: t.signal})
  assert.equal(upload.status, 200)
  await waitStatus(binary.sessionId, 'completed')
  const output = (await call('history.readEntries', binary)).entries.find((row: {type: string}) => row.type === 'io.output')
  const query = new URLSearchParams({position: output.position, ref: output.content.file.$ref})
  assert.deepEqual(await call('history.readFile', {...binary, position: output.position, ref: output.content.file.$ref, offset: 1, length: 2}),
    {size: bytes.length, data: Buffer.from(bytes.slice(1, 3)).toString('base64')})
  const part = await httpRequest(host.url + '/history/' + encodeURIComponent(binary.sessionId) + '/file?' + query, {headers: {authorization: 'Bearer ' + host.token, range: 'bytes=1-2'}, signal: t.signal})
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 1-2/4')
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), bytes.slice(1, 3))
  const cancelled = await start('cancelled')
  const stale = (await reply(request('stopCurrentChildCall', {...cancelled, callId: 'different-call'}))).error
  assert.equal(stale.code, -32000)
  const staleHttp = await httpRequest(host.url + '/sessions/' + encodeURIComponent(cancelled.sessionId) + '/child/stop?callId=different-call',
    {method: 'POST', headers, signal: t.signal})
  assert.equal(staleHttp.status, 409)
  assert.deepEqual((await staleHttp.json()).error, stale.data)
  assert.equal((await call('readSession', cancelled)).status, 'waiting-for-input')
  assert.equal(await call('stopSession', cancelled), null)
  await waitStatus(cancelled.sessionId, 'cancelled')
  assert.equal(await call('deleteSession', cancelled), null)
  const byHttp = await start('http-cancel')
  const active = '/sessions/' + encodeURIComponent(byHttp.sessionId)
  assert.equal(await action('POST', active + '/stop'), null)
  await waitStatus(byHttp.sessionId, 'cancelled')
  assert.equal(await action('DELETE', active), null)
  const noInput = await start('http-eof')
  assert.equal(await action('POST', '/sessions/' + encodeURIComponent(noInput.sessionId) + '/input/close'), null)
  await waitStatus(noInput.sessionId, 'completed')
  const ended = await start('closed-input')
  assert.equal(await call('closeSessionInput', ended), null)
  await waitStatus(ended.sessionId, 'completed')
  assert.equal((await call('readSession', ended)).call.outcome.value, 'closed')
  const waiting = await start('after-restart')
  const observer = request('streamSessionEvents', waiting), finite = request('listSessions', {persist: true})
  const atEof = {...admission, requestId: 'start-before-eof'}
  const starting = request('startSession', {...atEof, stream: true})
  stdin.end()
  const closing = []
  for await (const line of lines) closing.push(JSON.parse(line))
  const items = closing.find(row => row.id === finite)?.result.items as {id: string}[]
  assert.ok(items.some(item => item.id === waiting.sessionId))
  assert.ok(!items.some(item => item.id === cancelled.sessionId))
  assert.equal(closing.find(row => row.id === observer)?.error?.code, -32000)
  const admissionAtEof = closing.find(row => row.params?.request === starting && row.params.event.type === 'admitted')?.params.event.value
  assert.ok(admissionAtEof?.sessionId)
  assert.equal(closing.find(row => row.id === starting)?.error?.code, -32000)
  assert.deepEqual(await host.exited, [0, null], host.diagnostics())
  const reopened = await open(t, directory)
  assert.deepEqual(await (await httpRequest(reopened.url + '/runtime', {headers: {authorization: 'Bearer ' + reopened.token}, signal: t.signal})).json(), runtime)
  // Admission survives shutdown even when the newly started routine had no
  // opportunity to checkpoint. The earlier session was already waiting for input.
  const replayed = await post(reopened.url + '/sessions', atEof)
  assert.equal(replayed.status, 202)
  assert.deepEqual(await replayed.json(), admissionAtEof)
  const target = reopened.url + '/sessions/' + encodeURIComponent(waiting.sessionId)
  assert.equal((await post(target + '/input', {value: 'after EOF', requestId: 'resume'})).status, 200)
  const response = await httpRequest(target + '/events', {headers: {authorization: 'Bearer ' + reopened.token}, signal: t.signal})
  assert.equal(response.status, 200)
  const frames = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  assert.deepEqual(frames.at(-1), {type: 'outcome', value: {status: 'completed', value: 'after EOF'}})
  return {methods, requests}
}
