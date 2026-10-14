import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {HostPoolServer} from '../../composition/host-pool-server.ts'
import {buildAssembly} from '../../composition/assembly.ts'

const [root, ...extra] = process.argv.slice(2)
if (!root || !isAbsolute(root) || extra.length) throw new Error('Supply one new private fixture directory')
await mkdir(root, {mode: 0o700})
for (const part of ['agent', 'volumes', 'journal']) await mkdir(join(root, part), {mode: 0o700})
await writeFile(join(root, 'agent/package.yaml'), 'kind: agent\nname: fixture/echo\nversion: "1"\ntitle: Echo\ndescription: Return supplied input.\nentry: echo\n')
await writeFile(join(root, 'agent/echo.md'), '---\nname: echo\ndescription: Return supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
const declaration = join(root, 'assembly.yaml')
await writeFile(declaration, 'capabilities: []\npackages: {fixture/echo: {version: "1", source: ./agent/package.yaml}}\nentry: fixture/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
const bundle = await buildAssembly(declaration), leaseMs = 10000, artifact = 'sha256:' + createHash('sha256').update(bundle).digest('hex')
await writeFile(declaration, (await readFile(declaration, 'utf8')).replace('timeout: 10000', 'timeout: 10001'))
const candidateBundle = await buildAssembly(declaration), candidate = 'sha256:' + createHash('sha256').update(candidateBundle).digest('hex')
const directory = fileURLToPath(new URL('../../', import.meta.url))
const pool = new HostPoolServer({root: join(root, 'volumes'), artifacts: new Map([[artifact, {bundle, directory}], [candidate, {bundle: candidateBundle, directory}]]), codeWorkers: 2, codeQueue: 32,
  storageWorkers: 2, leaseMs, components: {environment: {}}})
const stopped = Promise.withResolvers<void>(), stop = () => stopped.resolve(), socket = join(root, 'pool.sock')
process.once('SIGTERM', stop); process.once('SIGINT', stop)
const deadline = setTimeout(stop, 600000)
try {
  await pool.listen(socket)
  const config = join(root, 'cloud.json')
  await writeFile(config, JSON.stringify({socket, directory: join(root, 'journal'),
    artifact, candidate, leaseMs}), {mode: 0o600})
  console.log(JSON.stringify({config, pid: process.pid, incarnation: pool.incarnation}))
  await stopped.promise
} finally {clearTimeout(deadline); await pool.close()}
