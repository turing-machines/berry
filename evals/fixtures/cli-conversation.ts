import assert from 'node:assert/strict'
import {cp, rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {TrialContext} from '../scenario.ts'
import type {developerCLI} from './developer-cli.ts'

export async function cliConversation(context: TrialContext, project: Awaited<ReturnType<typeof developerCLI>>, expected: RegExp) {
  const {signal} = context
  await rm(project.entrypoint)
  await cp(resolve('evals/fixtures/metered-chat'), project.project, {recursive: true})
  await project.build()
  let host = await project.open()
  const binding = host.entries.main!
  const cli = project.cli
  const start = ['run', binding, '--background', '--persist', '--request-id', 'conversation']
  const admission = await cli(start), replies: string[] = []
  let last: string | undefined
  for (const [index, message] of ['Remember that the project is named Cedar. Reply with just its name.', 'What was the project called? Reply with just its name.'].entries()) {
    const send = ['session', 'input', 'write', admission.sessionId, '--request-id', 'turn-' + index, '--input', message]
    assert.deepEqual(await cli(send), await cli(send))
    // Reopen from the beginning to verify that the replacement host serves
    // the same public reply before it delivers this turn's new output.
    let seen = 0
    for await (const event of host.client.streamSessionEvents(admission.sessionId, {}, signal)) {
      if (event.type !== 'output' && event.type !== 'outcome') continue
      assert.ok(event.type === 'output' && typeof event.value === 'string' && event.position, 'Expected a retained conversation reply')
      if (seen < index) {
        assert.equal(event.value, replies[seen])
        seen++
        continue
      }
      assert.match(event.value, expected)
      replies.push(event.value)
      last = event.position
      break
    }
    assert.equal(replies.length, index + 1)
    if (!index) {
      // Output can precede the native routine's next checkpoint. A planned
      // restart should be taken when the session is ready for the next turn.
      for (;;) {
        const state = await host.client.readSession(admission.sessionId, signal)
        assert.equal(state.call.outcome, null)
        if (state.call.phase === 'waiting' && state.call.suspension?.wait.operation === 'io.read') break
        await delay(50, undefined, {signal})
      }
      await host.stop()
      host = await project.open()
      assert.deepEqual(await cli(start), admission)
    }
  }
  await host.client.closeSessionInput(admission.sessionId, signal)
  assert.ok(last)
  const end = await cli(['session', 'events', admission.sessionId, '--after', last])
  assert.deepEqual(end, {type: 'outcome', value: {status: 'completed', value: null}})
  const state = await cli(['session', 'read', admission.sessionId])
  assert.deepEqual(state.call.outcome, end.value)
  await context.evidence.json('conversation', {session: admission.sessionId, replies, outcome: state.call.outcome.status})
}
