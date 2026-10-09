import assert from 'node:assert/strict'
import {cp, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash, randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import type {TrialContext} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {accountService} from './account-service.ts'
import type {Machine} from '../../machine/machine.ts'
import type {Configuration as AgentConfiguration} from '../../machine/agents.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {HostChannel} from '../../server/channel.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {address} from '../../machine/memory/value.ts'

// Actual shared client, account admission and same-device routing. The account
// service is controlled; native harness/model work still uses its own account.
export async function localClient(context:TrialContext,machine:Machine,configuration:AgentConfiguration,
  channels:readonly HostChannel[],clock:Clock){
  const root=join(context.directory,'client-source')
  await cp(process.cwd(),root,{recursive:true,verbatimSymlinks:true})
  const build=await ProcessDriver.start(context,'client-build','npm',['--prefix',root,'run','client:build'])
  assert.equal((await build.wait(context.signal)).code,0)
  const {serveAssets}=await import(new URL('../../clients/desktop/assets.mjs',import.meta.url).href)
  const assets=await serveAssets(join(root,'clients/app/dist'),0)
  context.defer('client-assets',()=>assets.close())
  const service=await accountService(),password='native-ui-evaluation-password'
  Object.assign(service.state,{registered:true,verified:true,password,name:'Native UI evaluator'})
  context.defer('client-account-service',()=>service.close())
  const vault=new SecretVault('vault',join(context.directory,'vault')),secrets=new Secrets(machine.state!,vault.storeIdentity)
  secrets.admit('vault','Evaluation Vault',vault)
  const permissions=new MachinePermissions(machine.state!)
  const account=new CloudAccount({clock,machineId:machine.id,permissions,
    namespace:'component:'+address(['cloud','account']).slice(7),state:new ComponentAccess(machine,clock,'cloud').state,
    stores:()=>secrets.snapshot(),credentials:secrets.manage('Native UI evaluation',[{name:'BERRY_CLOUD',destination:'cloud:cloud'}])},
  {id:'cloud',origin:service.origin,secret:'BERRY_CLOUD'})
  await account.start()
  context.defer('client-account',async()=>{await account.close();await vault.close()})
  const token=randomBytes(32).toString('hex')
  // The minimal assembly supplies an unavailable account channel. Replace only
  // that presentation with the ordinary CloudAccount against the controlled peer.
  const host=new Host(machine,{...configuration,token,clientOrigin:assets.url},clock,[...channels.filter(channel=>channel.name!=='account'),account])
  context.defer('client-host',()=>host.close())
  const url=await host.listen()
  process.env.TMPDIR=context.directory
  const executablePath=typeof context.input.chromium==='string' ? context.input.chromium : chromium.executablePath()
  await context.evidence.json('browser-identity',{digest:createHash('sha256').update(await readFile(executablePath)).digest('hex')})
  const browser=await chromium.launch({headless:true,executablePath})
  context.defer('client-browser',()=>browser.close())
  const profile=await browser.newContext({viewport:{width:1100,height:900}}),page=await profile.newPage()
  page.setDefaultTimeout(20000)
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  context.collect('client',async()=>{
    await context.evidence.json('page-errors',errors)
    await context.evidence.save('client.png',await page.screenshot({fullPage:true}),'image/png')
  })
  await page.goto(assets.url)
  await page.getByRole('textbox',{name:'Machine address',exact:true}).fill(url)
  await page.getByRole('textbox',{name:'Access token',exact:true}).fill(token)
  await page.getByRole('switch',{name:'Machine runs on this device',exact:true}).click()
  await page.getByRole('button',{name:'Connect',exact:true}).click()
  await page.getByRole('button',{name:'Continue with Email',exact:true}).click()
  assert.equal(await page.getByRole('textbox',{name:'Message',exact:true}).count(),0)
  await page.getByRole('textbox',{name:'Email',exact:true}).fill(service.email)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await page.getByRole('textbox',{name:'Message',exact:true}).waitFor()
  return {page,errors}
}
