import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {scenario} from '../scenario.ts'

export default scenario({id: 'ssh-resource-fixture', version: '1', boundary: 'contract', modelMode: 'none', resources: ['ssh'],
  timeoutMs: 10000, evidenceBytes: 1048576, description: 'Observe exactly two synthetic infrastructure files while ordinary host files and provider credentials remain unavailable.',
  async run(context) {
    assert.equal(process.env.OPENROUTER_API_KEY, undefined)
    assert.equal(process.env.SSH_AUTH_SOCK, undefined)
    assert.equal(await readFile(context.input.identity as string, 'utf8'), 'synthetic identity')
    assert.equal(await readFile(context.input.knownHosts as string, 'utf8'), 'synthetic host')
    await assert.rejects(readFile(context.input.hidden as string))
    await context.evidence.json('scope', {exactFiles: true, hidden: true})
  },
  graders: [{id: 'scope', version: '1', required: true, async assess(evidence) {
    const value = await evidence.json<{exactFiles: boolean; hidden: boolean}>('scope')
    return {status: value.exactFiles && value.hidden ? 'pass' : 'fail', explanation: 'Only synthetic explicitly selected files are visible; ambient credentials and another host file are absent.', evidence: ['scope']}
  }}],
})
