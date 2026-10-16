import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Api} from '../clients/shared/api.ts'
import {readMachineInfo, readInstallations, readExecutionStatus, readPage, readObservation} from '../server/protocol.ts'
import {readAccount} from '../server/account.ts'
import {readServices, servicePresentation, serviceRecipient, readInterfaceOffers, readBrowserEvent, type ServiceView} from '../server/presentation.ts'
import {readComponents, readUI, readResolvedSurface, readMachineLimits} from '../server/observations.ts'

const agent = {id: 'agent', name: 'agent', target: 'routine', description: 'Public finite action', available: true, conversation: false}
const info = {machineId: 'machine', generation: 0, resettable: true, agents: [agent]}

test('limits observations preserve selected and applied values and refuse malformed review versions', () => {
  const applied = {calls: 1024, steps: 3072, concurrency: 2, timeout: 60000}
  const limits = {version: 7, selected: {...applied, concurrency: 6}, applied, reopenRequired: true}
  const observed = readMachineLimits({limits})!
  limits.selected.concurrency = 8
  assert.equal(observed.selected.concurrency, 6)
  assert.equal(observed.applied.concurrency, 2)
  assert.equal(observed.reopenRequired, true)
  assert.equal(readMachineLimits({limits: null}), null)
  assert.equal(readMachineLimits({configuration: {packages: []}}), null, 'Older hosts have no editable limits')
  for (const value of [{...limits, version: 0}, {...limits, version: 1.5}, {...limits, reopenRequired: 'yes'},
    {...limits, selected: {...applied, concurrency: 0}}, {...limits, applied: {...applied, timeout: -1}},
    {...limits, selected: {...applied, calls: -1}}, {...limits, applied: {}}])
    assert.throws(() => readMachineLimits({limits: value}), /machine limits/)
})

test('pending installation declarations carry a version without claiming an executable agent', () => {
  const pending = [{id: 'chosen', version: 7, reason: 'Connection is unavailable', agents: [
    {id: 'pending-agent', name: 'bridge', title: 'Bridge', description: 'Configured integration'},
  ]}]
  const observed = readMachineInfo({...info, pending})
  pending[0]!.agents[0]!.title = 'Later mutation'
  assert.equal(observed.pending![0]!.agents[0]!.title, 'Bridge')
  assert.equal(observed.pending![0]!.version, 7)
  assert.equal(observed.agents.length, 1)
  for (const value of [{...pending[0], version: -1}, {...pending[0], agents: [{...pending[0]!.agents[0], id: agent.id}]},
    {...pending[0], agents: [...pending[0]!.agents, ...pending[0]!.agents]}]) assert.throws(() => readMachineInfo({...info, pending: [value]}))
  assert.throws(() => readMachineInfo({...info, pending: [pending[0], {...pending[0], agents: []}]}))
  const selected = {id: 'chosen', version: 7, root: 'retained-package', permissions: ['bridge']}
  assert.deepEqual(readInstallations({selections: [selected]}), [selected])
  for (const invalid of [{...selected, preparation: 'accepted'}, {...selected, permissions: ['bridge', 'bridge']},
    {...selected, root: null}, {...selected, permissions: undefined, root: null, preparation: 'accepted'}])
    assert.throws(() => readInstallations({selections: [invalid]}))
})

test('agent icons reach clients only as embedded images', () => {
  const icon = {src: 'data:image/png;base64,iVBORw0KGgo=', sizes: ['48x48'], theme: 'dark'}
  assert.deepEqual(readMachineInfo({...info, agents: [{...agent, icons: [icon]}]}).agents[0]!.icons, [icon])
  for (const icons of [[], [{src: 'https://example.com/icon.png'}], [{...icon, src: 'data:text/html;base64,PHA+'}], [{...icon, sizes: ['large']}],
    [{...icon, mimeType: 'image/jpeg'}], [{...icon, theme: 'sepia'}], Array.from({length: 9}, () => icon)])
    assert.throws(() => readMachineInfo({...info, agents: [{...agent, icons}]}), /agent listing/, JSON.stringify(icons).slice(0, 80))
})

test('wire readers refuse malformed lifecycle declarations before a client can observe or retry them', async () => {
  const observed = readMachineInfo(info)
  assert.equal(Object.isFrozen(observed.agents[0]), true)
  agent.description = 'Changed by the producer after observation'
  assert.equal(observed.agents[0]!.description, 'Public finite action')
  for (const changed of [{...info, generation: -1}, {...info, agents: [{...agent, conversation: 'true'}]}, {...info, agents: [agent, agent]}]) {
    let calls = 0
    const api = new Api({url: 'http://127.0.0.1:8080', token: 'controlled-wire-token-at-least-32-characters'}, async () => {calls++; return Response.json(changed)})
    await assert.rejects(api.info(AbortSignal.timeout(1000)), /Invalid/)
    assert.equal(calls, 1, 'Invalid contracts are not transient transport failures')
  }
  assert.throws(() => readExecutionStatus({id: 'execution', instanceId: 'instance', status: 'idle', outcome: null,
    waitingInput: true, portCursor: 0, calls: [], port: {input: 'true', output: true}}), /port/)
})

test('a caller that stops waiting abandons the answer and leaves the accepted exchange to complete', async () => {
  let wire!: AbortSignal, respond!: (response: Response) => void
  const api = new Api({url: 'http://127.0.0.1:8080', token: 'controlled-wire-token-at-least-32-characters'}, async (_url, init) => {
    wire = init!.signal!
    return new Promise<Response>(resolve => {respond = resolve})
  })
  const caller = new AbortController(), pending = api.resource('ui', caller.signal, {operation: 'resolve'})
  await new Promise(resolve => setTimeout(resolve, 0))
  caller.abort()
  await assert.rejects(pending, {name: 'AbortError'})
  assert.equal(wire.aborted, false, 'The machine completes the request; cancelling the fetch would only fail it on the wire')
  respond(Response.json({}))
})

test('port provenance and call status must be valid data, not unchecked TypeScript assertions', () => {
  const message = {sequence: 1, at: 1, id: 'message', direction: 'output', kind: 'message', content: 'Output'}
  const page = {records: [message], cursor: 1, more: false, outcome: null}
  assert.equal(readPage(page).records[0]!.content, 'Output')
  assert.throws(() => readPage({...page, records: [{...message, source: {execution: 'someone-else'}}]}), /source/)
  assert.throws(() => readPage({...page, cursor: 4}), /page/)
  assert.throws(() => readObservation({executionId: 'execution', entry: 'agent', status: 'running', outcome: null,
    waitingInput: false, cursor: 1, more: false, calls: [{id: 'call', executionId: 'execution', parentCallId: null, childId: null,
      name: 'tool', kind: 'tool', status: 'apparently-done'}]}), /call/)
})

test('account entry refuses unknown contracts and malformed verification rather than opening a workspace', () => {
  const account = {contract: 'berry-cloud-account-v1', machineId: 'machine', origin: 'https://cloud.example', phase: 'connected',
    message: '', busy: false, access: {until: Date.now() + 60000}}
  assert.ok(readAccount(account).access)
  for (const changed of [{...account, contract: 'other'}, {...account, access: {}}, {...account, access: {until: 'tomorrow'}},
    {...account, machineId: ''}, {...account, billing: {purchases: null}}]) assert.throws(() => readAccount(changed))
  assert.equal(readAccount({...account, phase: 'signed-out', access: null}).access, null)
})

test('the shared account wire preserves hosted inventory and validates its account scope', () => {
  const accountId = '10000000-0000-4000-8000-000000000001', id = '20000000-0000-4000-8000-000000000001'
  const machine = {id, accountId, region: 'local', kind: 'local', desired: 'stopped', revision: '1', epoch: '0', refusal: null}
  const hosting = {data: {profile: null, machines: [machine], next: null, selected: null}, fresh: true, message: '', pending: null}
  const account = {contract: 'berry-cloud-account-v1', accountId, machineId: id, origin: 'https://cloud.example', phase: 'connected',
    message: '', busy: false, access: {until: 1000}, hosting}
  assert.deepEqual(readAccount(account).hosting, hosting)
  assert.throws(() => readAccount({...account, hosting: {...hosting, data: {...hosting.data, machines: [{...machine, accountId: id}]}}}), /account contract/)
  assert.throws(() => readAccount({...account, hosting: {...hosting, data: {...hosting.data, next: accountId}}}), /cursor/)
  assert.throws(() => readAccount({...account, hosting: {...hosting, pending: {accountId: id, requestId: 'request', input: {}}}}), /identity/)
})

test('service rendering follows a declared supported profile, never a URL or a driver name', () => {
  const service = {id: 'service', name: 'Test', driver: 'http', desired: 'running' as const, status: 'running' as const,
    observation: {url: 'http://127.0.0.1:8080/'}}
  const read = (value: unknown) => readServices({items: [value]}).items[0]!
  assert.equal(servicePresentation(read(service)), undefined)
  assert.equal(servicePresentation(read({...service, observation: {...service.observation, presentation: 'terminal/1'}})), 'terminal/1')
  assert.equal(servicePresentation(read({...service, observation: {...service.observation, presentation: 'future/2'}})), undefined)
  assert.equal(servicePresentation(read({...service, status: 'unknown', observation: {...service.observation, presentation: 'web/1'}})), undefined)
  assert.throws(() => read({...service, observation: {presentation: {url: 'unexpected'}}}), /presentation/)
  for (const url of ['javascript:alert(1)', 'file:///workspace/private', 'https://user:password@example.com/'])
    assert.throws(() => read({...service, observation: {presentation: 'web/1', url}}), /presentation URL/)
})

test('discovery validates actual presentation declarations and preserves unsupported profiles for explicit feedback', () => {
  const offer = {root: 'prepared', name: 'editor', title: 'Editor', fallback: 'Edit values', format: 'html', available: true}
  assert.deepEqual(readInterfaceOffers([offer]), [offer])
  const {format: _, ...missing} = offer
  assert.throws(() => readInterfaceOffers([missing]), /offer/)
  assert.throws(() => readUI({items: [], offers: [missing], pending: []}), /offer/)
  assert.throws(() => readComponents({contract: 'wrong', packages: [], selections: []}), /contract/)
  assert.throws(() => readBrowserEvent({type: 'state', active: null, busy: false, model: true, embedded: false, tabs: [], callId: {name: 'browser_tool'}}), /browser/)
  assert.equal(readBrowserEvent({type: 'state', active: null, busy: false, model: true, embedded: false, tabs: [], callId: 'exact-admitted-call'}).type, 'state')
})

test('a mount receipt cannot substitute a different publication, revision or executable URL scheme', () => {
  const source = {surface: 'surface:' + 'a'.repeat(64), revision: 1}
  const receipt = {...source, title: 'Original form', fallback: 'Read the original form', active: true, current: true,
    format: 'html', url: 'http://127.0.0.1:8080/scoped-view/'}
  assert.equal(readResolvedSurface(receipt, source).url, receipt.url)
  assert.throws(() => readResolvedSurface({...receipt, revision: 2}, source), /publication identity/)
  assert.throws(() => readResolvedSurface({...receipt, surface: 'surface:' + 'b'.repeat(64)}, source), /publication identity/)
  assert.throws(() => readResolvedSurface({...receipt, url: 'javascript:alert(1)'}, source), /mount URL/)
  assert.throws(() => readResolvedSurface({...receipt, url: 'https://user:password@example.com'}, source), /mount URL/)
  const inputRequest={question:'Choose',multiple:false,allowText:true,options:[]}
  assert.throws(() => readResolvedSurface({...receipt,inputRequest},source),/native input/)
  assert.throws(() => readResolvedSurface({...receipt,format:'input'},source),/native input/)
  assert.throws(() => readResolvedSurface({...receipt,format:'input',inputRequest},source),/native input/)
  const {url:_,...native}=receipt
  assert.equal(readResolvedSurface({...native,format:'input',inputRequest},source).inputRequest?.question,'Choose')
})

// An agent without a conversation opens through the site that calls it.
test('a process site names the installed agent its recipient calls, held directly or by reference', () => {
  const site = (configuration: unknown) => ({id: 'service:a', name: 'Calorie Tracker', driver: 'process', desired: 'running', status: 'running', configuration}) as ServiceView
  assert.equal(serviceRecipient(site({recipient: {entry: 'estimate', root: 'sha256:prepared'}})), 'sha256:prepared')
  assert.equal(serviceRecipient(site({recipient: {entry: 'estimate', root: {$ref: 'sha256:prepared'}}})), 'sha256:prepared')
  for (const configuration of [undefined, null, 'text', {recipient: null}, {name: 'Static site'}]) assert.equal(serviceRecipient(site(configuration)), undefined)
})
