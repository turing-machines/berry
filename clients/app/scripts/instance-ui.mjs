import {allAgents, history, options, switchTo} from '../../../tests/fixtures/client-navigation.ts'
import {chromium, _electron, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {instanceWindow} from '../../../tests/fixtures/instance-window.mjs'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
console.log('Instance UI: starting isolated renderer')
const application = config.executable ? await _electron.launch({executablePath:config.presentations ? config.executable : instanceWindow(config.executable),timeout:60000,
  args:[`--user-data-dir=${mkdtempSync(join(tmpdir(),'berry-instance-profile-'))}`,`--client-port=${config.presentations ? new URL(config.client).port : 0}`]}) : undefined
const browser = application ? undefined : await chromium.launch({headless: true, channel: 'chromium'})
const page = application ? await application.firstWindow() : await browser.newPage({viewport: {width: 1140, height: 900}})
console.log('Instance UI: renderer ready')
await page.setViewportSize({width:1140,height:900})
const errors = []
page.on('pageerror', error => errors.push(error.message))
page.setDefaultTimeout(15000)
try {
  if (!application) await page.addInitScript(connection => {
    window.berry = {connection: async () => connection, savedConnection: async () => connection, saveConnection: async () => {},
      view: {id: 'instance-fixture', dedicated: false}, onDestination: () => () => {}, onResume: () => () => {}, onStartup: () => () => {},
      notify: async () => false, browser: {present: async () => {}}};
  }, {url: config.machine, token: config.token, sameHost: true});
  if (!config.presentations) await page.goto(config.client)
  console.log('Instance UI: client loaded')
  if (config.presentations) await page.getByRole('button', {name: 'Connect to a remote machine', exact: true}).click()
  if (application) {
    await page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(config.machine)
    await page.getByRole('textbox', {name: 'Access token', exact: true}).fill(config.token)
    await page.getByRole('button', {name: 'Connect', exact: true}).click()
  }
  console.log('Instance UI: connected to isolated machine')
  await allAgents(page)
  await expect(page.getByRole('button', {name:'Remove read_notes',exact:true})).toHaveCount(0)
  await expect(page.getByRole('button', {name:'Remove save',exact:true})).toHaveCount(0)
  // Hold actual outbox storage, independently of network/renderer speed. A
  // document can call the bridge during its first script, before a user click.
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks)
    let release
    const ready = new Promise(resolve => { release = resolve })
    window.interfaceStorage = {blocked: false, release}
    navigator.locks.request = async (name, ...args) => {
      if (name.startsWith('berry:ui-outbox:')) {
        window.interfaceStorage.blocked = true
        await ready
      }
      return request(name, ...args)
    }
  })
  await page.getByRole('button', {name: 'Open Notebook', exact: true}).click()
  await page.waitForFunction(() => window.interfaceStorage.blocked)
  await expect(page.locator('#workspace-dock iframe').or(page.getByText('Preparing interface…', {exact: true}))).toBeVisible()
  await expect(page.locator('#workspace-dock iframe')).toHaveCount(0)
  await page.evaluate(() => window.interfaceStorage.release())
  const open = async () => {
    await expect(page.locator('iframe[title="Instance notes"]:visible')).toBeVisible()
    return page.frameLocator('iframe[title="Instance notes"]:visible')
  }
  let form = await open()
  const acknowledged = () => expect.poll(() => form.locator('body').evaluate(async () => (await window.berryUI.pending()).length)).toBe(0)
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const header = page.locator('#window-bar')
  const main = page.locator('#workspace-main:visible')
  const dock = page.locator('#workspace-dock:visible')
  const splitter = page.getByRole('separator', {name:'Resize dock',exact:true})
  const activity = page.getByRole('button', {name:'Agent menu',exact:true})
  await expect(composer).toBeVisible()
  await expect(dock.locator('iframe')).toBeVisible()
  await expect(splitter).toBeVisible()
  await expect(page.locator('#workspace-header:visible')).toHaveCount(0)
  await expect(header.getByRole('button', {name:'Agent menu',exact:true})).toHaveCount(1)
  await expect(dock.getByText('Instance notes',{exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Close interface',exact:true})).toHaveCount(0)
  const dockBounds = await dock.boundingBox(), interfaceBounds = await dock.locator('iframe').boundingBox()
  assert.equal(interfaceBounds.y,dockBounds.y,'The graphical viewport has no duplicate header')
  assert.equal(interfaceBounds.height,dockBounds.height,'The graphical viewport fills its dock')
  const wheel = async label => {
    const frame = await (await dock.locator('iframe').elementHandle()).contentFrame()
    await frame.waitForFunction(()=>document.scrollingElement.scrollHeight>innerHeight)
    const bounds = await dock.locator('iframe').boundingBox()
    await page.mouse.move(bounds.x+bounds.width/2,bounds.y+Math.min(160,bounds.height/2))
    for(let i=0;i<12;i++)await page.mouse.wheel(0,8)
    try {await expect.poll(()=>frame.evaluate(()=>scrollY),{message:label}).toBeGreaterThan(20)} catch(error) {
      const details=await page.evaluate(({x,y})=>({active:document.activeElement?.outerHTML.slice(0,300),
        hit:document.elementsFromPoint(x,y).map(element=>({tag:element.tagName,id:element.id,pointer:getComputedStyle(element).pointerEvents})),
        dockPointer:getComputedStyle(document.querySelector('#workspace-dock')).pointerEvents}),{x:bounds.x+bounds.width/2,y:bounds.y+Math.min(160,bounds.height/2)})
      console.log('Wheel state:',JSON.stringify(details))
      throw error
    }
    await page.mouse.wheel(0,-10000)
    await expect.poll(()=>frame.evaluate(()=>scrollY)).toBe(0)
  }
  await composer.focus()
  await wheel('Wheel reaches the iframe while conversation has focus')
  const headerBounds = await header.boundingBox()
  const activityBounds = await activity.boundingBox()
  assert.ok(activityBounds.x < headerBounds.x + headerBounds.width / 2)
  const before = Number(await splitter.getAttribute('aria-valuenow'))
  const separatorBounds = await splitter.boundingBox()
  await page.mouse.move(separatorBounds.x+4,separatorBounds.y+80)
  await page.mouse.down()
  await page.mouse.move(separatorBounds.x-50,separatorBounds.y+80,{steps:6})
  await page.mouse.up()
  await expect.poll(async()=>Number(await splitter.getAttribute('aria-valuenow'))).toBeGreaterThan(before+35)
  await wheel('Wheel reaches the iframe after resizing')
  for(const delta of [40,-40]) {
    const bounds=await splitter.boundingBox()
    await page.mouse.move(bounds.x+4,bounds.y+80)
    await page.mouse.down()
    await page.mouse.move(bounds.x+delta,bounds.y+80,{steps:6})
    await page.mouse.up()
    await wheel('Wheel remains available across repeated drags')
  }
  await splitter.focus(); await page.keyboard.press('Home'); await page.keyboard.press('ArrowLeft')
  await expect(splitter).toHaveAttribute('aria-valuenow','304')
  await composer.fill('Unsent draft')
  await activity.click()
  await page.getByRole('menuitemcheckbox', {name:'Activity',exact:true}).click()
  await expect(dock.getByLabel('Activity history',{exact:true})).toBeVisible()
  await expect(composer).toHaveValue('Unsent draft')
  assert.deepEqual(await activity.boundingBox(),activityBounds,'Options stays in the common header')
  await page.getByRole('button',{name:'Close activity',exact:true}).click()
  await expect(splitter).toHaveCount(0)
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  await expect(splitter).toHaveAttribute('aria-valuenow','304')
  await splitter.focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft')
  await expect(splitter).toHaveAttribute('aria-valuenow','376')
  form = await open()
  await wheel('Wheel reaches the iframe after switching panels')
  await form.getByLabel('Note').fill('graphics A')
  await form.getByRole('button', {name: 'Save', exact: true}).click()
  await expect(form.locator('#result')).toContainText('graphics A')
  await acknowledged()
  if (config.presentations) {
    const opening = application.waitForEvent('window')
    await options(page)
    await page.getByRole('menuitem', {name: 'Open in new window', exact: true}).click()
    const independent = await opening
    independent.on('pageerror', error => errors.push(error.message))
    await expect(independent.getByRole('button', {name: 'Home', exact: true})).toHaveCount(0)
    await expect(independent.getByRole('textbox', {name: 'Message', exact: true})).toBeVisible()
    await expect(independent.locator('#workspace-dock iframe')).toBeVisible()
    const ownForm = independent.frameLocator('iframe[title="Instance notes"]:visible')
    await ownForm.getByRole('button', {name: 'Load saved', exact: true}).click()
    await expect(ownForm.locator('#result')).toContainText('graphics A')
    await expect(composer).toHaveValue('Unsent draft')
    await independent.screenshot({path: join(config.artifacts, 'independent-conversation-interface.png')})
    await independent.getByRole('button', {name: 'Agent menu', exact: true}).click()
    await independent.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
  }
  await composer.fill('load'); await composer.press('Enter')
  await expect(page.getByText(/"value":\["graphics A"\]/)).toBeVisible()
  await page.screenshot({path: join(config.artifacts, 'conversation-a.png')})
  await allAgents(page)
  await page.getByRole('button', {name: 'Manage Notebook', exact: true}).click()
  await page.getByRole('button', {name: 'New conversation with Notebook', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Switch to Notebook 2', exact: true})).toHaveAttribute('aria-current', 'page')
  await composer.fill('save: conversation B'); await composer.press('Enter')
  await expect(page.getByText(/"value":\["conversation B"\]/)).toBeVisible()
  form = await open()
  await form.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(form.locator('#result')).toContainText('conversation B')
  await acknowledged()
  await expect(form.locator('#result')).not.toContainText('graphics A')
  await page.screenshot({path: join(config.artifacts, 'graphics-b.png')})
  await page.getByRole('button', {name: 'Switch to Notebook 1', exact: true}).click()
  form = await open()
  await form.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(form.locator('#result')).toContainText('graphics A')
  await acknowledged()
  await expect(form.locator('#result')).not.toContainText('conversation B')
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  await page.reload()
  await switchTo(page, 'Notebook 1')
  await expect(dock).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Interface',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  await page.reload()
  await switchTo(page, 'Notebook 1')
  form = await open()
  await expect(splitter).toHaveAttribute('aria-valuenow','376')
  await form.getByRole('button', {name: 'Load saved', exact: true}).click()
  await expect(form.locator('#result')).toContainText('graphics A')
  await acknowledged()
  await page.setViewportSize({width:390,height:844})
  await expect(splitter).toHaveCount(0)
  await expect(dock.locator('iframe')).toBeVisible()
  await expect(activity).toBeVisible()
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  await expect(composer).toBeVisible()
  await composer.fill('Retained narrow draft')
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  await expect(dock.locator('iframe')).toBeVisible()
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  await expect(composer).toHaveValue('Retained narrow draft')
  await page.setViewportSize({width:1140,height:900})
  await page.getByRole('button',{name:'Interface',exact:true}).click()
  assert.ok((await main.boundingBox()).width>=320)
  const api = async (path,body) => {
    const response=await fetch(config.machine+path,{headers:{authorization:'Bearer '+config.token,'content-type':'application/json'},
      ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})})
    assert.ok(response.ok,await response.clone().text())
    return response.json()
  }
  // Removing launcher membership must not change presentation for retained or
  // externally created work. Both starts below use this isolated test machine.
  const selections=(await api('/installations')).selections
  await api('/installations/notebook',{version:selections.find(s=>s.id==='notebook').version,root:null})
  await api('/executions',{root:config.root,entry:'notebook',requestId:'external-instance'})
  await switchTo(page, 'notebook')
  form=await open()
  await form.getByRole('button',{name:'Load saved',exact:true}).click()
  await expect(form.locator('#result')).toContainText('"value":null')
  const launch=await api('/executions',{root:config.launcher,entry:'launch',requestId:'developer-instance',
    input:{root:config.root,entry:'notebook',open:true}})
  let outcome
  for(let i=0;i<100;i++){
    outcome=(await api('/executions/'+encodeURIComponent(launch.executionId))).outcome
    if(outcome)break
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  assert.equal(outcome?.status,'completed',JSON.stringify(outcome))
  await switchTo(page, 'Notebook 3')
  form=await open()
  await form.getByRole('button',{name:'Load saved',exact:true}).click()
  await expect(form.locator('#result')).toContainText('"value":null')
  await page.screenshot({path:join(config.artifacts,'developer-open.png')})
  await api('/executions',{root:config.graphical,entry:'board',requestId:'graphical-only'})
  await history(page)
  await page.getByRole('button',{name:'Open instance of board',exact:true}).click()
  await main.getByRole('button',{name:'Board',exact:true}).click()
  await expect(main.locator('iframe[title="Board"]')).toBeVisible()
  await expect(page.frameLocator('iframe[title="Board"]').getByRole('heading',{name:'Graphical workspace',exact:true})).toBeVisible()
  await expect(composer).toHaveCount(0)
  await expect(dock).toHaveCount(0)
  await expect(splitter).toHaveCount(0)
  await expect(page.locator('#workspace-header:visible')).toHaveCount(0)
  const mainBounds=await main.boundingBox(),frameBounds=await main.locator('iframe').boundingBox()
  assert.equal(frameBounds.width,mainBounds.width,'Application viewport fills available width')
  assert.equal(frameBounds.height,mainBounds.height,'Application viewport fills available height')
  assert.deepEqual(await activity.boundingBox(),activityBounds,'UI-only instances retain the same menu position')
  await activity.click()
  await page.getByRole('menuitemcheckbox', {name:'Activity',exact:true}).click()
  await expect(dock.getByLabel('Activity history',{exact:true})).toBeVisible()
  await expect(main.locator('iframe[title="Board"]')).toBeVisible()
  await page.getByRole('button',{name:'Close activity',exact:true}).click()
  await expect(dock).toHaveCount(0)
  await page.screenshot({path:join(config.artifacts,'graphical-only.png')})
  await options(page)
  await page.getByRole('menuitem',{name:'Choose interface',exact:true}).click()
  await main.getByRole('button',{name:'Alternative board',exact:true}).click()
  await expect(main.locator('iframe[title="Alternative board"]')).toBeVisible()
  await page.reload()
  await switchTo(page, 'board')
  await expect(main.locator('iframe[title="Alternative board"]')).toBeVisible()
  if (config.presentations) {
    const opening = application.waitForEvent('window')
    await options(page)
    await page.getByRole('menuitem', {name: 'Open in new window', exact: true}).click()
    const independent = await opening
    independent.on('pageerror', error => errors.push(error.message))
    await independent.getByRole('button', {name:'Board',exact:true}).click()
    await expect(independent.frameLocator('iframe[title="Board"]').getByRole('heading', {name:'Graphical workspace'})).toBeVisible()
    await expect(independent.getByRole('textbox', {name:'Message',exact:true})).toHaveCount(0)
    await expect(independent.getByRole('button', {name: 'Home',exact:true})).toHaveCount(0)
    await expect(independent.locator('#workspace-dock')).toHaveCount(0)
    const bounds = await independent.locator('#workspace-main').boundingBox()
    assert.equal((await independent.locator('iframe[title="Board"]').boundingBox()).width, bounds.width)
    await independent.screenshot({path: join(config.artifacts, 'independent-graphical-only.png')})
    await independent.getByRole('button', {name: 'Agent menu', exact: true}).click()
    await independent.getByRole('menuitem', {name: 'Close agent', exact: true}).click()
  }
  for (const [index, name] of ['service_conversation', 'service_graphical'].entries()) {
    await api('/executions', {root: config.serviceRoots[index], entry: name, input: config.sites, requestId: name})
    await history(page)
    await page.getByRole('button', {name:'Open instance of '+name,exact:true}).click()
    const region = index === 0 ? dock : main
    await expect(region.locator('iframe')).toBeVisible()
    await expect(region.frameLocator('iframe').getByRole('heading', {name:'Attached service interface',exact:true})).toBeVisible()
    await expect(page.getByRole('button', {name:'Switch to '+name,exact:true})).toHaveCount(1)
    if (index === 0) await expect(composer).toBeVisible()
    else { await expect(composer).toHaveCount(0); await expect(dock).toHaveCount(0) }
    await page.reload()
    await switchTo(page, name)
    await expect(region.frameLocator('iframe').getByRole('heading', {name:'Attached service interface',exact:true})).toBeVisible()
    await page.screenshot({path: join(config.artifacts, name+'.png')})
  }
  assert.deepEqual(errors, [])
  if(application && !config.presentations)assert.equal(await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(window=>window.isFocused())),false,'The test window never takes user focus')
  writeFileSync(join(config.artifacts, 'report.json'), JSON.stringify({status: 'passed', errors,
    renderer:application?'Windows Electron in an isolated window':'Chromium',
    scenarios: ['entry without callable export duplicates', 'conversation and interface together', 'one window bar with a left agent menu', 'no duplicate graphical header', 'wheel while conversation is focused', 'wheel after resizing', 'wheel after switching panels', 'shared dock for interface and activity', 'pointer and keyboard resize', 'retained dock width', 'narrow overlay with retained conversation draft', 'graphics to conversation A', 'conversation to graphics B', 'distinct instance data', 'restore declared interface', 'uninstalled external invocation', "uninstalled machine.package.start open:true", 'UI-only instance fills workspace with optional activity dock', 'attached service in conversation dock', 'attached service fills graphical instance', 'attached service survives client reload without duplicate sidebar entries', 'no inference for opening']}, null, 2))
} catch (error) {
  console.error(error)
  await page.screenshot({path: join(config.artifacts, 'failure.png'),timeout:5000}).catch(() => {})
  throw error
} finally {await application?.close();await browser?.close()}
