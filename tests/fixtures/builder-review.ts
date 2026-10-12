import assert from 'node:assert/strict'
import type {CodeRuntime} from '../../machine/code.ts'
import {builderMachine, candidate, observation} from './agent-builder.ts'
import {modelCalls} from './model-calls.ts'

export async function builderReviewFixture(runtime?: CodeRuntime) {
  const cleanup: (() => unknown)[] = [], roots: string[] = [], feedback: string[] = []
  const verification = Promise.withResolvers<void>()
  const f = await builderMachine({after: callback => {cleanup.push(callback as () => unknown)}}, {
    conversation: text => {
      if (!text.startsWith('Review this result:')) return
      if (!feedback.includes(text)) feedback.push(text)
      return {answer:'Review received in this conversation.'}
    },
    develop: round => ({answer:candidate({id:'sample',version:0,root:roots[Math.min(round-1,1)]!})}),
    verify: async (round, _text, request) => {
      await verification.promise
      const {messages} = modelCalls(request.messages.filter((message: any) => !(typeof message.content === 'string' && message.content.startsWith('Execution budget'))))
      const last = messages.at(-1)!
      if (last.role !== 'tool') return {call:"machine.package.start",args:{root:roots[Math.min(round-1,1)]!,entry:'delivered_sample',input:'invoice'}}
      const result = JSON.parse(last.content)
      if (result.outcome) {
        assert.equal(result.outcome.status, 'completed')
        const actual = result.outcome.content, passed = actual === 'invoice'
        return {answer:observation(passed ? 'passed' : 'failed', `Started the exact candidate with invoice. Expected invoice; received ${actual}.`)}
      }
      return {call:"machine.execution.observe",args:{execution:result.executionId}}
    }, evaluate:['revise','accepted'],
  }, runtime ? {runtime} : {})
  roots.push(await f.sample('Wrong: '), await f.sample())
  const prepared = f.machine.installations.find(item => Object.hasOwn(item.agents, 'agent-builder'))!
  const entry = prepared.installation.exports.find(item => item.name === 'agent_builder')!
  return {...f, entry, roots, feedback, releaseVerification:verification.resolve,
    close:async () => {verification.resolve();for (const release of cleanup.reverse()) await release()}}
}
