import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import type {HistoryEntry} from '../../runtime/control/history-entry.ts'
import type {FilePart} from '../../runtime/memory/file.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {sessionHistory} from '../fixtures/session-history.ts'
import {scenario} from '../scenario.ts'

export default scenario({
  id: 'web-adapters', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 16777216,
  description: 'A CLI-hosted package reads a public page, retains its complete bytes, searches through a configured MCP supplier and reopens the accepted calls.',
  async run(context) {
    const {signal, evidence} = context
    const fixture = (path: string) => fileURLToPath(new URL('../fixtures/' + path, import.meta.url))
    const catalog = join(context.profile, 'mcp.json')
    await writeFile(catalog, JSON.stringify({servers: [{id: 'research', transport: 'stdio', command: process.execPath,
      args: [fixture('research-server.ts')], tools: ['search'], environment: [{name: 'SERPER_API_KEY', secret: 'SERPER_API_KEY'}]}]}))
    const open = () => launch({signal, after: close => context.defer('web runtime', async () => {await close()})},
      context.profile, fixture('web/berry.json'), join(context.directory, 'web.sqlite'), {BERRY_MCP_CONFIG: catalog,
        BERRY_CLI_ENTRY: fileURLToPath(new URL('../../cli/main.ts', import.meta.url)), BERRY_AUTO_UPDATE: '0'})
    let host = await open()
    const accepted: {request: string; input: Value; session: string; entries: HistoryEntry[]}[] = []
    const run = async (request: string, operation: string, args: Value) => {
      const input = {operation, args}
      const events = await Array.fromAsync(host.client.startSession({binding: host.entries.main!, input, requestId: request, persist: true}, signal, {stream: true}))
      const first = events[0], last = events.at(-1)
      assert.ok(first?.type === 'admitted' && last?.type === 'outcome', request)
      const session = first.value.sessionId
      const entries = await Array.fromAsync(sessionHistory(host.client, session, signal))
      await evidence.json('history/' + request, entries)
      assert.equal(last.value.status, 'completed', JSON.stringify(last.value))
      accepted.push({request, input, session, entries})
      return {value: last.value.value, session, entries}
    }

    const url = 'https://example.com/'
    await run('get', 'web_fetch', {url})
    await run('head', 'web_fetch', {url, method: 'HEAD'})
    await run('preview', 'web_preview', {url})
    const download = await run('download', 'web_download', {url, filename: 'example.html'})
    const file = download.value as FilePart & {sha256: string}
    const position = download.entries.find(entry => entry.type === 'call.outcome' && entry.parent == null)
    assert.ok(position)
    const query = {sessionId: download.session, position: position.position, ref: file.file.$ref}
    const discovery = await run('catalog', 'mcp_tools_list', {catalog: 'research'})
    const search = (discovery.value as {items: {operation: string; id: string}[]}).items.find(item => item.operation === 'search')
    assert.ok(search)
    await run('search', 'mcp_tools_call', {catalog: 'research', id: search.id, arguments: {query: 'site:w3.org Tim Berners-Lee first browser'}})

    await host.stop()
    host = await open()
    for (const {request, input, session, entries} of accepted) {
      const replay = await host.client.startSession({binding: host.entries.main!, input, requestId: request, persist: true}, signal)
      assert.equal(replay.sessionId, session)
      assert.deepEqual(await Array.fromAsync(sessionHistory(host.client, session, signal)), entries)
    }
    const response = await host.client.history.readFile(query, signal)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.length, file.bytes)
    assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), file.sha256)
    await evidence.save('download', bytes, file.mediaType)
  },
  graders: [{id: 'web-results', version: '1', required: true, async assess(evidence) {
    const value = async (request: string) => {
      const history = await evidence.json<HistoryEntry[]>('history/' + request)
      const result = history.find(entry => entry.type === 'call.outcome' && entry.parent == null)
      assert.ok(result)
      return (result.outcome as {status: string; value: Record<string, Value>}).value
    }
    const page = await value('get'), head = await value('head'), preview = await value('preview')
    assert.match(String(page.text), /documentation examples/i)
    assert.partialDeepStrictEqual(page.metadata, {title: 'Example Domain'})
    assert.equal(head.status, 200)
    assert.equal(head.bytes, 0)
    assert.equal(preview.title, 'Example Domain')
    const search = await value('search')
    assert.ok(!search.isError)
    const results = JSON.parse((search.content as {text: string}[])[0]!.text) as {url: string}[]
    assert.ok(results.some(item => /(^|\.)w3\.org$/.test(new URL(item.url).hostname)))
    assert.match(await evidence.text('download'), /Example Domain/i)
    return {status: 'pass', explanation: 'Recorded search and web operations survived replay. The retained HTML matched its byte count and digest after restart.',
      evidence: ['history/get', 'history/head', 'history/preview', 'history/download', 'history/catalog', 'history/search', 'download']}
  }}],
})
