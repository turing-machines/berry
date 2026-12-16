import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, mkdir, readFile, rm, writeFile, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DockerSandboxResource} from '../adapters/sandbox/resource.ts'
import {SandboxUncertain} from '../adapters/sandbox/contract.ts'
import {DockerClient} from '../adapters/docker/client.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {Processes} from '../adapters/computer/processes.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {secretVault} from './fixtures/secrets.ts'
import {runCli, selectRuntime} from './fixtures/cli-process.ts'

test('the local CLI lends workspace files only through the granted Computer', {skip: !process.env.BERRY_TEST_SANDBOX_IMAGE, timeout: 90000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-sandbox-cli-')), profile = join(root, 'config'), workspace = join(profile, 'runtime', 'workspace'), source = join(root, 'source')
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(workspace, {recursive: true})
  await mkdir(source)
  const file = join(workspace, 'prices.csv'), config = join(root, 'host.json')
  await writeFile(file, 'price\n9\n')
  await writeFile(config, JSON.stringify({sandbox: {image: process.env.BERRY_TEST_SANDBOX_IMAGE}}), {mode: 0o600})
  await writeFile(join(source, 'berry.json'), JSON.stringify({name: 'summarize', main: 'main.mjs#main'}))
  const command = {command: 'python3', args: ['-c', 'import csv; print(sum(int(r["price"]) for r in csv.DictReader(open("prices.csv"))))']}
  await writeFile(join(source, 'main.mjs'), `
    import {readFileSync} from 'node:fs'
    import {execFileSync} from 'node:child_process'
    function allowed(action) {
      try {action(); return true}
      catch (error) {
        if (error.code !== 'ERR_ACCESS_DENIED') throw error
        return false
      }
    }
    export async function main(_, ctx) {
      const file = ${JSON.stringify(file)}
      const visible = allowed(() => readFileSync(file))
      const child = allowed(() => execFileSync(process.execPath, ['-e', 'process.exit(0)']))
      const result = await (await ctx.call('computer_exec', ${JSON.stringify(command)})).wait()
      if (result.status !== 'completed' || result.value.exitCode !== 0) throw new Error(JSON.stringify(result))
      return {visible, child, total: result.value.stdout.trim()}
    }`)
  const env = {BERRY_CONFIG_DIR: profile, BERRY_HOST_CONFIG: config}
  const fileEntry = join(source, 'main.mjs#main')
  try {
    await selectRuntime(env, 'local')
    const start = await runCli(['runtime', 'start', '--port', '0', '--workspace', workspace, '--json'], env, {signal: t.signal})
    assert.equal(start.code, 0, start.errors)
    const expected = {visible: false, child: false, total: '9'}
    for (const [args, output] of [[[fileEntry, '--json'], expected],
      [['run', source, '--json'], {type: 'outcome', value: {status: 'completed', value: expected}}]] as const) {
      const result = await runCli([...args], env, {cwd: workspace, signal: t.signal})
      assert.equal(result.code, 0, result.errors + result.output)
      const last = result.output.trimEnd().split('\n').at(-1)!
      assert.deepEqual(JSON.parse(last), output)
    }
  } finally {await runCli(['runtime', 'stop'], env)}
})

test('sandbox configuration rejects invalid limits and captures the selected execution boundary', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-identity-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const scope = {environment: {}, workspace}, image = 'sha256:' + 'a'.repeat(64)
  assert.throws(() => new DockerSandboxResource('sandbox', {image: 'node:latest'}, scope), /immutable/)
  assert.throws(() => new DockerSandboxResource('sandbox', {image, cpus: 0}, scope), /cpus/)
  const selected = {image, cpus: 0.5}
  const sandbox = new DockerSandboxResource('sandbox', selected, scope)
  assert.equal(new DockerSandboxResource('sandbox', {...sandbox.configuration}, scope).identity, sandbox.identity)
  selected.cpus = 1
  assert.equal(sandbox.configuration.cpus, 0.5)
  assert.notEqual(new DockerSandboxResource('sandbox', selected, scope).identity, sandbox.identity)
})

// Explicit local infrastructure witness, never downloads images or changes an
// existing runtime. The ordinary suite does not require a Docker daemon.
test('Docker enforces isolation, shared files, quotas, secret custody and owned-container cleanup', {skip: !process.env.BERRY_TEST_SANDBOX_IMAGE, timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-sandbox-')), path = join(root, 'workspace')
  await mkdir(path)
  await writeFile(join(root, 'host-private'), 'host-only')
  const environment = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'SystemRoot', 'USERPROFILE']
    .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const sandbox = await new DockerSandboxResource('sandbox', {image: process.env.BERRY_TEST_SANDBOX_IMAGE!,
    memoryMB: 128, cpus: 0.5, pids: 32, temporaryMB: 8, fileMB: 2}, {environment, workspace: path}).open()
  const names: string[] = [], prepare = DockerSandboxResource.prototype.prepare
  t.mock.method(DockerSandboxResource.prototype, 'prepare', async function(this: DockerSandboxResource, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args)
    names.push(result.launch.args.at(-1)!)
    return result
  })
  const vault = (await secretVault(join(root, 'custody')))
  await vault.set('FIXTURE', 'private-sandbox-fixture', ['process'])
  const clock = new SystemClock(), workspace = new Workspace(path), computer = new LocalComputerResource('computer', {}, clock, vault, sandbox)
  const processes = new Processes(workspace, clock, computer)
  t.after(async () => {await processes.close(); await workspace.close(); await rm(root, {recursive: true, force: true})})
  const call = {id: 'isolated-command', signal: new AbortController().signal}
  const result = await processes.exec({command: 'node', args: ['-e', `
    const fs=require('fs'); const os=require('os');
    let readonly=false; try {fs.writeFileSync('/root-file','blocked')} catch {readonly=true}
    fs.writeFileSync('shared','written inside sandbox');
    console.log(JSON.stringify({private:fs.existsSync(${JSON.stringify(join(root, 'host-private'))}), readonly,
      interfaces:Object.keys(os.networkInterfaces()), memory:fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),
      pids:fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim(), cpu:fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(),
      token:process.env.TOKEN, dockerHost:process.env.DOCKER_HOST}));
  `], environment: [{name: 'TOKEN', secret: 'FIXTURE'}, {name: 'DOCKER_HOST', value: 'must-not-configure-the-host-client'}]}, call)
  assert.equal(result.isError, false)
  const output = result.content as {stdout: string; stderr: string; exitCode: number}
  assert.equal(output.exitCode, 0, output.stderr)
  const observed = JSON.parse(output.stdout)
  assert.equal(observed.private, false)
  assert.equal(observed.readonly, true)
  assert.deepEqual(observed.interfaces, ['lo'])
  assert.equal(observed.memory, String(128 * 1048576))
  assert.equal(observed.pids, '32')
  const [quota, period] = observed.cpu.split(' ').map(Number)
  assert.equal(quota / period, 0.5)
  assert.equal(observed.token, '[secret withheld]')
  assert.equal(observed.dockerHost, 'must-not-configure-the-host-client')
  assert.equal(await readFile(join(path, 'shared'), 'utf8'), 'written inside sandbox')
  const large = await processes.exec({command: 'node', args: ['-e', 'require("fs").writeFileSync("too-large",Buffer.alloc(3*1048576))']}, {...call, id: 'file-quota'})
  assert.notEqual((large.content as {exitCode: number}).exitCode, 0)
  assert.ok((await stat(join(path, 'too-large'))).size <= 2 * 1048576)
  const waiting = await processes.exec({command: 'node', args: ['-e', 'setInterval(()=>{},1000)'], timeout: 1000, yield_time_ms: 0}, {...call, id: 'deadline'})
  assert.equal(waiting.isError, false)
  const concurrent = await processes.exec({command: 'node', args: ['-e', 'process.exit(0)']}, {...call, id: 'capacity'})
  assert.equal(concurrent.isError, false)
  await processes.close()
  const run = promisify(execFile)
  for (const name of names) await assert.rejects(run('docker', ['container', 'inspect', name], {env: environment, timeout: 10000}), /No such/)
})


test('sandbox cleanup uses the acknowledged object ID and retains an uncertain removal', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-cleanup-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const id = 'b'.repeat(64), calls: string[][] = []
  t.mock.method(DockerClient.prototype, 'run', async (args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'create') return id + '\n'
    if (args[0] === 'container' && args[1] === 'rm') {
      assert.equal(args.at(-1), id)
      throw new Error('Controlled missing cleanup acknowledgement')
    }
    throw new Error('Unexpected Docker operation')
  })
  const resource = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64)}, {workspace, environment: {}, endpoint: 'unix:///controlled.sock'})
  const prepared = await resource.prepare({command: 'node', cwd: workspace, timeout: 1000, bytes: 1024}, {})
  assert.equal(prepared.launch.args.at(-1), id, 'Start cannot adopt a reused container name')
  let failure: unknown
  await assert.rejects(prepared.close(), error => {failure = error; return error instanceof SandboxUncertain})
  await assert.rejects(prepared.close(), error => error === failure)
  assert.equal(calls.filter(args => args[1] === 'rm').length, 1, 'Close retains its original unconfirmed result')
})

test('missing sandbox creation identity never becomes a name-based cleanup', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-create-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const calls: string[][] = []
  t.mock.method(DockerClient.prototype, 'run', async (args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'create') return 'missing exact identity'
    assert.fail('An uncertain creation cannot be adopted, started or removed by name')
  })
  const resource = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64)}, {workspace, environment: {}, endpoint: 'unix:///controlled.sock'})
  await assert.rejects(resource.prepare({command: 'node', cwd: workspace, timeout: 1000, bytes: 1024}, {}), SandboxUncertain)
  assert.equal(calls.length, 1)
})

test('concurrent sandboxes each remove their own acknowledged container once', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-release-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  let created = 0
  const removals: string[] = []
  t.mock.method(DockerClient.prototype, 'run', async (args: readonly string[]) => {
    if (args[0] === 'create') return (++created).toString(16).padStart(64, '0')
    if (args[0] === 'container' && args[1] === 'rm') {removals.push(args.at(-1)!); return ''}
    throw new Error('Unexpected Docker operation')
  })
  const resource = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64)}, {workspace, environment: {}, endpoint: 'unix:///controlled.sock'})
  const containers = await Promise.all(Array.from({length: 9}, () => resource.prepare({command: 'node', cwd: workspace, timeout: 1000, bytes: 1024}, {})))
  await Promise.all(containers.flatMap(container => [container.close(), container.close()]))
  assert.deepEqual(removals.sort(), containers.map(container => container.launch.args.at(-1)!).sort())
})
