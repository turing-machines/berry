import assert from 'node:assert/strict'
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash, randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {accountService} from '../fixtures/account-service.ts'
import {discoverRuntimes, inspectRuntime} from '../../adapters/discovery/executables.ts'
import {readACPConfiguration} from '../../components/acp/configuration.ts'
import {ACPResource} from '../../components/acp/resource.ts'
import {LocalComputerResource} from '../../components/computer/resource.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {Communication} from '../../composition/communication.ts'
import {machineTool} from '../../composition/machine-description.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {htmlRenderer, jsonRenderer} from '../../composition/ui-renderers.ts'
import {instanceTools} from '../../composition/instance.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {Agents} from '../../machine/agents.ts'
import {address} from '../../machine/memory/value.ts'
import {Api} from '../../clients/shared/api.ts'
import {inspectConversationFeed} from '../journeys/conversation-feed.ts'

export default scenario({id: 'acp-client-projection', version: '15', boundary: 'contract', modelMode: 'controlled', timeoutMs: 300000,
  evidenceBytes: 33554432,
  description: 'The shipped ACP composition and actual shared browser client project an independent protocol peer through normal account admission, streaming, reports, commands, loss and inert reload.',
  async run(context) {
    const buildRoot = join(context.directory, 'client-source')
    await cp(process.cwd(), buildRoot, {recursive: true, verbatimSymlinks: true})
    const build = await ProcessDriver.start(context, 'client-build', 'npm', ['--prefix', buildRoot, 'run', 'client:build'])
    assert.equal((await build.wait(context.signal)).code, 0)
    const {serveAssets} = await import(new URL('../../clients/desktop/assets.mjs', import.meta.url).href)
    const assets = await serveAssets(join(buildRoot, 'clients/app/dist'), 0)
    context.defer('assets', () => assets.close())
    const clock = new SystemClock(), code = new JavaScript(), workspace = new Workspace(context.workspace)
    const home = join(context.directory, 'native-home'), bin = join(context.directory, 'bin')
    await Promise.all([mkdir(home), mkdir(bin)])
    // Model the native adapters that keep selectors only in their live process.
    await writeFile(join(home, 'transient-config'), '')
    await writeFile(join(home,'require-login'),'true');await writeFile(join(home,'terminal-login'),'true')
    const command = join(bin, 'independent-agent')
    await writeFile(command, '#!' + process.execPath + '\n' + await readFile(new URL('../../tests/fixtures/acp-peer.mjs', import.meta.url), 'utf8'), {mode: 0o700})
    const profiles = [{id: 'independent', title: 'Independent protocol peer', commands: {[process.platform]: ['independent-agent']}, args: []}]
    const scope = {platform: process.platform, paths: [bin], workspace: context.workspace}
    const discovery = await discoverRuntimes(profiles, scope, context.signal)
    const reviewed = await inspectRuntime(discovery.candidates[0]!, scope, profiles, context.signal)
    const configuration = readACPConfiguration({runtime: reviewed, cwd: context.workspace, home, seconds: 60,
      session: {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}})
    const computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? ''}, clock, undefined, undefined, join(context.directory, 'processes'), workspace)
    const permissions = ['acp.session', "machine.catalog.read", "computer.read_text", "machine.call.read", "machine.call.send", "machine.call.cancel", "machine.user.request", "machine.user.terminal", "machine.ui.unpublish", "machine.ui.publish", "machine.instance.send", "machine.instance.read", "machine.instance.state.read", "machine.instance.state.write"]
    let resource!: ACPResource, ui!: UIHost
    const machine = await compose(join(context.directory, 'history'), machine => {
      resource = new ACPResource('acp', computer, configuration, context.workspace, new ComponentAccess(machine, clock, 'acp').state,undefined,clock,workspace,machine.retain.bind(machine))
      ui = new UIHost(machine, clock, [htmlRenderer, jsonRenderer])
      return [machineTool(machine, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
        components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()}),
        resource.sessionBinding, ...computer.bindings.filter(item=>item.id==="computer.read_text"), ...new Communication(machine, clock, permissions).bindings, ...ui.bindings, ...instanceTools(machine, ui.instanceScope)]
    }, 4, {log: context.log, clock, load: compositionLoader(new ModelCatalog([]), permissions, code)})
    context.defer('runtime', async () => {await resource.close(); await machine.close(); await ui.close(); await code.close(); await computer.close(); await workspace.close()})
    const root = await machine.prepare(packageBundle(buildComposition([{path: 'conversation.md',
      content: (await readFile(new URL('../../bundles/acp/conversation.md', import.meta.url), 'utf8')).replace('tools:\n',"tools:\n  - computer.read_text\n")},
      {path: 'call_tool.md', content: await readFile(new URL('../../bundles/acp/call_tool.md', import.meta.url), 'utf8')}], 'conversation', [], ['acp.session',...permissions]),
    {name: 'test/acp-client', version: '1'}, {conversation: {title: 'Independent agent', description: 'Controlled ACP peer', entry: 'conversation'}}), permissions,{'acp.session':'acp.session'})
    await machine.selectInstallation('acp-client', 0, root)
    const entry = machine.installations.find(item => item.root === root)!.installation.exports[0]!
    const limits = {calls: 512, steps: 4096, concurrency: 4, timeout: 120000}
    const agents = new Agents(machine, {entry, limits}, clock), executionId = await agents.open(agents.entry!)
    const service = await accountService(), password = 'controlled-acp-password'
    Object.assign(service.state, {registered: true, verified: true, password, name: 'ACP evaluator'})
    context.defer('account-peer', () => service.close())
    const vault = new SecretVault('vault', join(context.directory, 'vault')), secrets = new Secrets(machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Evaluation Vault', vault)
    const ceiling = new MachinePermissions(machine.state!); await ceiling.initialize(permissions)
    const account = new CloudAccount({clock, machineId: machine.id, permissions: ceiling,
      namespace: 'component:' + address(['cloud', 'account']).slice(7), state: new ComponentAccess(machine, clock, 'cloud').state,
      stores: () => secrets.snapshot(), credentials: secrets.manage('ACP evaluation', [{name: 'BERRY_CLOUD', destination: 'cloud:cloud'}])},
    {id: 'cloud', origin: service.origin, secret: 'BERRY_CLOUD'})
    await account.start()
    context.defer('account', async () => {await account.close(); await vault.close()})
    const token = randomBytes(32).toString('hex'), host = new Host(machine, {token, entry, executionId, limits, clientOrigin: assets.url}, clock, [ui.resource, account, resource.terminalChannel], undefined, undefined, context.log)
    context.defer('host', () => host.close())
    const connection = {url: await host.listen(), token}, api = new Api(connection, fetch, undefined, context.log)
    context.collect('history', async signal => {await context.evidence.save('history.bundle', api.export(undefined, signal), 'application/json')})
    const trace = async () => (await readFile(join(home, 'native.log'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    context.collect('native', async () => {await context.evidence.json('native-trace', await trace())})
    // Chromium's Unix socket path is bounded; qualification directories can be
    // much longer. /tmp is private to this trial's existing isolation owner.
    const browserTemporary = await mkdtemp('/tmp/berry-acp-browser-'), previousTemporary = process.env.TMPDIR
    process.env.TMPDIR = browserTemporary
    context.defer('browser-temporary', async () => {
      if (previousTemporary === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previousTemporary
      await rm(browserTemporary, {recursive: true, force: true})
    })
    const executablePath = typeof context.input.chromium === 'string' ? context.input.chromium : chromium.executablePath()
    await context.evidence.json('browser-identity', {digest: createHash('sha256').update(await readFile(executablePath)).digest('hex')})
    const browser = await chromium.launch({headless: true, executablePath})
    context.defer('browser', () => browser.close())
    const profile = await browser.newContext({viewport: {width: 1200, height: 900}}), page = await profile.newPage()
    page.setDefaultTimeout(15000)
    const errors: string[] = []
    const actions: unknown[] = [], gestures: unknown[] = []
    page.on('request', request => {
      if(request.method()!=='POST' || !request.url().endsWith('/resources/ui'))return
      try {const {operation,action,requestId}=request.postDataJSON();if(operation==='act')actions.push({operation,action,requestId})}catch{}
    })
    await page.exposeFunction('recordReviewGesture',(event:unknown)=>{if(gestures.length<1024)gestures.push(event)})
    await page.addInitScript(()=>{
      for(const type of ['mousedown','mouseup','click'])document.addEventListener(type,event=>{
        const target=event.target instanceof Element ? event.target.closest('button,[role="button"]') : null
        if(!target)return
        const {top,left,width,height}=target.getBoundingClientRect()
        void (window as unknown as {recordReviewGesture(event:unknown):Promise<void>}).recordReviewGesture({type,at:Date.now(),label:target.getAttribute('aria-label')??target.textContent,top,left,width,height})
      },true)
    })
    page.on('pageerror', error => errors.push(error.message))
    context.collect('client', async () => {
      await context.evidence.json('page-errors', errors)
      await context.evidence.json('review-actions',{actions,gestures})
      await context.evidence.text('visible-client',await page.locator('body').innerText())
      await context.evidence.save('client.png', await page.screenshot({fullPage: true}), 'image/png')
    })
    await page.goto(assets.url)
    await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(connection.url)
    await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(token)
    await page.getByRole('switch', {name: 'Machine runs on this device', exact: true}).click()
    await page.getByRole('button', {name: 'Connect', exact: true}).click()
    await page.getByRole('button', {name: 'Continue with Email', exact: true}).click()
    assert.equal(await page.getByRole('textbox', {name: 'Message', exact: true}).count(), 0)
    await page.getByRole('textbox', {name: 'Email', exact: true}).fill(service.email)
    await page.getByLabel('Password', {exact: true}).fill(password)
    await page.getByRole('button', {name: 'Sign in', exact: true}).click()
    const input = page.getByRole('textbox', {name: 'Message', exact: true})
    await input.waitFor()
    await page.getByText('Sign in to Independent peer',{exact:true}).first().waitFor()
    const question=page.getByRole('button',{name:'Answer question',exact:true})
    if(await question.count())await question.last().click()
    await page.getByRole('button',{name:'Native subscription',exact:true}).click()
    await page.getByRole('button',{name:'Send answers',exact:true}).click()
    await page.getByRole('button',{name:'Take terminal control',exact:true}).click()
    await page.getByLabel('Terminal input',{exact:true}).fill('controlled-authorization')
    await page.getByRole('button',{name:'Send to terminal',exact:true}).click()
    await page.getByText('Sign-in process finished. Continue below.',{exact:true}).waitFor()
    await context.evidence.save('native-login.png',await page.screenshot({fullPage:true}),'image/png')
    await page.getByRole('button',{name:'Continue after sign-in',exact:true}).click()
    assert.equal((await trace()).filter(event=>event.type==='terminal-login').length,1)
    await input.fill('Keep this settings draft')
    await page.getByRole('button', {name: 'Session settings', exact: true}).click()
    assert.equal((await trace()).filter(event => event.type === 'prompt').length, 0, 'Inspect is not inference')
    await page.getByRole('button', {name: 'Model: Careful', exact: true}).click()
    await page.getByRole('button', {name: 'Focus: Off', exact: true}).click()
    await page.getByRole('button', {name: 'Focus: On', exact: true}).waitFor()
    await context.evidence.save('settings.png', await page.screenshot({fullPage: true}), 'image/png')
    await page.getByRole('button', {name: 'Close session settings', exact: true}).click()
    assert.equal(await input.inputValue(), 'Keep this settings draft')
    await page.reload(); await input.waitFor()
    await page.getByRole('button', {name: 'Session settings', exact: true}).click()
    await page.getByRole('button', {name: 'Model: Careful (selected)', exact: true}).waitFor()
    await page.getByRole('button', {name: 'Focus: On', exact: true}).waitFor()
    await page.getByRole('button', {name: 'Close session settings', exact: true}).click()
    assert.deepEqual((await trace()).filter(event => event.type === 'configure').map(event => [event.params.configId, event.params.value]),
      [['engine', 'careful'], ['focus', true]], 'The retained connection applies each explicit settings change once')
    assert.equal((await trace()).filter(event => event.type === 'prompt').length, 0, 'Restoring settings does not reapply them or send the draft')
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', {name: 'Attach files', exact: true}).click()
    const uploaded = Buffer.alloc(4 * 1048576, 0xe7)
    await (await chooser).setFiles([{name: 'note.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Independent attachment bytes')},
      {name: 'large.pdf', mimeType: 'application/pdf', buffer: uploaded}])
    await page.getByText('large.pdf', {exact: true}).waitFor()
    await page.getByText('note.pdf', {exact: true}).waitFor()
    await input.fill('Attachment check'); await page.getByRole('button', {name: 'Send', exact: true}).click()
    await page.getByText('Reply 1: Attachment check', {exact: true}).waitFor()
    const attached = (await trace()).find(event => event.type === 'prompt')
    assert.equal(attached.parts[1].type, 'resource_link')
    assert.deepEqual(await readFile(new URL(attached.parts[1].uri)), Buffer.from('Independent attachment bytes'))
    assert.equal(attached.parts[3].type, 'resource_link')
    assert.deepEqual(await readFile(new URL(attached.parts[3].uri)), uploaded)
    assert.deepEqual(attached.settings.map((option: {currentValue: unknown}) => option.currentValue), ['careful', true])
    await writeFile(join(home, 'hold-rich'), '')
    await input.fill('rich'); await page.getByRole('button', {name: 'Send', exact: true}).click()
    await page.getByText('Live final', {exact: true}).waitFor()
    assert.equal(await page.getByText('Live final answer.', {exact: true}).count(), 0)
    await page.getByTestId('activity-report').getByRole('button', {name: 'Update example: Completed', exact: true}).click()
    await page.getByText('/example.txt', {exact: true}).waitFor()
    await page.getByText('before', {exact: true}).waitFor()
    await page.getByText('after', {exact: true}).waitFor()
    assert.equal(await page.getByTestId('activity-report').count(), 2)
    await context.evidence.save('streaming.png', await page.screenshot({fullPage: true}), 'image/png')
    await rm(join(home, 'hold-rich'))
    await page.getByText('Live final answer.', {exact: true}).waitFor()
    await input.fill('/rev')
    await page.getByRole('button', {name: 'Use /review', exact: true}).click()
    assert.equal(await input.inputValue(), '/review ')
    assert.equal((await trace()).filter(event => event.type === 'prompt').length, 2)
    await input.fill('Keep this draft')
    await page.reload(); await input.waitFor()
    await page.getByText('Live final answer.', {exact: true}).waitFor()
    assert.equal(await input.inputValue(), 'Keep this draft')
    assert.equal(await page.getByTestId('activity-report').count(), 2)
    assert.equal((await trace()).filter(event => event.type === 'prompt').length, 2)
    await page.setViewportSize({width: 390, height: 844})
    await input.fill('/'); await page.getByRole('button', {name: 'Use /review', exact: true}).waitFor()
    await context.evidence.save('narrow.png', await page.screenshot({fullPage: true}), 'image/png')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.getByRole('button', {name: 'Session settings', exact: true}).click()
    await page.getByRole('button', {name: 'Model: Careful (selected)', exact: true}).waitFor()
    await context.evidence.save('narrow-settings.png', await page.screenshot({fullPage: true}), 'image/png')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.getByRole('button', {name: 'Close session settings', exact: true}).click()
    await input.fill('form'); await page.getByRole('button', {name: 'Send', exact: true}).click()
    await page.getByLabel('Task title', {exact:true}).fill('Reviewed in Berry')
    await page.getByLabel('Copies', {exact:true}).fill('2')
    await page.getByRole('button', {name:'Code',exact:true}).click()
    await page.getByText('Draft saved',{exact:true}).waitFor()
    assert.equal(await page.getByLabel('Copies',{exact:true}).inputValue(),'2', 'Presentation refresh must not reload an older draft over the current edit')
    await page.reload();await input.waitFor()
    await page.getByRole('button',{name:'Answer question',exact:true}).click()
    await page.getByLabel('Task title',{exact:true}).waitFor()
    await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('input[aria-label="Task title"]')?.value==='Reviewed in Berry')
    assert.equal(await page.getByLabel('Copies',{exact:true}).inputValue(),'2')
    await page.getByRole('button',{name:'No · Selected',exact:true}).waitFor()
    await page.getByRole('button',{name:'Code · Selected',exact:true}).waitFor()
    // Two real views must not silently overwrite the same publication draft.
    const other=await profile.newPage()
    other.setDefaultTimeout(15000)
    other.on('pageerror',error=>errors.push(error.message))
    context.collect('competing-client',async()=>{
      if(!other.isClosed()) {
        await context.evidence.save('competing-client.png',await other.screenshot({fullPage:true}),'image/png')
        await context.evidence.save('competing-client.txt',Buffer.from(await other.locator('body').innerText()),'text/plain')
      }
    })
    await other.goto(assets.url)
    // Connection credentials are deliberately scoped to a browser window.
    // Join through the ordinary UI instead of assuming shared localStorage.
    await other.getByRole('textbox',{name:'Machine address',exact:true}).fill(connection.url)
    await other.getByRole('textbox',{name:'Access token',exact:true}).fill(token)
    await other.getByRole('switch',{name:'Machine runs on this device',exact:true}).click()
    await other.getByRole('button',{name:'Connect',exact:true}).click()
    await other.getByRole('button',{name:'Answer question',exact:true}).click()
    await other.waitForFunction(()=>document.querySelector<HTMLInputElement>('input[aria-label="Copies"]')?.value==='2')
    await page.getByLabel('Copies',{exact:true}).fill('3')
    await page.getByText('Draft saved',{exact:true}).waitFor()
    await other.getByLabel('Task title',{exact:true}).fill('Unconfirmed local edit')
    await other.getByRole('button',{name:'Reload saved draft',exact:true}).waitFor()
    assert.equal(await other.getByRole('button',{name:'Send answers',exact:true}).isDisabled(),true)
    assert.equal(await other.getByLabel('Task title',{exact:true}).inputValue(),'Unconfirmed local edit')
    await context.evidence.save('form-conflict.png',await other.screenshot({fullPage:true}),'image/png')
    await other.getByRole('button',{name:'Reload saved draft',exact:true}).click()
    await other.waitForFunction(()=>document.querySelector<HTMLInputElement>('input[aria-label="Task title"]')?.value==='Reviewed in Berry'
      && document.querySelector<HTMLInputElement>('input[aria-label="Copies"]')?.value==='3')
    await other.close()
    await page.getByLabel('Copies',{exact:true}).fill('2')
    await page.getByText('Draft saved',{exact:true}).waitFor()
    await context.evidence.save('form.png',await page.screenshot({fullPage:true}),'image/png')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    await page.getByRole('button',{name:'Send answers',exact:true}).click()
    await page.getByText('Interaction: accept',{exact:true}).waitFor()
    const form=(await trace()).find(event=>event.type==='elicitation')
    assert.deepEqual(form.result,{action:'accept',content:{title:'Reviewed in Berry',count:2,enabled:false,tags:['code'],style:'brief'}})
    const opens:string[]=[]
    await page.exposeFunction('recordExternalConsent',(url:string)=>opens.push(url))
    await page.evaluate(()=>{window.open=((url:unknown)=>{void (window as unknown as {recordExternalConsent(url:unknown):Promise<void>}).recordExternalConsent(url);return null}) as typeof window.open})
    await input.fill('link');await page.getByRole('button',{name:'Send',exact:true}).click()
    await page.getByText('https://example.invalid/connect',{exact:true}).waitFor()
    assert.deepEqual(opens,[])
    await page.getByRole('button',{name:'Continue in browser',exact:true}).click()
    await page.waitForFunction(()=>document.body.innerText.includes('Navigation consent recorded'))
    assert.deepEqual(opens,['https://example.invalid/connect'])
    await page.reload();await input.waitFor()
    assert.deepEqual(opens,['https://example.invalid/connect'])
    await writeFile(join(context.workspace,'acp-note.txt'),'First\r\nSecond 🍓\r\nThird\r\n')
    await input.fill('file-edit');await page.getByRole('button',{name:'Send',exact:true}).click()
    await page.getByText('File written',{exact:true}).waitFor()
    assert.equal(await readFile(join(context.workspace,'acp-note.txt'),'utf8'),'Updated through ACP\n')
    await page.getByTestId('activity-report').getByRole('button',{name:'Write file: Completed',exact:true}).waitFor()
    await input.fill('terminal-tail');await page.getByRole('button',{name:'Send',exact:true}).click()
    await page.getByText('Terminal released',{exact:true}).waitFor()
    await page.getByTestId('activity-report').getByRole('button',{name:'Run command: Completed',exact:true}).click()
    await page.getByText('🍓Z',{exact:true}).waitFor()
    await context.evidence.save('host-operations.png',await page.screenshot({fullPage:true}),'image/png')
    await input.fill('berry-tool');await page.getByRole('button',{name:'Send',exact:true}).click()
    await page.getByText('Berry tool:',{exact:false}).waitFor()
    const nativeResult=(await trace()).find(item=>item.type==='mcp-result').result
    assert.equal(nativeResult.isError,false)
    assert.equal(JSON.parse(nativeResult.content[0].text).content.content,'Updated through ACP\n')
    await input.fill('berry-ui');await page.getByRole('button',{name:'Send',exact:true}).click()
    await page.getByText('The native form is ready.',{exact:true}).waitFor()
    // The peer's last text precedes its terminal receipt. Complete that turn
    // before checking the independent form action and its next prompt.
    await page.getByRole('button',{name:'Stop response',exact:true}).waitFor({state:'hidden'})
    // A row restored by the narrow viewport is inert, just like restored
    // history. Follow its explicit opening rather than expecting a new claim.
    const openForm=page.getByRole('button',{name:'Open interface: Native catalog form',exact:true})
    await page.locator('iframe[title="Native catalog form"]').or(openForm).first().waitFor()
    if(await openForm.isVisible())await openForm.click()
    const formFrame=page.frameLocator('iframe[title="Native catalog form"]')
    await formFrame.getByLabel('Native note',{exact:true}).fill('Submitted from the native form')
    await context.evidence.save('catalog-ui.png',await page.screenshot({fullPage:true}),'image/png')
    await formFrame.getByRole('button',{name:'Send native note',exact:true}).click()
    await page.getByText('Reply 9: Submitted from the native form',{exact:true}).waitFor()
    const promptsBeforeReload=(await trace()).filter(item=>item.type==='prompt').length
    await page.reload();await input.waitFor()
    await page.getByText('Reply 9: Submitted from the native form',{exact:true}).waitFor()
    assert.equal((await trace()).filter(item=>item.type==='prompt').length,promptsBeforeReload)
    assert.equal((await trace()).filter(item=>item.type==='catalog-ui').length,1)
    await input.fill('permission-large');await page.getByRole('button',{name:'Send',exact:true}).click()
    const permission=page.getByTestId('interaction-request').filter({hasText:'Review native operation'})
    await permission.getByRole('button',{name:'Details',exact:true}).click()
    await permission.getByText('end-of-operation',{exact:false}).waitFor()
    const detail = permission.getByTestId('details-content')
    const bounds = await detail.evaluate(node => ({height: node.clientHeight, content: node.scrollHeight,
      overflow: getComputedStyle(node).overflowY}))
    assert.ok(bounds.height > 320 && Math.abs(bounds.height - bounds.content) <= 1
      && !['auto', 'scroll'].includes(bounds.overflow), 'Complete operation details flow in the shared feed without a nested scroller')
    // Virtualized rows retain inert history semantics after remounting. Open
    // this exact question explicitly if it no longer owns its fresh opening.
    const answerPermission = permission.locator('..').locator('..').getByRole('button',{name:'Answer question',exact:true})
    await context.evidence.json('large-permission-opening',{explicit:await answerPermission.isVisible()})
    if(await answerPermission.isVisible())await answerPermission.click()
    await permission.getByRole('button',{name:'Reject once: Do not write',exact:true}).click()
    await permission.getByRole('button',{name:'Send answers',exact:true}).click()
    await page.getByText('Permission: no',{exact:true}).waitFor()
    assert.deepEqual((await trace()).filter(item=>item.type==='permission').at(-1).outcome,{outcome:'selected',optionId:'no'})
    await input.fill('permission');await page.getByRole('button',{name:'Send',exact:true}).click()
    const reject=page.getByRole('button',{name:'Reject once: Do not write',exact:true,disabled:false})
    await reject.waitFor()
    const request=reject.locator('..').locator('..')
    assert.ok(!(await request.innerText()).includes('"toolCallId"'), 'Operation JSON must start collapsed')
    await request.getByRole('button',{name:'Details',exact:true}).click()
    assert.ok((await request.innerText()).includes('"toolCallId"'), 'Complete original operation remains reviewable')
    await request.getByRole('button',{name:'Details',exact:true}).click()
    await reject.click()
    await request.getByRole('button',{name:'Send answer',exact:true}).click()
    await page.getByText('Permission: no',{exact:true}).last().waitFor()
    await input.fill('loss'); await page.getByRole('button', {name: 'Send', exact: true}).click()
    await page.getByText('Partial before loss', {exact: true}).waitFor()
    await page.getByText('The connection was interrupted.', {exact: false}).waitFor()
    await input.fill('Keep the interrupted-session draft')
    assert.equal(await page.getByRole('button', {name: 'Send', exact: true}).isDisabled(), true)
    await page.getByRole('button',{name:'Continue here',exact:true}).waitFor()
    await page.waitForFunction(text => Object.values(localStorage).some(value => {
      try {return JSON.parse(value).draft?.text === text} catch {return false}
    }), 'Keep the interrupted-session draft')
    await page.reload(); await input.waitFor()
    await page.getByText('Partial before loss', {exact: true}).waitFor()
    assert.equal(await input.inputValue(), 'Keep the interrupted-session draft')
    assert.equal(await page.getByRole('button', {name: 'Send', exact: true}).isDisabled(), true)
    assert.deepEqual((await trace()).filter(event => event.type === 'prompt').map(event => event.text), ['Attachment check', 'rich', 'form', 'link', 'file-edit', 'terminal-tail', 'berry-tool', 'berry-ui', 'Submitted from the native form', 'permission-large', 'permission', 'loss'])
    let history=await api.history(executionId,context.signal,{after:0})
    const records=[...history.records],end=history.end
    while(history.more){history=await api.history(executionId,context.signal,{after:history.cursor,before:end});records.push(...history.records)}
    assert.equal(records.length,end)
    await context.evidence.json('conversation-feed',await inspectConversationFeed(page,records))
    assert.equal(errors.length, 0)
    assert.equal((await trace()).filter(event=>event.type==='terminal-login').length,1,'History reload cannot repeat login')
    await context.evidence.json('result', {largePermission:true,catalogUI:true,hostOperations:true,nativeLogin:true,settings: true, attachments: true, interactions:true, formDraft:true, formConflict:true, linkConsent:true, streaming: true, reports: true, commandsEditOnly: true, draft: true, inertReload: true, partialLoss: true, narrow: true})
  },
  graders: [{id: 'shared-conversation', version: '8', required: true, async assess(evidence) {
    const feed=await evidence.json<{answers:unknown[];windows:number}>('conversation-feed')
    const result = await evidence.json<Record<string, boolean>>('result'), errors = await evidence.json<string[]>('page-errors')
    const trace = await evidence.json<{type: string; text?: string; params?: {configId: string; value: unknown}; settings?: {currentValue: unknown}[]}[]>('native-trace')
    return {status: ['largePermission','catalogUI','hostOperations','nativeLogin','settings', 'attachments', 'interactions','formDraft','formConflict','linkConsent','streaming', 'reports', 'commandsEditOnly', 'draft', 'inertReload', 'partialLoss', 'narrow'].every(key => result[key])
      && feed.answers.length===6 && feed.windows>0 && errors.length === 0 && JSON.stringify(trace.filter(event => event.type === 'prompt').map(event => event.text)) === '["Attachment check","rich","form","link","file-edit","terminal-tail","berry-tool","berry-ui","Submitted from the native form","permission-large","permission","loss"]'
      // Only turns that use Berry MCP retire the native connection. Restoring
      // its transient selectors after those two turns is distinct from the
      // two explicit edits; ordinary prompts and renderer reloads reuse it.
      && trace.filter(event => event.type === 'load').length === 2
      && JSON.stringify(trace.filter(event => event.type === 'configure').map(event => [event.params?.configId, event.params?.value]))
        === JSON.stringify(Array.from({length: 3}, () => [['engine', 'careful'], ['focus', true]]).flat())
      && trace.filter(event => event.type === 'prompt').every(event => JSON.stringify(event.settings?.map(option => option.currentValue)) === '["careful",true]') ? 'pass' : 'fail',
    explanation: 'Actual ACP resource, shipped composition and shared web client against an independent line-protocol peer. No real model, installed CLI, packaged Windows or native mobile qualification.',
    evidence: ['result', 'page-errors', 'native-trace', 'history.bundle', 'settings.png', 'streaming.png', 'narrow.png', 'narrow-settings.png', 'form.png','form-conflict.png','catalog-ui.png','client.png','conversation-feed']}
  }}],
})
