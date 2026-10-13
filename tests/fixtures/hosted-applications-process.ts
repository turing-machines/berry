import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {compose} from '../../composition/compose.ts'
import {Hosting} from '../../composition/hosting.ts'
import {Host} from '../../composition/host.ts'
import {HttpServiceDriver} from '../../composition/http-service.ts'
import {LocalComputerResource} from '../../components/computer/resource.ts'
import {ProcessServiceDriver} from '../../components/computer/service.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {buildComposition} from '../../native/build.ts'
import {compositionLoader} from '../../composition/native.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {HostChannel} from '../../server/channel.ts'
import {readAccount} from '../../server/account.ts'

// An explicit executable boundary for Cloud acceptance. Real persistent machine,
// Services, packaged Site and local Node process; no user profile or provider.
const [directory] = process.argv.slice(2)
assert.ok(directory && process.send)
const workspacePath = join(directory, 'workspace'), clock = new SystemClock()
await mkdir(workspacePath, {recursive: true})
const portOwner = createServer()
await new Promise<void>(resolve => portOwner.listen(0, '127.0.0.1', resolve))
const port = (portOwner.address() as {port: number}).port
await new Promise<void>(resolve => portOwner.close(() => resolve()))
await writeFile(join(workspacePath, 'server.mjs'), `import {createServer} from 'node:http';
let count = 0;
createServer(async (req, res) => {
  if (req.url === '/stream') {res.writeHead(200, {'content-type':'text/event-stream'}); res.write('data: ready\\n\\n');
    const timer=setInterval(()=>res.write('data: alive\\n\\n'),100); res.once('close',()=>clearInterval(timer)); return;}
  if (req.url === '/redirect') {res.writeHead(302, {location:'/'}).end(); return;}
  if (req.url === '/lost' && req.method === 'POST') {count++; res.destroy(); return;}
  if (req.url === '/') {res.writeHead(200, {'content-type':'text/html'}).end('<!doctype html><title>Hosted API</title><input aria-label="Note"><button id="send">Send once</button><output id="result"></output><script>document.querySelector("button").onclick=async()=>{document.querySelector("output").textContent=JSON.stringify(await(await fetch("/api",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer application-only"},body:JSON.stringify({note:document.querySelector("input").value})})).json())}</script>');return;}
  if (req.url === '/api') {let body=''; for await(const chunk of req) body+=chunk;
    if (req.method==='POST') count++;
    res.writeHead(200, {'content-type':'application/json','set-cookie':['application=own; Path=/; Secure; SameSite=None; Partitioned','__Host-berry-application=forged; Secure; Path=/']});
    res.end(JSON.stringify({count,method:req.method,body,authorization:req.headers.authorization??null,cookie:req.headers.cookie??null,internal:Object.keys(req.headers).filter(n=>n.startsWith('x-berry-'))}));return;}
  res.writeHead(404, {'content-type':'application/json'}).end('{}');
}).listen(${port}, '127.0.0.1');`)
const resources = [
  {uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from('<!doctype html><title>Hosted static site</title><link rel="stylesheet" href="style.css"><h1>Cloud application</h1><script src="app.js"></script>').toString('base64')},
  {uri: 'file:///style.css', mimeType: 'text/css', blob: Buffer.from('h1 {color: rgb(0, 128, 0)}').toString('base64')},
  {uri: 'file:///app.js', mimeType: 'text/javascript', blob: Buffer.from('document.querySelector("h1").dataset.ready="yes"').toString('base64')},
]
let machine!: Awaited<ReturnType<typeof compose>>, hosting!: Hosting, host: Host, workspace: Workspace, computer: LocalComputerResource, code: JavaScript, url = ''
let account: Json = {contract: 'berry-cloud-account-v1', origin: 'http://127.0.0.1', phase: 'signed-out', message: '', busy: false, access: null}
let access: Json | undefined
// Cloud supplies the UI projection of its already-issued real session receipt.
// This fixture does not exercise signup, billing or native-account enrollment.
const accountChannel: HostChannel = {name: 'account', read: async () => account,
  send: async value => {
    if (access && value && typeof value === 'object' && 'action' in value && value.action === 'machine-access') return access
    assert.deepEqual(value, {action: 'session'}); return account
  }, async *subscribe() {yield account}}
async function open() {
  workspace = new Workspace(workspacePath)
  code = new JavaScript()
  computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock)
  machine = await compose(join(directory!, 'history.sqlite'), machine => {
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, computer)])
    return hosting.bindings
  }, 2, {load: compositionLoader(new ModelCatalog([]), ['machine.service.serve', 'machine.service.start'], code)})
  host = new Host(machine, {token: 'isolated-machine-administrative-credential', limits: {calls: 8, steps: 16, concurrency: 2, timeout: 30000}}, clock, [hosting.resource, accountChannel])
  url = await host.listen()
}
async function close() {await host?.close(); await computer?.close(); await workspace?.close(); await machine?.close(); await code?.close()}
async function inspect() {return {url, machineId: machine.id, services: await hosting.services.list()}}
async function publishAuthored(authored: {html: string; server: string}) {
  assert.ok(typeof authored.html === 'string' && typeof authored.server === 'string' && authored.html.length + authored.server.length < 1048576)
  const selected = createServer()
  await new Promise<void>(resolve => selected.listen(0, '127.0.0.1', resolve))
  const port = (selected.address() as {port: number}).port
  await new Promise<void>(resolve => selected.close(() => resolve()))
  await mkdir(join(workspacePath, 'authored'), {recursive: true})
  await writeFile(join(workspacePath, 'authored/server.mjs'), authored.server)
  const root = await machine.prepare(buildComposition([], null, [], [], [], [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(authored.html).toString('base64')}]), [])
  for (const [tool, input] of [
    ['machine.service.serve', {name: 'Model counter', root, index: 'file:///index.html', restore: true}],
    ['machine.service.start', {name: 'Model API', command: process.execPath, args: ['server.mjs', String(port)], cwd: 'authored', url: 'http://127.0.0.1:' + port + '/', restore: true}],
  ] as const) {
    const entry = {path: 'launch.md', content: `---\nname: launch\ndescription: Admit one authored application.\nlanguage: javascript\ninput: {type: object}\noutput: {type: object}\ntools: [${tool}]\n---\nexport default (input, tools) => tools[${JSON.stringify(tool)}](input)`}
    const accepted = await machine.prepare(buildComposition([entry], 'launch', [], [tool]), [tool])
    const result = await machine.run(await machine.invoke(accepted, 'launch', input as Json, {calls: 4, steps: 16, concurrency: 1, deadline: Date.now() + 40000}))
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.equal((result.content as {status: string}).status, 'running', JSON.stringify(result))
  }
}
await open()
const root = await machine.prepare(buildComposition([], null, [], [], [], resources), [])
for (const [name, input] of [
  ['machine.service.serve', {name: 'Cloud static', root, index: 'file:///index.html'}],
  ['machine.service.start', {name: 'Cloud API', command: process.execPath, args: ['server.mjs'], url: 'http://127.0.0.1:' + port + '/', restore: true}],
] as const) {
  const binding = hosting.bindings.find(item => item.id === name)!
  assert.ok('tool' in binding)
  const outcome = await binding.tool.execute(input as Json, {id: name, signal: AbortSignal.timeout(40000)})
  assert.equal(outcome.isError, false, JSON.stringify(outcome))
}
process.send!(await inspect())
let pending = Promise.resolve()
process.on('message', (input: {id: number; action: string; serviceId?: string; account?: Json; access?: Json; authored?: {html: string; server: string}}) => {
  pending = pending.then(async () => {
    if (input.action === 'restart') {await close(); await open()}
    else if (input.action === 'stop') await hosting.services.stop(input.serviceId!)
    else if (input.action === 'restart-service') await hosting.services.restart(input.serviceId!)
    else if (input.action === 'resume-service') await hosting.services.resume(input.serviceId!)
    else if (input.action === 'account') {readAccount(input.account); account = input.account!; access = input.access}
    else if (input.action === 'publish-authored') await publishAuthored(input.authored!)
    else assert.equal(input.action, 'inspect')
    process.send!({id: input.id, value: await inspect()})
  }).catch(error => {process.send!({id: input.id, error: String(error)})})
})
process.once('disconnect', () => {void pending.finally(close)})
