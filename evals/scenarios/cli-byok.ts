import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {developerCLI} from '../fixtures/developer-cli.ts'
import {cliConversation} from '../fixtures/cli-conversation.ts'

export default scenario({id: 'cli-byok', version: '1', boundary: 'api', resources: ['cli'], modelMode: 'live', timeoutMs: 240000,
  evidenceBytes: 1048576, description: 'Save an OpenRouter key from stdin, run the generated starter and continue a live conversation after reopening its store.',
  async run(context) {
    const project = await developerCLI(context)
    await project.byok()
    const answer = await project.cli([project.entrypoint, '--input', 'What is six times seven? Respond with just the number.'])
    assert.match(String(answer), /^\s*42[.!]?\s*$/)
    await cliConversation(context, project, /\bCedar\b/i)
  }, graders: [{id: 'retained-conversation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{replies: string[]; outcome: string}>('conversation')
    return {status: result.outcome === 'completed' && result.replies.length === 2 ? 'pass' : 'fail',
      explanation: 'A fresh local profile uses the saved key and retains conversation context across restart.', evidence: ['conversation']}
  }}],
})
