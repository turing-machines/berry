import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {compose} from '../../composition/compose.ts'
import {HostComponents} from '../../composition/components.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {oauthFixture} from '../../evals/fixtures/oauth.ts'

// Explicit private IPC fixture for Cloud's hosted-edge browser witness. Real
// machine HTTP, persistent History and managed custody; only the provider is
// controlled. Never open the user's machine or environment credentials.
const [directory, browserOrigin] = process.argv.slice(2)
assert.ok(directory && browserOrigin && process.send)
const peer = await oauthFixture(browserOrigin), workspace = join(directory, 'workspace')
await mkdir(workspace, {recursive: true})
const configuration = {packages: [{package: 'berry/vault@1'}, {package: 'berry/mcp@5', config: {servers: [{id: 'resource',
  transport: 'http', url: peer.origin + '/mcp', tools: [], authorization: {secret: 'HOSTED_OAUTH', issuer: peer.origin, scopes: ['read']},
}]}}], capabilities: []}
let machine: Awaited<ReturnType<typeof compose>>, owner: HostComponents, host: Host, channel = '', url = ''
const signal = () => AbortSignal.timeout(15000)
async function open() {
  machine = await compose(join(directory!, 'history.sqlite'), [], 1)
  owner = await new HostComponents({workspace, state: join(directory!, 'machine'), environment: {}}, undefined, configuration).open()
  await owner.bind(machine, [], {version: 'hosted-oauth-witness', entries: () => []})
  const channels = owner.channels(machine)
  channel = channels.find(item => item.name.startsWith('mcp-auth-'))!.name
  host = new Host(machine, {token: 'isolated-machine-administrative-credential', limits: {calls: 4, steps: 8, concurrency: 1, timeout: 15000}},
    new SystemClock(), channels)
  url = await host.listen()
}
async function close() {await host?.close(); await owner?.close(); await machine?.close()}
async function inspect() {
  const channels = owner.channels(machine), snapshot: Record<string, unknown> = {}
  for (const name of [channel, 'secrets', 'components']) snapshot[name] = await channels.find(item => item.name === name)!.read(signal())
  const exported = Buffer.from(await machine.export()).toString()
  assert.ok(peer.tokens.every(token => !exported.includes(token) && !JSON.stringify(snapshot).includes(token)))
  return {url, channel, providerOrigin: peer.origin, machineId: machine.id, ...peer.counts(), browsers: peer.browsers,
    secretsExcluded: true, executions: machine.queries.list({limit: 1}).items.length, snapshot}
}
await open()
process.send!(await inspect())
let pending = Promise.resolve()
process.on('message', (input: {id: number; action: string}) => {
  pending = pending.then(async () => {
    if (input.action === 'restart') {await close(); await open()}
    else assert.equal(input.action, 'inspect')
    process.send!({id: input.id, value: await inspect()})
  }).catch(error => {process.send!({id: input.id, error: String(error)})})
})
process.once('disconnect', () => {void pending.finally(async () => {await close(); await peer.close()})})
