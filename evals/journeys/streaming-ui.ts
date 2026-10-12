import {inspectEntryLayout} from './conversation-feed.ts'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {uiResponseFixture,inlineChunks} from '../../tests/fixtures/ui-response.ts'
import {startupView} from '../../tests/fixtures/client-navigation.ts'
import {Host} from '../../composition/host.ts'
import {join} from 'node:path'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'

export default async function run(session:DesktopSession){
  const f=await uiResponseFixture({chunks:inlineChunks,paused:true,timeoutMs:120000,conversation:true}),id=await f.start(),running=f.machine.run(id)
  const peer=await accountService()
  Object.assign(peer.state,{registered:true,verified:true,password:'controlled-streaming-password',name:'Streaming evaluator'})
  const vault=new SecretVault('vault',join(session.profile,'streaming-vault')),secrets=new Secrets(f.machine.state!,vault.storeIdentity)
  secrets.admit('vault','Isolated streaming vault',vault)
  const access=new ComponentAccess(f.machine,f.clock,'streaming-account')
  const account=new CloudAccount({clock:f.clock,machineId:f.machine.id,state:access.state,content:access.content,
    stores:()=>secrets.snapshot(),credentials:secrets.manage('Streaming account',[{name:'STREAMING_ACCOUNT',destination:'cloud:streaming-account'}])},
    {id:'streaming-account',origin:peer.origin,secret:'STREAMING_ACCOUNT'})
  const token=randomBytes(32).toString('hex'),errors:string[]=[]
  const host=new Host(f.machine,{token,entry:{...f.entry,conversation:true},executionId:id,limits:f.limits,
    clientOrigin:new URL(session.page.url()).origin},f.clock,[account,f.ui.resource])
  const {page,expect}=session
  page.on('pageerror',error=>errors.push(error.message))
  try{
    await account.start()
    await account.send({action:'signin',email:peer.email,password:peer.state.password},session.signal)
    await session.connectRemote({url:await host.listen(),token,sameHost:true})
    await startupView(page)
    const feed=page.getByTestId('conversation-history'),frame=feed.locator('iframe[title="Interface preview"]')
    const preview=feed.frameLocator('iframe[title="Interface preview"]')
    await expect(preview.getByText('Inline note',{exact:true})).toBeVisible()
    await expect(preview.getByLabel('Note',{exact:true})).toHaveCount(0)
    assert.equal(await preview.locator('#ui-root').evaluate(node=>(node as HTMLElement).inert),true)
    await preview.getByText('Inline note',{exact:true}).evaluate(node=>node.setAttribute('data-stream-card','retained'))
    await frame.evaluate(node=>node.setAttribute('data-stream-witness','retained'))
    assert.equal((await f.ui.surfaces.list()).length,0)
    await session.evidence.save('first-card.png',await page.screenshot(),'image/png')
    f.advance()
    await expect(preview.getByLabel('Note',{exact:true})).toBeVisible()
    await expect(frame).toHaveAttribute('data-stream-witness','retained')
    await expect(preview.getByText('Inline note',{exact:true})).toHaveAttribute('data-stream-card','retained')
    assert.equal(await preview.locator('#ui-root').evaluate(node=>(node as HTMLElement).inert),true)
    assert.equal(await preview.locator('html').evaluate(()=>typeof (window as any).berryUI),'undefined')
    assert.equal((await f.ui.surfaces.list()).length,0)
    await session.evidence.save('streamed-fields.png',await page.screenshot(),'image/png')
    f.resume();await session.wait(async()=>f.machine.inspect(id).status,value=>value==='idle')
    const form=feed.frameLocator('iframe[title="Inline note"]')
    await expect(form.getByLabel('Note',{exact:true})).toBeEditable()
    await expect(frame).toHaveCount(0)
    await form.getByLabel('Note',{exact:true}).fill('One streamed answer')
    await form.getByRole('button',{name:'Save note',exact:true}).click()
    await expect(form.getByRole('status')).toHaveText('Action completed.')
    assert.deepEqual((await f.machine.state!.get('user','inline-record')).value,{note:'One streamed answer'})
    await session.evidence.json('entry-layout',await inspectEntryLayout(page))
    await session.evidence.save('submitted.png',await page.screenshot(),'image/png')
    const original=(await f.ui.surfaces.list())[0]!
    await page.reload();await startupView(page)
    await expect(feed.getByRole('button',{name:'Open interface: Inline note',exact:true})).toBeVisible()
    await feed.getByRole('button',{name:'Open interface: Inline note',exact:true}).click()
    await expect(form.getByLabel('Note',{exact:true})).toBeVisible()
    const publications=await f.ui.surfaces.list()
    assert.deepEqual(publications,[original])
    const calls=f.machine.executions.flatMap(execution=>f.machine.inspect(execution.id).calls)
    await session.evidence.json('result',{modelCalls:calls.filter(call=>call.target?.id==='model').length,
      publicationCalls:calls.filter(call=>call.target?.id==='machine.ui.publish').length,publications:publications.length,
      effects:calls.filter(call=>call.target?.id==='machine.state.write').length,errors,stablePreview:true})
  }finally{
    f.advance();f.resume()
    try{await f.machine.cancel(id);await running;await session.evidence.save('streaming-history.bundle',await f.machine.export(),'application/json');await session.capture()}
    finally{await session.close();await host.close();await f.close();await account.close();vault.close();await peer.close()}
  }
}
