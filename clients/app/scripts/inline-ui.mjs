import {startupView} from '../../../tests/fixtures/client-navigation.ts'
import {chromium,expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const config=JSON.parse(readFileSync(process.argv[2],'utf8'))
const browser=await chromium.launch({headless:true,channel:'chromium'})
const page=await browser.newPage({viewport:{width:1100,height:1000}}),errors=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(15000)
const connect=async()=>{
  await page.goto(config.client)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(config.machine)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(config.token)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await startupView(page)
  await expect(page.getByPlaceholder('Message')).toBeVisible()
}
try {
  await connect()
  await page.getByPlaceholder('Message').fill('Show a beautiful note form here in the conversation')
  await page.getByRole('button',{name:'Send',exact:true}).click()
  await expect(page.getByText('Here is an interactive note form.',{exact:true})).toBeVisible()
  await expect(page.locator('iframe[title="Conversation form"]')).toBeVisible()
  await expect(page.getByText('The form is ready here. Your notes are stored in the machine.',{exact:true})).toBeVisible()
  const form=page.frameLocator('iframe[title="Conversation form"]')
  await form.getByLabel('Note',{exact:true}).fill('Saved inline')
  await form.getByRole('button',{name:'Save note',exact:true}).click()
  await expect(form.locator('#status')).toContainText('Saved inline')
  const frame=page.frames().find(frame=>frame!==page.mainFrame())
  const before=(await page.locator('iframe').boundingBox()).height
  await frame.evaluate(()=>{const extra=document.createElement('p');extra.style.height='150px';extra.textContent='Size witness';document.body.append(extra)})
  await expect.poll(async()=>(await page.locator('iframe').boundingBox()).height).toBeGreaterThan(before+100)
  const expanded=(await page.locator('iframe').boundingBox()).height
  // Messages from an unrelated window cannot resize this publication.
  await page.evaluate(()=>{const frame=document.querySelector('iframe');window.dispatchEvent(new MessageEvent('message',{source:window,origin:new URL(frame.src).origin,data:{protocol:'berry.ui.resize/1',height:900}}))})
  assert.equal((await page.locator('iframe').boundingBox()).height,expanded)
  await page.screenshot({path:join(config.artifacts,'inline.png'),fullPage:true})
  await page.getByRole('button',{name:'Close interface',exact:true}).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByPlaceholder('Message').fill('A draft must not reopen the component')
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.reload()
  await startupView(page)
  await expect(page.getByText('Here is an interactive note form.',{exact:true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button',{name:'Open interface: Conversation form',exact:true}).click()
  await expect(form.getByLabel('Note',{exact:true})).toBeVisible()
  await page.screenshot({path:join(config.artifacts,'reopened.png'),fullPage:true})
  assert.deepEqual(errors,[])
  writeFileSync(join(config.artifacts,'report.json'),JSON.stringify({passed:true,before,expanded,errors},null,2))
}finally{await browser.close()}
