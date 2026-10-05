import assert from 'node:assert/strict'
import {stat} from 'node:fs/promises'
import {scenario} from '../scenario.ts'

export default scenario({id: 'infrastructure-fixture', version: '1', description: 'Prepared local resource admission without provider credentials.',
  boundary: 'contract', modelMode: 'none', resources: ['docker'], timeoutMs: 10000, evidenceBytes: 1048576,
  async run(context) {
    assert.equal(process.env.OPENROUTER_API_KEY, undefined)
    assert.equal(process.env.SERPER_API_KEY, undefined)
    const endpoint = process.env.DOCKER_HOST
    assert.ok(endpoint && endpoint.startsWith('unix:///'))
    assert.equal((await stat(endpoint.slice(7))).isSocket(), true)
    await context.evidence.json('resource', {present: true})
  },
  graders: [{id: 'resource', version: '1', required: true, async assess(evidence) {
    return {status: (await evidence.json<{present: boolean}>('resource')).present ? 'pass' : 'fail',
      explanation: 'The exact prepared socket is present and provider credentials are absent.', evidence: ['resource']}
  }}],
})
