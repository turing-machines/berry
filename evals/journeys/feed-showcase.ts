import assert from 'node:assert/strict'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import type {Locator} from '../../clients/app/node_modules/playwright-core/index.js'
import {feedDemo} from '../fixtures/feed-demo.ts'
import {accountService} from '../fixtures/account-service.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {startupView} from '../../tests/fixtures/client-navigation.ts'
import {inspectCardRevisit} from './feed-retention.ts'

export default async function run(session: DesktopSession) {
  const {page,expect}=session, peer=await accountService(), token=randomUUID()+randomUUID()
  Object.assign(peer.state,{registered:true,verified:true,password:'controlled-showcase-password',name:'Showcase evaluator'})
  const vault=new SecretVault('vault',join(session.profile,'showcase-vault'))
  let account!:CloudAccount
  const f=await feedDemo({token,clientOrigin:new URL(page.url()).origin,resource:async machine=>{
    const clock=new SystemClock(),access=new ComponentAccess(machine,clock,'showcase-account'),secrets=new Secrets(machine.state!,vault.storeIdentity)
    secrets.admit('vault','Isolated showcase vault',vault)
    account=new CloudAccount({clock,machineId:machine.id,state:access.state,content:access.content,stores:()=>secrets.snapshot(),
      credentials:secrets.manage('Showcase account',[{name:'SHOWCASE_ACCOUNT',destination:'cloud:showcase-account'}])},
      {id:'showcase-account',origin:peer.origin,secret:'SHOWCASE_ACCOUNT'})
    await account.start();await account.send({action:'signin',email:peer.email,password:peer.state.password},session.signal)
    return account
  }})
  const errors:string[]=[],browserErrors:string[]=[],listenerWarnings:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',message=>{if(message.text().includes('MaxListenersExceededWarning'))listenerWarnings.push(message.text())})
  await page.exposeFunction('showcaseBrowserError',(message:string)=>browserErrors.push(message))
  await page.addInitScript(()=>addEventListener('error',event=>{void (window as any).showcaseBrowserError(event.message)}))
  const feed=page.getByTestId('conversation-history')
  const wheel=async(delta:number)=>{
    const box=await feed.boundingBox();assert.ok(box)
    const before=await feed.evaluate(node=>({top:node.scrollTop,end:node.scrollHeight-node.clientHeight}))
    await page.mouse.move(box.x+25,box.y+100);await page.mouse.wheel(0,delta)
    if(delta<0?before.top>1:before.top<before.end-1)
      await expect.poll(()=>feed.evaluate(node=>node.scrollTop)).not.toBe(before.top)
    await delay(150)
  }
  const top=async()=>{
    await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEditable()
    await expect.poll(()=>feed.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeGreaterThan(0)
    // Reload restores the saved reading position asynchronously. Start the
    // forward scan only after real upward gestures reach the first live row.
    await expect.poll(async()=>{
      await wheel(-100000)
      return feed.evaluate(node=>node.scrollTop<=1 && [...node.querySelectorAll<HTMLElement>('[data-index="0"]')].some(row=>getComputedStyle(row).visibility==='visible'))
    },{timeout:15000}).toBe(true)
  }
  const reach=async(locator:Locator)=>{
    for(let n=0;n<60;n++){
      const box=await locator.isVisible()?await locator.boundingBox():null
      if(box){if(Math.abs(box.y-110)>20){await wheel(Math.max(-400,Math.min(400,box.y-110)));continue}return}
      await wheel(400)
    }
    throw Error('Showcase entry was not reached: '+locator)
  }
  const card=async(title:string)=>{
    // A cold row has no iframe until its publication resolves. Locate the
    // preceding user message first so the scan cannot skip an opening card.
    await reach(feed.getByText(title,{exact:true}))
    const locator=feed.locator(`iframe[title="${title}"]`)
    await expect(locator).toBeVisible();await reach(locator)
    const frame=await (await locator.elementHandle())!.contentFrame();assert.ok(frame)
    return {locator,frame}
  }
  const shot=async(name:string)=>session.evidence.save(name+'.png',await page.screenshot(),'image/png')
  try{
    await session.connectRemote({url:f.url,token,sameHost:true});await startupView(page)
    await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEditable()
    await top()
    const image=feed.getByRole('button',{name:'Open northern-light.svg',exact:true}).first()
    await reach(image)
    await expect.poll(()=>image.locator('img').evaluate((node:HTMLImageElement)=>node.naturalWidth)).toBe(960)
    await expect(image.locator('pre')).toHaveCount(0)
    await shot('svg-gallery')
    await image.click()
    await expect(page.getByRole('dialog',{name:'File viewer'}).locator('img')).toBeVisible()
    await shot('svg-viewer');await page.getByRole('button',{name:'Close viewer',exact:true}).click()
    const movie=feed.getByRole('button',{name:'Open preview.mp4',exact:true}).first();await reach(movie);await movie.click()
    const video=page.getByRole('dialog',{name:'File viewer'}).locator('video')
    await expect.poll(()=>video.evaluate((node:HTMLVideoElement)=>node.readyState)).toBeGreaterThanOrEqual(2)
    await video.evaluate(async(node:HTMLVideoElement)=>{node.muted=true;await node.play()})
    await expect.poll(()=>video.evaluate((node:HTMLVideoElement)=>node.currentTime)).toBeGreaterThan(.1)
    await video.evaluate((node:HTMLVideoElement)=>node.pause())
    const videoBox=await video.boundingBox();assert.ok(videoBox && videoBox.width>500 && videoBox.height>300,'The viewer must fit video to the available area')
    await shot('video-viewer');await page.getByRole('button',{name:'Close viewer',exact:true}).click()
    const picture=await card('02 · Изображение, профиль, метки')
    await expect.poll(()=>picture.frame.evaluate(()=>document.documentElement.clientWidth-innerWidth)).toBeGreaterThanOrEqual(-1)
    const geometry=await picture.frame.evaluate(()=>({height:innerHeight,content:document.body.getBoundingClientRect().height,width:innerWidth,clientWidth:document.documentElement.clientWidth}))
    assert.ok(geometry.content<=geometry.height+1,'Image loading must resize the row without clipping its content')
    await shot('image-card')
    const revisit=await inspectCardRevisit(page)
    await session.evidence.json('card-revisit',revisit)
    assert.ok(revisit.away && revisit.sameDocument && !revisit.detached,'Returning to a recently viewed card must preserve its live document')
    assert.ok(revisit.samples.length>5 && revisit.samples.every(sample=>Math.abs(sample.height-revisit.height)<1),'A warm card must never shrink to a loading height')
    assert.ok(revisit.retained>0 && revisit.retained<=48 && revisit.hiddenInert,'Retained rows stay bounded, unmeasured and inaccessible')
    const before=await feed.evaluate(node=>node.scrollTop),box=await picture.locator.boundingBox();assert.ok(box)
    await page.mouse.move(box.x+box.width/2,box.y+100)
    for(let n=0;n<24;n++){await page.mouse.wheel(0,7.5);await delay(35)}
    assert.ok(await feed.evaluate(node=>node.scrollTop)>before+100,'Precision wheel over an image card must scroll the feed')
    const form=await card('06 · Поля формы'),input=form.frame.getByLabel('Название проекта',{exact:true})
    await expect(input).toBeEditable()
    await input.fill('');await input.pressSequentially('Retained form 123')
    for(let n=0;n<4;n++)await wheel(1000)
    assert.equal(form.frame.isDetached(),false,'Scrolling away must retain the recently used form document')
    await top()
    const restored=await card('06 · Поля формы')
    await expect(restored.frame.getByLabel('Название проекта',{exact:true})).toHaveValue('Retained form 123')
    await shot('retained-form')
    await restored.frame.getByRole('combobox').click()
    await expect(restored.frame.getByRole('option',{name:'9:16',exact:true})).toBeVisible()
    await restored.frame.getByRole('option',{name:'9:16',exact:true}).click()
    const overlays=await card('08 · Подсказки и всплывающие окна')
    for(const kind of ['Dialog','Drawer']){
      await overlays.frame.getByRole('button',{name:'Открыть '+kind,exact:true}).click();await delay(500)
      const dialog=overlays.frame.getByRole('dialog');await expect(dialog).toBeVisible()
      const bounds=await dialog.boundingBox(),outer=await overlays.locator.boundingBox();assert.ok(bounds && outer)
      assert.ok(bounds.y>=outer.y-1 && bounds.y+bounds.height<=outer.y+outer.height+1,'The opened control must fit its frame')
      await shot(kind.toLowerCase());await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0)
    }
    for(let n=0;n<3;n++)await wheel(100000)
    await feed.getByRole('button',{name:'Open interface: HTML interface',exact:true}).click()
    const html=feed.frameLocator('iframe[title="HTML interface"]')
    await expect(html.getByRole('heading',{name:'Авторский интерфейс',exact:true})).toBeVisible()
    await html.getByText('Раскрыть пример',{exact:true}).click()
    await expect(html.getByText('Высота карточки меняется локально.',{exact:true})).toBeVisible()
    await shot('html')
    await wheel(100000);await feed.getByRole('button',{name:'Open interface: A2UI interface',exact:true}).click()
    await expect(feed.frameLocator('iframe[title="A2UI interface"]').getByText('A2UI · декларативная карточка',{exact:true})).toBeVisible()
    await shot('a2ui')
    const requests=f.requests(),publications=await f.ui.surfaces.list()
    const oldSites=await feed.locator('[data-testid="conversation-surface"] iframe').evaluateAll(nodes=>nodes.map(node=>(node as HTMLIFrameElement).src))
    assert.ok(oldSites.length>8,'Reload exercises many simultaneously retained interfaces')
    await page.reload();await startupView(page)
    await expect.poll(async()=>Promise.all(oldSites.map(async url=>{
      try{const response=await fetch(url,{signal:AbortSignal.timeout(1000)});await response.body?.cancel();return false}
      catch(error){return ['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes((error as {cause?:{code?:string}}).cause?.code??'')}
    })),{timeout:15000}).toEqual(oldSites.map(()=>true))
    await session.evidence.json('document-release',{sites:oldSites.length,allClosed:true})
    await top()
    const reloaded=await card('06 · Поля формы')
    await expect(reloaded.frame.getByLabel('Название проекта',{exact:true})).toHaveValue('Retained form 123')
    await expect(reloaded.frame.getByRole('combobox')).toHaveText('9:16')
    await expect(feed.getByText('Machine rejected the operation',{exact:true})).toHaveCount(0)
    const diagnostics=await page.evaluate(()=>document.querySelectorAll('[data-retained="true"]').length)
    assert.ok(diagnostics<=48,'Reload retains the same bounded row allowance')
    assert.equal(f.requests(),requests,'Local state and reload must not start inference')
    assert.deepEqual(await f.ui.surfaces.list(),publications,'Presentation changes must preserve publication history')
    assert.deepEqual(errors,[])
    assert.deepEqual(listenerWarnings,[])
    await session.evidence.json('result',{svg:true,video:true,cardScroll:true,cardRevisit:true,draft:true,reload:true,overlays:true,html:true,a2ui:true,requests,geometry,errors,browserErrors,listenerWarnings,documentRelease:true})
  }finally{
    try{await session.evidence.save('showcase.bundle',await f.machine.export(),'application/json');await session.capture()}
    finally{await session.close();await f.close();await account.close();vault.close();await peer.close()}
  }
}
