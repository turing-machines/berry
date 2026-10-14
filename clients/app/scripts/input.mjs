import {startupView} from '../../../tests/fixtures/client-navigation.ts'
import {chromium,expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const config=JSON.parse(readFileSync(process.argv[2],'utf8'))
const profile=join(config.artifacts,'browser-profile'),errors=[]
let browser=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',viewport:{width:1100,height:850}})
async function connect(){
  const page=await browser.newPage();page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(15000)
  await page.goto(config.client)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(config.machine)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(config.token)
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await startupView(page)
  return page
}
try{
  let page=await connect()
  await expect(page.getByRole('radio',{name:'Detailed',exact:true})).toBeVisible()
  await expect(page.getByRole('radio',{name:'Detailed',exact:true})).toBeDisabled()
  await page.getByRole('button',{name:'Answer question',exact:true}).click()
  await expect(page.getByRole('button',{name:'Hide answer controls',exact:true})).toHaveCount(0)
  await page.getByRole('radio',{name:'Detailed',exact:true}).click()
  let lost=false
  await page.route('**/resources/ui',async route=>{
    const command=route.request().postDataJSON()
    if(lost || command?.operation!=='act')return route.continue()
    lost=true;await route.fetch();await route.abort('failed')
  })
  await page.getByRole('button',{name:'Send answer',exact:true}).click()
  await expect(page.getByText('Continued: Detailed',{exact:true})).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button',{name:'Retry answer delivery',exact:true}).click()
  await expect(page.getByRole('button',{name:'Retry answer delivery',exact:true})).toHaveCount(0)
  await page.screenshot({path:join(config.artifacts,'answered.png')})
  await browser.close()
  browser=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',viewport:{width:1100,height:850}})
  page=await connect()
  await expect(page.getByText('Continued: Detailed',{exact:true})).toBeVisible()
  await expect(page.getByText('Answer delivered to agent',{exact:true})).toBeVisible()
  await expect(page.getByRole('radio',{name:'Detailed',exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Send answer',exact:true})).toHaveCount(0)
  await expect(page.locator('iframe')).toHaveCount(0)
  assert.deepEqual(errors,[])
  await page.screenshot({path:join(config.artifacts,'reopened.png')})
}catch(error){
  const page=browser.pages().at(-1)
  await page?.screenshot({path:join(config.artifacts,'failure.png')}).catch(()=>{})
  writeFileSync(join(config.artifacts,'failure.json'),JSON.stringify({error:String(error),errors,text:await page?.locator('body').innerText().catch(()=>null)}))
  throw error
}finally{await browser.close()}
