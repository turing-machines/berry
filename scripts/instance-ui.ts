import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { instanceUIFixture } from '../tests/fixtures/instance-ui.ts'
import { Host } from '../composition/host.ts'
import {buildComposition} from '../native/build.ts'
import {CloudAccount} from '../composition/cloud-account.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {accountService} from '../evals/fixtures/account-service.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-instance-ui-'))
console.log(`Instance UI witness: ${directory}`)
const f = await instanceUIFixture()
const peer = await accountService()
Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-interface-password', name: 'Interface evaluator'})
const vault = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
secrets.admit('vault', 'Isolated interface vault', vault)
const access = new ComponentAccess(f.machine, f.clock, 'interface-account')
const account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
  stores: () => secrets.snapshot(), credentials: secrets.manage('Interface account', [{name: 'INTERFACE_ACCOUNT', destination: 'cloud:interface-account'}])},
{id: 'interface-account', origin: peer.origin, secret: 'INTERFACE_ACCOUNT'})
await account.start()
await account.send({action: 'signin', email: peer.email, password: peer.state.password}, AbortSignal.timeout(10000))
const launcher=await f.machine.prepare(buildComposition([{path:'launch.md',content:`---
name: launch
description: Launch an application through the ordinary development Tool.
language: javascript
tools:
  - machine.package.start
---
export default async function(input, tools) { return tools["machine.package.start"](input); }`}],'launch',[],["machine.package.start"]),["machine.package.start"])
const graphical = await f.machine.prepare(buildComposition([{path:'board.md',content:`---
name: board
description: An application with only a graphical interface.
language: javascript
---
export default async function () { return null }`}], 'board', [], [], [], [
  {uri:'file:///board.html',mimeType:'text/html',blob:Buffer.from('<!doctype html><html><body><h1>Graphical workspace</h1></body></html>').toString('base64')},
], ['board','alternative'].map(name => ({name,title:name==='board'?'Board':'Alternative board',fallback:'Graphical workspace',format:'html',entry:'board',index:'file:///board.html',actions:[]}))), [])
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const sites = await f.machine.prepare(buildComposition([], null, [], [], [], [
  {uri:'file:///site.html', mimeType:'text/html', blob:Buffer.from('<!doctype html><html><body><h1>Attached service interface</h1></body></html>').toString('base64')},
]), [])
const serviceRoots = await Promise.all([true, false].map(conversation => {
  const name = conversation ? 'service_conversation' : 'service_graphical'
  return f.machine.prepare(buildComposition([{path:name+'.md', content:`---
name: ${name}
description: Explicit service interface attachment.
${conversation ? 'model: {select: {operation: generation}}\nconversation: true' : 'language: javascript'}
port: {input: true, output: true, limits: {messages: 64, bytes: 8192, pending: 8}}
tools: [serve]
---
${conversation ? 'Serve an explicitly attached interface. Call serve using the exact prepared root in the input, with name service_conversation, index file:///site.html and scope instance. Then report readiness.' : `export default async (input, tools, context) => {
  await tools["machine.service.serve"]({root: input, name: '${name}', index: 'file:///site.html', scope: 'instance'});
  context.emit('Service interface ready.');
  await context.receive();
  return 'Finished';
}`}`}], name, [], ["machine.service.serve"]), ["machine.service.serve", ...(conversation ? ['openrouter-haiku'] : [])])
}))
const executable = process.env.BERRY_DESKTOP_EXECUTABLE
const presentations = !!executable && process.env.BERRY_PRESENTATION_WINDOWS === '1'
const assets = presentations ? undefined : await serveAssets(resolve('clients/app/dist'), 0)
const client = assets?.url ?? 'http://127.0.0.1:18892'
const token = randomBytes(32).toString('hex')
// Keep the test notebook in the ordinary installed launcher, independently of
// the configured primary entry's one-chat client policy.
const entry = f.machine.installations.find(item => item.root === f.root)!.installation.exports.find(item => item.name === 'save')!
const host = new Host(f.machine, {token, entry, clientOrigin: client,
  limits: {calls: 32, steps: 96, concurrency: 2, timeout: 180000}}, f.clock, [f.ui.resource, f.hosting.resource, account])
try {
  const machine = await host.listen(), config = join(directory, 'configuration.json')
  const translate = (path:string) => {
    if (!executable || process.platform==='win32') return path
    const result=spawnSync('wslpath',['-w',resolve(path)],{encoding:'utf8'})
    assert.equal(result.status,0)
    return result.stdout.trim()
  }
  const node=executable ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required for Windows acceptance')
  writeFileSync(config, JSON.stringify({client, presentations, machine, token, root:f.root, launcher, graphical, sites, serviceRoots, artifacts: translate(directory),
    ...(executable ? {executable} : {})}), {mode: 0o600})
  const child = spawn(node, [translate('clients/app/scripts/instance-ui.mjs'), translate(config)], {stdio: 'inherit', timeout: 90000})
  const status = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(status, 0)
  const publications = await f.ui.surfaces.list()
  assert.equal(publications.length, 6)
  assert.equal(new Set(publications.filter(item=>item.instanceId).map(item => item.instanceId)).size, 4)
  assert.deepEqual(await Promise.all(publications.slice(0,2).map(async p => (await f.machine.state!.get('user', `notes:${p.instanceId}`)).value)),
    [['graphics A'], ['conversation B']])
  assert.equal(f.requests.length, 6, 'Two explicit chat messages and one explicit service start generate; opening interfaces performs no inference')
  console.log("PASS: one instance presentation path for launcher, external invocation and machine.package.start; exact attachment, no rendering inference")
} finally {await host.close(); await f.close(); await assets?.close(); await account.close(); vault.close(); await peer.close()}
