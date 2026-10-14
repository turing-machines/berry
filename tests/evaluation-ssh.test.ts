import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chmod, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {prepareSSH, runTrial} from '../evals/runner.ts'
import {snapshot} from '../evals/snapshot.ts'
import {scenario} from '../evals/scenario.ts'
import fixture from '../evals/fixtures/ssh-resource.ts'

test('SSH infrastructure admits exact synthetic files without host directories or provider credentials', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async t => {
  for (const modelMode of ['live', 'controlled', 'recorded'] as const) assert.throws(() => scenario({...fixture, modelMode}), /Invalid evaluation scenario/)
  const directory = await mkdtemp(join(tmpdir(), 'berry-ssh-resource-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const input = {identity: join(directory, 'identity'), knownHosts: join(directory, 'known-hosts'), hidden: join(directory, 'unrelated')}
  await writeFile(input.identity, 'synthetic identity', {mode: 0o600})
  await writeFile(input.knownHosts, 'synthetic host'); await writeFile(input.hidden, 'unrelated host data')
  const ssh = await prepareSSH(input)
  await chmod(input.identity, 0o644)
  await assert.rejects(prepareSSH(input), /private identity/)
  await chmod(input.identity, 0o600)
  const source = await snapshot(process.cwd(), join(directory, 'source'))
  const options = {scenario: 'evals/fixtures/ssh-resource.ts', input, requireIsolation: true,
    environment: {OPENROUTER_API_KEY: 'unused-synthetic-provider', SSH_AUTH_SOCK: '/unused-agent'}}
  await assert.rejects(runTrial(source, join(directory, 'absent'), options), /prepared SSH resource/)
  await assert.rejects(runTrial(source, join(directory, 'changed'), {...options, ssh: {...ssh, identity: {...ssh.identity, inode: ssh.identity.inode + 1}}}), /SSH files changed/)
  const result = await runTrial(source, join(directory, 'admitted'), {...options, ssh})
  assert.equal(result.status, 'pass', JSON.stringify(result))
})
