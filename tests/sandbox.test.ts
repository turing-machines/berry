import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, mkdir, readFile, rm, writeFile, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DockerSandbox} from '../components/sandbox/component.ts'
import {Computer} from '../components/computer/computer.ts'
import {Processes} from '../components/computer/processes.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from '../adapters/secrets/vault.ts'

test('sandbox configuration refuses mutable images and unsupported quotas before host effects', async () => {
  assert.throws(() => new DockerSandbox({environment: {}, workspace: {root: '.'}}, {id: 'sandbox', version: 0, selection: {package: DockerSandbox.package, enabled: true, dependencies: {}, configuration: {image: 'node:latest'}}}), /immutable/)
  assert.throws(() => new DockerSandbox({environment: {}, workspace: {root: '.'}}, {id: 'sandbox', version: 0, selection: {package: DockerSandbox.package, enabled: true, dependencies: {}, configuration: {image: 'sha256:' + 'a'.repeat(64), cpus: 0}}}), /cpus/)
})

// Explicit local infrastructure witness, never downloads images or changes an
// existing machine. The ordinary suite does not require a Docker daemon.
test('Docker enforces isolation, shared files, quotas, secret custody and owned-container cleanup', {skip: !process.env.BERRY_TEST_SANDBOX_IMAGE, timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-sandbox-')), path = join(root, 'workspace')
  await mkdir(path)
  await writeFile(join(root, 'host-private'), 'host-only')
  const environment = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'SystemRoot', 'USERPROFILE']
    .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const sandbox = new DockerSandbox({environment, workspace: {root: path}}, {id: 'sandbox', version: 0, selection: {package: DockerSandbox.package, enabled: true, dependencies: {}, configuration: {image: process.env.BERRY_TEST_SANDBOX_IMAGE!, memoryMB: 128, cpus: 0.5, pids: 32, temporaryMB: 8, fileMB: 2, processes: 1}}})
  await sandbox.start()
  const names: string[] = [], prepare = sandbox.prepare.bind(sandbox)
  sandbox.prepare = async (...args) => {const result = await prepare(...args); names.push(result.launch.args.at(-1)!); return result}
  const vault = new SecretVault(join(root, 'custody'))
  await vault.set('FIXTURE', 'private-sandbox-fixture', ['process'])
  const clock = new SystemClock(), workspace = new Workspace(path), computer = new Computer({}, clock, vault, sandbox)
  const processes = new Processes(workspace, {}, clock, computer)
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
  const denied = await processes.exec({command: 'node', args: ['-e', 'process.exit(0)']}, {...call, id: 'capacity'})
  assert.equal(denied.isError, true)
  await processes.close()
  const run = promisify(execFile)
  for (const name of names) await assert.rejects(run('docker', ['container', 'inspect', name], {env: environment, timeout: 10000}), /No such/)
})
