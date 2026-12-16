import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {HistorySnapshot} from '../../runtime/control/history-snapshot.ts'
import {scenario} from '../scenario.ts'
import {runCli, selectRuntime} from '../../tests/fixtures/cli-process.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'

export default scenario({id: 'terminal-chat', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 180000, evidenceBytes: 1048576,
  description: 'Recall a fact through the CLI after a local host process is killed and reopened on the same store.',
  async run(context) {
    const {signal, profile} = context, store = join(context.workspace, 'chat.sqlite')
    const start = () => launch({signal, after: cleanup => context.defer('chat host', async () => {await cleanup()})},
      profile, resolve('examples/tui-chat/berry.json'), store,
      {BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'deepseek/deepseek-v4.1-flash-1017'})
    await selectRuntime({BERRY_CONFIG_DIR: profile}, 'local')
    let host = await start()
    const cli = async (...args: string[]) => {
      const result = await runCli(args, {BERRY_CONFIG_DIR: profile}, {signal})
      assert.equal(result.code, 0, result.errors)
      return result.output.trim()
    }
    const {sessionId: session} = JSON.parse(await cli('run', host.entries.main!, '--background', '--persist', '--json'))
    const marker = 'Cedar-' + randomUUID()
    const first = ['session', 'input', 'write', session, '--json', '--request-id', 'first', '--input', 'My project is named ' + marker + '. Acknowledge briefly.']
    const receipt = JSON.parse(await cli(...first))
    // Kill only after the reply and the subsequent receive have committed.
    // A kill during a live provider call has a different recovery contract.
    const stream = host.client.streamSessionEvents(session, {}, signal)
    const firstReply = await stream.next().finally(() => stream.return(undefined))
    assert.ok(firstReply.value?.type === 'output')
    for (;;) {
      // The entrypoint delegates io_read to a child. Its admission and its durable
      // wait can fall on different pages of the same History snapshot.
      assert.ok(firstReply.value.position)
      const snapshot = await HistorySnapshot.open(host.client.history, {sessionId: session, from: firstReply.value.position}, signal)
      const entries = (await Array.fromAsync(snapshot)).flatMap(page => page.entries)
      const reader = entries.find(entry => entry.type === 'call.input' && entry.binding === 'io_read')
      if (reader && entries.some(entry => entry.call === reader.call && entry.type === 'call.transition' && entry.phase === 'waiting')) break
      await delay(50, undefined, {signal})
    }
    await host.stop(true)
    host = await start()
    assert.deepEqual(JSON.parse(await cli(...first)), receipt)
    await cli('session', 'input', 'write', session, '--input', 'What is my project called? Return its exact name.')
    await host.client.closeSessionInput(session, signal)
    const frames = (await cli('session', 'events', session)).split('\n').map(line => JSON.parse(line))
    const final = frames.pop()
    assert.equal(final?.type, 'outcome')
    assert.equal(final.value.status, 'completed')
    const output = frames.map(frame => {assert.equal(frame.type, 'output'); return frame.value})
    await context.evidence.json('conversation', {session, marker, output})
    await host.stop()
  },
  graders: [{id: 'recall', version: '1', required: true, async assess(evidence) {
    const {marker, output} = await evidence.json<{marker: string; output: string[]}>('conversation')
    const recalled = output.length === 2 && typeof output[1] === 'string' && output[1].includes(marker)
    return {status: recalled ? 'pass' : 'fail', explanation: 'The session publishes two replies and the second recalls the original project name.',
      evidence: ['conversation']}
  }}],
})
