import assert from 'node:assert/strict'
import {readFile, writeFile, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DockerSandboxComponent} from '../../components/sandbox/component.ts'
import {LocalComputerResource} from '../../components/computer/resource.ts'
import {Processes} from '../../components/computer/processes.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {SecretVault} from '../../tests/fixtures/secrets.ts'
import {DockerClient, DockerFailure} from '../../adapters/docker/client.ts'

export default scenario({id: 'sandbox', version: '1', boundary: 'contract', modelMode: 'none', resources: ['docker'], timeoutMs: 120000, evidenceBytes: 16777216,
  description: 'Real local Docker enforces the configured Computer sandbox: shared workspace, read-only root, network isolation, cgroup limits, scoped secrets, file limits and exact cleanup. Requires a pinned cached image.',
  async run(context) {
    const image = context.input.image
    assert.ok(typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image), 'Provide a pinned local image ID')
    assert.ok(process.env.DOCKER_HOST, 'The evaluator must supply the prepared Docker endpoint')
    const environment = {PATH: process.env.PATH ?? '', DOCKER_HOST: process.env.DOCKER_HOST}
    const docker = new DockerClient(environment)
    await writeFile(join(context.directory, 'host-private'), 'outside sandbox')
    const component = new DockerSandboxComponent({environment, workspace: {root: context.workspace}}, {id: 'sandbox', version: 0,
      selection: {package: DockerSandboxComponent.package, enabled: true, dependencies: {}, configuration: {image, memoryMB: 128, cpus: 0.5, pids: 32, temporaryMB: 8, fileMB: 2, processes: 1}}})
    await component.start()
    context.defer('sandbox component', () => component.close())
    const sandbox = component.resource
    const ids: string[] = [], prepare = sandbox.prepare.bind(sandbox)
    sandbox.prepare = async (...args) => {const prepared = await prepare(...args); ids.push(prepared.launch.args.at(-1)!); await context.evidence.json('containers/' + ids.length, {id: ids.at(-1), image}); return prepared}
    const vault = new SecretVault(join(context.directory, 'vault')); await vault.set('FIXTURE', 'controlled-sandbox-key', ['process'])
    const clock = new SystemClock(), workspace = new Workspace(context.workspace), computer = new LocalComputerResource('computer', {}, clock, vault, sandbox)
    context.defer('computer resource', () => computer.close())
    const processes = new Processes(workspace, clock, computer)
    context.defer('workspace', () => workspace.close()); context.defer('processes', () => processes.close())
    const call = {id: 'isolation', signal: context.signal}
    const result = await processes.exec({command: 'node', args: ['-e', `const fs=require('fs');let readonly=false;try{fs.writeFileSync('/root-file','blocked')}catch{readonly=true}
      fs.writeFileSync('shared','sandbox wrote this');console.log(JSON.stringify({private:fs.existsSync(${JSON.stringify(join(context.directory, 'host-private'))}),readonly,
      interfaces:Object.keys(require('os').networkInterfaces()),memory:fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),pids:fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim(),cpu:fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(),token:process.env.TOKEN}))`], environment: [{name: 'TOKEN', secret: 'FIXTURE'}]}, call)
    const output = result.content as {stdout: string; exitCode: number}
    await context.evidence.json('execution', result)
    assert.equal(output.exitCode, 0)
    const observed = JSON.parse(output.stdout)
    assert.equal(observed.private, false); assert.equal(observed.readonly, true); assert.deepEqual(observed.interfaces, ['lo'])
    assert.equal(observed.memory, String(128 * 1048576)); assert.equal(observed.pids, '32'); assert.equal(observed.token, '[secret withheld]')
    const [quota, period] = observed.cpu.split(' ').map(Number); assert.equal(quota / period, 0.5)
    assert.equal(await readFile(join(context.workspace, 'shared'), 'utf8'), 'sandbox wrote this')
    const large = await processes.exec({command: 'node', args: ['-e', 'require("fs").writeFileSync("too-large",Buffer.alloc(3*1048576))']}, {...call, id: 'file-limit'})
    assert.notEqual((large.content as {exitCode: number}).exitCode, 0)
    assert.ok((await stat(join(context.workspace, 'too-large'))).size <= 2 * 1048576)
    await processes.close()
    for (const id of ids) await assert.rejects(docker.run(['container', 'inspect', id], context.signal), error => error instanceof DockerFailure && error.absent)
    await context.evidence.json('acceptance', {passed: true, ids, image, observed})
  },
  graders: [{id: 'os-sandbox-enforcement', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; ids: string[]}>('acceptance')
    return {status: result.passed && result.ids.length === 2 ? 'pass' : 'fail', explanation: 'Actual Linux container isolation and resource limits, original workspace writes, protected credential output and verified absence of the exact owned containers.', evidence: ['acceptance', 'execution', 'containers/1', 'containers/2']}
  }}],
})
