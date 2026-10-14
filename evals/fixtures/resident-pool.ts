import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {HostPoolServer} from '../../composition/host-pool-server.ts'
import {buildAssembly} from '../../composition/assembly.ts'

const [root, image, ...extra] = process.argv.slice(2)
if (!root || !isAbsolute(root) || extra.length || image && !/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Supply one new private fixture directory')
await mkdir(root, {mode: 0o700})
for (const part of ['agent', 'volumes', 'journal', 'control', 'home']) await mkdir(join(root, part), {mode: 0o700})
await writeFile(join(root, 'agent/package.yaml'), 'kind: agent\nname: fixture/echo\nversion: "1"\ntitle: Echo\ndescription: Return supplied input.\nentry: echo\n')
await writeFile(join(root, 'agent/echo.md'), '---\nname: echo\ndescription: Return supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
const declaration = join(root, 'assembly.yaml')
await writeFile(declaration, 'capabilities: []\npackages: {fixture/echo: {version: "1", source: ./agent/package.yaml}}\nentry: fixture/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
const bundle = await buildAssembly(declaration), leaseMs = 10000, artifact = 'sha256:' + createHash('sha256').update(bundle).digest('hex')
await writeFile(declaration, (await readFile(declaration, 'utf8')).replace('timeout: 10000', 'timeout: 10001'))
const candidateBundle = await buildAssembly(declaration), candidate = 'sha256:' + createHash('sha256').update(candidateBundle).digest('hex')
const directory = fileURLToPath(new URL('../../', import.meta.url))
const pool = image ? undefined : new HostPoolServer({root: join(root, 'volumes'), artifacts: new Map([[artifact, {bundle, directory}], [candidate, {bundle: candidateBundle, directory}]]), codeWorkers: 2, codeQueue: 32,
  storageWorkers: 2, leaseMs, components: {environment: {}}})
const stopped = Promise.withResolvers<void>(), stop = () => stopped.resolve(), socket = join(root, 'control/pool.sock')
process.once('SIGTERM', stop); process.once('SIGINT', stop)
const deadline = setTimeout(stop, 600000)
const endpoint = join(root, 'control/endpoint.json'), exec = promisify(execFile)
let processOwner: {socket: string; containerId: string} | undefined
try {
  if (pool) {
    await pool.listen(socket)
    await writeFile(endpoint, JSON.stringify({contract: 'berry-host-pool-endpoint-v1', socket: join(root, 'control/pool.sock'), incarnation: pool.incarnation}), {mode: 0o600})
  } else {
    const bundlePath = join(root, 'machine.bundle'), candidatePath = join(root, 'candidate.bundle'), config = join(root, 'pool.json')
    await writeFile(bundlePath, bundle); await writeFile(candidatePath, candidateBundle)
    await writeFile(config, JSON.stringify({endpoint, root: join(root, 'volumes'), artifacts: {
      [artifact]: {bundle: bundlePath, directory: '/opt/berry'}, [candidate]: {bundle: candidatePath, directory: '/opt/berry'}},
      codeWorkers: 2, codeQueue: 32, storageWorkers: 2, leaseMs}), {mode: 0o600})
    const host = process.env.DOCKER_HOST ?? (await exec('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])).stdout.trim()
    if (!host.startsWith('unix:///')) throw new Error('Pool recovery fixture requires a local Docker socket')
    const containerId = (await exec('docker', ['run', '--detach', '--network', 'host', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--tmpfs', '/tmp:rw', '--label', 'berry.cloud.pool-process=docker-pid1-v1',
      '--label', 'berry.pool.fixture=' + root, '--user', process.getuid!() + ':' + process.getgid!(),
      '--mount', `type=bind,source=${root},target=${root}`, '--env', 'HOME=' + join(root, 'home'), image!, config])).stdout.trim()
    processOwner = {socket: host.slice(7), containerId}
  }
  const config = join(root, 'cloud.json')
  await writeFile(config, JSON.stringify({endpoint, directory: join(root, 'journal'),
    artifact, candidate, leaseMs, ...(processOwner ? {process: processOwner} : {})}), {mode: 0o600})
  console.log(JSON.stringify({config, pid: process.pid, ...(pool ? {incarnation: pool.incarnation} : {})}))
  await stopped.promise
} finally {
  clearTimeout(deadline)
  if (pool) await pool.close()
  if (processOwner) {
    await exec('docker', ['--host', 'unix://' + processOwner.socket, 'stop', '--time', '5', processOwner.containerId])
    await exec('docker', ['--host', 'unix://' + processOwner.socket, 'rm', processOwner.containerId])
  }
}
