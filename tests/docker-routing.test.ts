import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {DockerClient} from '../adapters/docker/client.ts'
import {DockerSandboxResource} from '../components/sandbox/resource.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'

// The real CLI adapter executes a controlled executable. No Docker daemon,
// user configuration, container or physical device participates in this test.
async function fixture(directory: string) {
  const context = join(directory, 'context.json'), journal = join(directory, 'requests.jsonl')
  await writeFile(context, JSON.stringify('unix:///original.sock'))
  await writeFile(journal, '')
  await writeFile(join(directory, 'docker'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(journal)}, JSON.stringify({args, host: process.env.DOCKER_HOST ?? null, context: process.env.DOCKER_CONTEXT ?? null}) + '\\n');
if (args[0] === 'context') process.stdout.write(fs.readFileSync(${JSON.stringify(context)}, 'utf8'));
else if (args[0] === 'info') process.stdout.write(JSON.stringify({OSType:'linux',MemoryLimit:true,PidsLimit:true,CpuCfsQuota:true}));
else if (args[0] === 'image') process.stdout.write(JSON.stringify({Id:'sha256:' + 'a'.repeat(64),Os:'linux'}));
else if (args[0] === 'create') process.stdout.write('c'.repeat(64));
else if (args[0] === 'start') process.stdout.write('CONTROLLED_ATTACH');
else process.stdout.write('{}');
`, {mode: 0o700})
  return {environment: {PATH: directory, DOCKER_CONTEXT: 'selected'},
    select: (value: string) => writeFile(context, JSON.stringify(value)),
    read: async () => (await readFile(journal, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as {args: string[]; host: string | null; context: string | null})}
}

test('Docker pins the observed endpoint once and every later CLI uses it despite context changes', {skip: process.platform === 'win32'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-docker-route-')), peer = await fixture(directory)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const docker = new DockerClient(peer.environment)
  await Promise.all([docker.local(), docker.local()])
  assert.equal(docker.endpoint, 'unix:///original.sock')
  await peer.select('unix:///replacement.sock')
  await docker.run(['container', 'inspect', 'c'.repeat(64)])
  await docker.remove('c'.repeat(64))
  const calls = await peer.read()
  assert.equal(calls.filter(call => call.args[0] === 'context').length, 1)
  assert.ok(calls.slice(1).every(call => call.host === 'unix:///original.sock' && call.context === null))
  assert.ok(Object.isFrozen(docker.launchEnvironment))
  const replacement = new DockerClient(peer.environment)
  await replacement.local()
  assert.equal(replacement.endpoint, 'unix:///replacement.sock', 'An independent owner explicitly observes the current route')
  await peer.select('tcp://other.example:2375')
  const refused = new DockerClient(peer.environment), before = (await peer.read()).length
  await assert.rejects(refused.run(['container', 'inspect', 'c'.repeat(64)]), /local endpoint/)
  await assert.rejects(refused.run(['container', 'inspect', 'c'.repeat(64)]), /local endpoint/)
  assert.equal((await peer.read()).length, before + 1, 'Failed selection is terminal for this owner; no daemon command or retry follows')
})

test('sandbox attach and its separate durable process owner retain the original endpoint', {skip: process.platform === 'win32', timeout: 20000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-route-')), peer = await fixture(directory)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const sandbox = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64)}, {workspace: directory, environment: peer.environment})
  await sandbox.open()
  const snapshot = await sandbox.ownerConfiguration()
  assert.equal(snapshot.environment.DOCKER_CONTEXT, 'selected', 'Configured scope is separate from its selected transport')
  assert.equal(snapshot.endpoint, 'unix:///original.sock')
  await peer.select('unix:///replacement.sock')
  const launch = {command: 'node', cwd: directory, timeout: 10000, bytes: 65536}
  const prepared = await sandbox.prepare(launch, {})
  try {
    const result = await promisify(execFile)(prepared.launch.command, [...prepared.launch.args ?? []], {env: prepared.environment})
    assert.equal(result.stdout, 'CONTROLLED_ATTACH')
  } finally {await prepared.close()}
  const computer = new LocalComputerResource('computer', {PATH: directory}, new SystemClock(), undefined, sandbox, join(directory, 'owners'))
  t.after(() => computer.close())
  const handle = await computer.own('pinned-sandbox', launch)
  t.after(async () => {await handle.stop(); await handle.done})
  await handle.done
  assert.match((await handle.read()).stdout, /CONTROLLED_ATTACH/)
  const calls = await peer.read()
  assert.equal(calls.filter(call => call.args[0] === 'context').length, 1, 'The worker receives the selected endpoint instead of resolving the mutable context again')
  assert.ok(calls.filter(call => call.args[0] !== 'context').every(call => call.host === 'unix:///original.sock' && call.context === null))
})
