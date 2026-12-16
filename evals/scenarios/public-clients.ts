import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {HttpAgent} from '@ag-ui/client'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {runCli, selectRuntime} from '../../tests/fixtures/cli-process.ts'
import type {HistoryPage} from '../../runtime/control/history-page.ts'
import {scenario} from '../scenario.ts'

export default scenario({id: 'public-clients', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 60000, evidenceBytes: 1048576,
  description: 'AG-UI invokes an installed routine and the CLI reads the original State write from that session after replay and restart.',
  async run(context) {
    const file = join(context.workspace, 'record.mjs')
    await writeFile(file, [
      'export function record(input) {',
      "  return {resume: written, state: null, wait: {operation: 'call', binding: 'state_write',",
      "    input: {key: 'run', version: 0, value: input.runId}}}",
      '}',
      'export function written(step) {',
      "  if (step.outcome.status !== 'completed') throw Error('State write failed')",
      '  return step.outcome.value',
      '}',
    ].join('\n'))
    const env = {BERRY_CONFIG_DIR: context.profile, BERRY_CLI_ENTRY: fileURLToPath(new URL('../../cli/main.ts', import.meta.url)),
      BERRY_AUTO_UPDATE: '0', BERRY_LOG: ''}
    const open = () => launch({signal: context.signal, after: close => context.defer('runtime', async () => {await close()})},
      context.profile, file + '#record', join(context.workspace, 'history.sqlite'), env)
    let host = await open()
    const run = (content: string, events: string[] = []) => {
      const agent = new HttpAgent({url: host.url + '/resources/ag-ui/events', headers: {authorization: 'Bearer ' + host.token},
        threadId: 'thread', initialMessages: [{id: 'message', role: 'user', content}]})
      return agent.runAgent({runId: 'original', forwardedProps: {target: host.entries.main}},
        {onEvent: ({event}) => {events.push(event.type)}})
    }
    const events: string[] = []
    assert.deepEqual((await run('Record once', events)).result, {version: 1})
    await context.evidence.json('events', events)
    assert.equal(events[0], 'RUN_STARTED')
    assert.equal(events.at(-1), 'RUN_FINISHED')
    const sessions = await host.client.listSessions({limit: 2}, context.signal)
    assert.equal(sessions.items.length, 1)
    const session = sessions.items[0]!.id
    const history = async () => {
      await selectRuntime(env, host.url, context.workspace)
      const result = await runCli(['history', 'entries', session, '--limit', '100', '--json'],
        {...env, BERRY_SERVER_TOKEN: host.token}, {cwd: context.workspace, signal: context.signal})
      assert.equal(result.code, 0, result.errors)
      return JSON.parse(result.output) as HistoryPage
    }
    const original = await history()
    await context.evidence.json('history', original)
    assert.equal(original.next, null)
    const writes = original.entries.filter(entry => entry.type === 'call.input' && entry.binding === 'state_write')
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0]!.input, {key: 'run', version: 0, value: 'original'})
    await host.stop()
    host = await open()
    const replay: string[] = []
    assert.deepEqual((await run('Record once', replay)).result, {version: 1})
    assert.deepEqual(replay, events)
    await assert.rejects(run('Changed input'), {status: 409})
    assert.deepEqual(await history(), original)
    assert.deepEqual(await host.client.listSessions({limit: 2}, context.signal), sessions)
  },
  graders: [{id: 'public-client-contract', version: '1', required: true, async assess(evidence) {
    const page = await evidence.json<HistoryPage>('history')
    const effect = page.entries.find(entry => entry.type === 'call.input' && entry.binding === 'state_write')
    const result = page.entries.find(entry => entry.type === 'call.outcome' && entry.call === effect?.call)
    assert.deepEqual(result?.outcome, {status: 'completed', value: {version: 1}})
    return {status: 'pass', explanation: 'The public protocol and CLI observed one durable write across process restart and request replay.',
      evidence: ['events', 'history']}
  }}],
})
