import {startupView} from '../../../tests/fixtures/client-navigation.ts'
import {chromium,expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const config=JSON.parse(readFileSync(process.argv[2],'utf8')),errors=[]
const browser=await chromium.launch({headless:true,channel:'chromium'})
let page
try{
  page=await browser.newPage({viewport:{width:1140,height:900}})
  page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(20000)
  await page.goto(config.client)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(config.machine)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(config.token)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await startupView(page)
  const preview=page.frameLocator('iframe[title="Interface preview"]')
  await expect(preview.getByLabel('Note',{exact:true})).toBeVisible({timeout:15000})
  assert.equal(await preview.locator('#ui-root').evaluate(node=>node.inert),true)
  assert.equal(await preview.locator('html').evaluate(()=>typeof window.berryUI),'undefined')
  await page.emulateMedia({colorScheme:'dark'})
  await expect(preview.locator('html')).toHaveCSS('color-scheme','dark')
  await expect(preview.locator('html')).toHaveCSS('color','rgb(238, 232, 236)')
  const bubble=page.getByText('Here is your note.',{exact:true})
  await expect(bubble).toHaveCSS('font-size','15px')
  await expect(bubble.locator('..')).toHaveCSS('background-color','rgb(43, 39, 44)')
  await page.screenshot({path:join(config.artifacts,'preview.png')})
  const release=await fetch(config.machine+'/resources/witness',{method:'POST',headers:{authorization:'Bearer '+config.token,'content-type':'application/json'},body:'{}'})
  assert.equal(release.status,200)
  const form=page.frameLocator('iframe[title="Inline note"]')
  await expect(form.getByLabel('Note',{exact:true})).toBeEditable()
  await expect(form.locator('html')).toHaveCSS('color-scheme','dark')
  await expect(form.getByRole('button',{name:'Save draft',exact:true})).toBeHidden()
  await expect(form.getByRole('button',{name:'Load draft',exact:true})).toBeHidden()
  await expect(page.getByRole('button',{name:'Close interface',exact:true})).toHaveCount(0)
  const element=page.locator('iframe[title="Inline note"]')
  const before=(await element.boundingBox()).height
  const noOuterScroll=async()=>{
    await expect.poll(()=>form.locator('html').evaluate(root=>root.scrollHeight-root.clientHeight)).toBeLessThanOrEqual(0)
    await expect.poll(()=>form.locator('html').evaluate(root=>root.scrollWidth-root.clientWidth)).toBeLessThanOrEqual(0)
  }
  await noOuterScroll()
  // Fractional layout and a document taller than the former viewport limit.
  await form.locator('body').evaluate(body=>{const block=document.createElement('div');block.id='height-witness';block.style.height='1240.25px';body.append(block)})
  await expect.poll(async()=>(await element.boundingBox()).height).toBeGreaterThan(1240)
  await noOuterScroll()
  await form.locator('#height-witness').evaluate(node=>node.remove())
  await expect.poll(async()=>(await element.boundingBox()).height).toBe(before)
  await noOuterScroll()
  // Theme changes update the same frame and preserve unsent local values.
  await form.getByLabel('Note',{exact:true}).fill('Unsent edit')
  const originalURL=await element.getAttribute('src')
  await page.emulateMedia({colorScheme:'light'})
  await expect(form.locator('html')).toHaveCSS('color-scheme','light')
  await expect(form.locator('html')).toHaveCSS('color','rgb(28, 31, 38)')
  assert.equal(await element.getAttribute('src'),originalURL)
  await expect(form.getByLabel('Note',{exact:true})).toHaveValue('Unsent edit')
  await form.getByLabel('Note',{exact:true}).fill('Direct response saved')
  await form.getByRole('button',{name:'Save note',exact:true}).click()
  await expect(form.getByRole('status')).toHaveText('Action completed.')
  await page.screenshot({path:join(config.artifacts,'saved.png')})
  await page.reload()
  await startupView(page)
  await expect(page.getByRole('button',{name:'Open interface: Inline note',exact:true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  // Explicit app theme wins over a contrary operating-system preference.
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await page.getByRole('button',{name:'Dark',exact:true}).click()
  await page.reload()
  await startupView(page)
  await page.getByRole('button',{name:'Open interface: Inline note',exact:true}).click()
  await expect(form.locator('html')).toHaveCSS('color-scheme','dark')
  await expect(form.getByRole('button',{name:'Save note',exact:true})).toHaveCSS('background-color','rgb(239, 155, 181)')
  await page.emulateMedia({colorScheme:'light'})
  await expect(form.locator('html')).toHaveCSS('color-scheme','dark')
  await page.screenshot({path:join(config.artifacts,'dark.png')})
  assert.deepEqual(errors,[])
  writeFileSync(join(config.artifacts,'report.json'),JSON.stringify({passed:true,errors,checks:['inert streaming preview','shared assistant bubbles','dark/light theme without remount','no platform chrome in chat','intrinsic growth and shrinking without outer scroll','direct native response','source-bound durable action','inert historical replay']},null,2))
}catch(error){
  console.log(JSON.stringify({errors,frames:await Promise.all(page.frames().slice(1).map(async frame=>({url:frame.url(),body:await frame.locator('body').innerText().catch(()=>''),html:(await frame.content().catch(()=>'')).slice(0,1200)})))}))
  await page.screenshot({path:join(config.artifacts,'failure.png')})
  throw error
}finally{await browser.close()}
