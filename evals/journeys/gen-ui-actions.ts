import assert from 'node:assert/strict'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {genUIContinuationFixture,tracedQuestion,tracedAnswer} from '../../tests/fixtures/gen-ui-continuation.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'
import {startupView} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session:DesktopSession) {
  const f=await genUIContinuationFixture(join(session.profile,'input.sqlite')),id=await f.start(false)
  const peer=await accountService(),token=randomBytes(32).toString('hex'),vault=new SecretVault('vault',join(session.profile,'input-vault'))
  Object.assign(peer.state,{registered:true,verified:true,password:'controlled-ui-password',name:'UI evaluator'})
  const secrets=new Secrets(f.machine.state!,vault.storeIdentity);secrets.admit('vault','Evaluation vault',vault)
  const access=new ComponentAccess(f.machine,f.clock,'input-account')
  const account=new CloudAccount({clock:f.clock,machineId:f.machine.id,state:access.state,content:access.content,
    stores:()=>secrets.snapshot(),credentials:secrets.manage('Input account',[{name:'INPUT_ACCOUNT',destination:'cloud:input-account'}])},
    {id:'input-account',origin:peer.origin,secret:'INPUT_ACCOUNT'})
  const host=new Host(f.machine,{token,executionId:id,entrySelection:{id:'assistant',agent:'assistant'},limits:f.limits,clientOrigin:new URL(session.page.url()).origin},f.clock,[f.ui.resource,account])
  const page=session.page,expect=session.expect,errors:string[]=[],commands:unknown[]=[],layouts:unknown[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  try {
    await account.start();await account.send({action:'signin',email:peer.email,password:peer.state.password},session.signal)
    const url=await host.listen();await f.warm();await f.update();const source=await f.ask()
    await session.connectRemote({url,token,sameHost:true});await startupView(page)
    await page.locator('#workspace-dock').getByRole('button',{name:'Close auxiliary panel',exact:true}).click()
    await expect(page.locator('iframe[title="Attached form"]')).toHaveCount(0)
    const first=page.getByRole('radio',{name:tracedQuestion.options[0]!.label,exact:true})
    await expect(first).toBeVisible()
    const opener=page.getByRole('button',{name:'Answer question',exact:true})
    if(await opener.count())await opener.click()
    for(const width of [1180,390])for(const theme of ['light','dark'] as const) {
      await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:theme})
      await expect(first).toBeEnabled()
      const geometry=await first.evaluate(input=>{
        const group=input.closest('[role="radiogroup"]')!,card=input.closest('[data-testid="conversation-surface"]')!,box=card.getBoundingClientRect()
        return {card:{left:box.left,right:box.right,width:box.width},choices:[...group.querySelectorAll('label')].map(label=>{
          const r=label.getBoundingClientRect(),style=getComputedStyle(label)
          return {left:r.left,right:r.right,height:r.height,scroll:label.scrollWidth,client:label.clientWidth,border:style.borderWidth,background:style.backgroundColor}
        })}
      })
      assert.ok(geometry.card.left>=-1 && geometry.card.right<=width+1,JSON.stringify(geometry))
      assert.equal(geometry.choices.length,2)
      for(const choice of geometry.choices) {
        assert.ok(choice.left>=geometry.card.left && choice.right<=geometry.card.right+1)
        assert.ok(choice.scroll<=choice.client+1 && choice.height>=44)
        assert.ok(parseFloat(choice.border)>0 && parseFloat(choice.border)<=1);assert.notEqual(choice.background,'rgba(0, 0, 0, 0)')
      }
      layouts.push({width,theme,...geometry})
      await session.evidence.save(`choices-${width}-${theme}.png`,await page.screenshot(),'image/png')
    }
    await first.focus();await page.keyboard.press('Space');await expect(first).toBeChecked()
    await page.keyboard.press('ArrowDown');await expect(page.getByRole('radio',{name:tracedQuestion.options[1]!.label,exact:true})).toBeChecked()
    await page.keyboard.press('ArrowUp');await expect(first).toBeChecked()
    await page.getByRole('textbox',{name:'Your answer',exact:true}).fill(tracedAnswer.text)
    f.expectContinuation();const count=f.requests.length
    let lost=false
    await page.route('**/resources/ui',async route=>{
      const body=route.request().postDataJSON()
      if(body?.operation!=='act')return route.continue()
      commands.push(body)
      if(lost)return route.continue()
      lost=true;await route.fetch();await route.abort('failed')
    })
    await page.getByRole('button',{name:'Send answer',exact:true}).click()
    await expect(page.getByText('Work continued after your answer',{exact:true})).toBeVisible()
    await f.idle(count+2);assert.equal(f.effects.length,1)
    const retry=page.getByRole('button',{name:'Retry answer delivery',exact:true})
    if(await retry.count())await retry.click()
    await expect(page.getByText('Answer delivered to agent',{exact:true})).toBeVisible()
    const inputs=(await f.machine.read(f.machine.queries.latest(id))).records.filter(r=>r.direction==='input' && r.correlation?.startsWith('ui:'))
    assert.equal(inputs.length,1);assert.match(JSON.stringify(inputs[0]!.content),/нуарного/)
    assert.match(JSON.stringify(f.requests[count]),/background-video/)
    const accepted=await f.ui.surfaces.interactions(source)
    assert.equal(accepted.items.length,1);assert.deepEqual(accepted.items[0]!.input,tracedAnswer)
    if(commands.length>1)assert.deepEqual(commands[0],commands[1])
    await session.evidence.save('continued.png',await page.screenshot(),'image/png')
    await page.unroute('**/resources/ui')
    await page.reload();await startupView(page)
    await expect(page.getByText('Work continued after your answer',{exact:true})).toBeVisible()
    await expect(page.getByText('Answer delivered to agent',{exact:true})).toBeVisible()
    assert.equal(f.effects.length,1);assert.deepEqual(errors,[])
    await session.evidence.json('layouts',layouts)
    await session.evidence.save('input-history.bundle',await f.machine.export(),'application/json')
    await session.evidence.json('result',{layouts:layouts.length,keyboard:true,answers:inputs.length,effects:f.effects.length,lostAcknowledgement:lost,commands:commands.length,errors})
  } catch(error) {await session.evidence.save('failure-before-close.png',await page.screenshot(),'image/png');throw error}
  finally {
    try {await session.capture()} finally {
      await session.close();await host.close();await f.close();await account.close();vault.close();await peer.close()
    }
  }
}
