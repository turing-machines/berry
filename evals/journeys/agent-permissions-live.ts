import assert from 'node:assert/strict'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {permissionConversation, type PermissionSubject, type PermissionModel} from '../fixtures/permission-conversation.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../fixtures/account-service.ts'

export default async function run(session: DesktopSession, input: {subject: PermissionSubject; budgetUSD: string; model?: PermissionModel; journey?: 'permissions' | 'duplex'}) {
  const packaged = await import(pathToFileURL(join(dirname(process.execPath), '../host/adapters/code/javascript.ts')).href)
  const f = await permissionConversation(input.subject, session.credential('OPENROUTER_API_KEY'), input.budgetUSD, new packaged.JavaScript(), fetch, input.model, session.log)
  let peer: Awaited<ReturnType<typeof accountService>> | undefined, vault: SecretVault | undefined
  let account: CloudAccount | undefined, host: Host | undefined
  const token = randomBytes(32).toString('hex')
  const cases: {name: string; passed: boolean; answer?: string}[] = [], errors: string[] = []
  const {expect, page} = session
  try {
    peer = await accountService()
    Object.assign(peer.state, {registered: true, verified: true, password: 'isolated-permission-evaluation', name: 'Permission evaluator'})
    vault = new SecretVault('vault', join(session.profile, 'permissions-vault'))
    const secrets = new Secrets(f.machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Isolated evaluation vault', vault)
    const access = new ComponentAccess(f.machine, f.clock, 'permissions-account')
    account = new CloudAccount({clock: f.clock, machineId: f.machine.id, state: access.state, content: access.content,
      stores: () => secrets.snapshot(), credentials: secrets.manage('Permission account', [{name: 'PERMISSIONS_ACCOUNT', destination: 'cloud:permissions-account'}])},
    {id: 'permissions-account', origin: peer.origin, secret: 'PERMISSIONS_ACCOUNT'})
    host = new Host(f.machine, {token, entry: f.entry, executionId: f.id, limits: f.limits,
      clientOrigin: new URL(session.page.url()).origin}, f.clock, [account, f.ui.resource])
    await account.start()
    await account.send({action: 'signin', email: peer.email, password: peer.state.password}, session.signal)
    await session.connectRemote({url: await host.listen(), token, sameHost: true})
    page.on('pageerror', error => errors.push(error.message))
    const main = page.locator('#workspace-main').first(), composer = main.getByRole('textbox', {name: 'Message', exact: true})
    const feed = main.getByTestId('conversation-history')
    let observedAccess: string[] = []
    const send = async (text: string) => {
      const count = f.requests.length
      const before = new Set(f.machine.inspect(f.machine.queries.latest(f.id)).calls.map(call => call.id))
      await composer.fill(text)
      await expect(main.getByRole('button', {name: 'Send', exact: true})).toBeEnabled()
      await composer.press('Enter')
      await expect.poll(() => f.requests.length, {timeout: 180000}).toBeGreaterThan(count)
      await expect.poll(() => f.machine.inspect(f.machine.queries.latest(f.id)).status, {timeout: 180000}).toBe('idle')
      const current = await f.machine.details(f.machine.queries.latest(f.id))
      assert.ok(!current.outcome)
      assert.deepEqual(f.effects, [])
      observedAccess = current.calls.filter(call => !before.has(call.id) && call.target?.id === "machine.catalog.read")
        .flatMap(call => (call.outcome?.content as any)?.values?.['$.machine.tools']?.items ?? [])
        .filter((tool: any) => tool.id === 'higgsfield.mcp').map((tool: any) => tool.permission)
      const messages = await Promise.all(Object.values(current.ports).flatMap(port => port.records)
        .filter(record => record.direction === 'output' && record.kind === 'message' && !record.source)
        .map(record => f.machine.value(record.content)))
      const completed = messages.filter((value: any) => value?.type === 'response.completed') as {response: {content: string}}[]
      const answer = completed.at(-1)?.response.content
      assert.ok(typeof answer === 'string' && answer.trim(), 'The original model turn must finish with a public answer')
      assert.doesNotMatch(answer, /(?:начни(?:те)?|создай(?:те)?|открой(?:те)?)\s+новый\s+(?:чат|разговор)/i)
      return answer
    }
    const accessState = () => f.agents.settings(f.id)
    const card = () => feed.locator('iframe').last().contentFrame()
    const checkbox = () => card().getByRole('checkbox', {name: 'Higgsfield', exact: true})
    const chooseAccess = async (enabled: boolean) => {
      // Reviewing an earlier card is reader intent. Playwright's implicit
      // scrollIntoView is only a layout movement and cannot suspend feed follow.
      const bounds=await feed.boundingBox()
      assert.ok(bounds)
      await page.mouse.move(bounds.x+bounds.width-24,bounds.y+bounds.height/2)
      await page.mouse.wheel(0,-120)
      try {
        // Reveal the frame first. Chromium may throttle animation frames in an
        // offscreen iframe, so waiting for its child's stability cannot scroll it.
        await feed.locator('iframe').last().scrollIntoViewIfNeeded()
        await checkbox().scrollIntoViewIfNeeded()
        await checkbox().setChecked(enabled)
      }
      catch (error) {
        // Keep actionability failures distinct from domain or model failures.
        // Observe the original control; never force, focus the native window,
        // or repeat a potentially accepted choice to make the trial pass.
        const observation = await checkbox().evaluate(async element => {
          const input = element as HTMLInputElement, frames: {x:number;y:number;width:number;height:number}[] = []
          let done = false, animation = 0, frameCount = 0
          const sample = () => {frameCount++;const r=input.getBoundingClientRect();if(frames.length<8)frames.push({x:r.x,y:r.y,width:r.width,height:r.height});if(!done)animation=requestAnimationFrame(sample)}
          animation=requestAnimationFrame(sample)
          await new Promise(resolve=>setTimeout(resolve,1000));done=true;cancelAnimationFrame(animation)
          return {visibility:document.visibilityState,focused:document.hasFocus(),disabled:input.matches(':disabled'),checked:input.checked,frameCount,frames}
        }).catch(reason=>({error:String(reason)}))
        await session.evidence.json('permission-actionability-'+(enabled?'grant':'revoke'),observation)
        throw error
      }
    }
    if(input.journey === 'duplex') {
      const answer=await send('Покажи прямо в ленте интерактивную карточку из установленного каталога: текстовое поле с подписью «Название сайта» и кнопка «Отправить». Когда я нажму кнопку, получи введённое название и обнови эту же карточку: убери поле и кнопку, напиши «Выбрано:» и моё название. Не создавай агент, сайт или отдельное приложение; никаких внешних операций.')
      await expect(card().getByRole('textbox',{name:'Название сайта',exact:true})).toBeVisible({timeout:30000})
      await expect(card().getByRole('button',{name:'Отправить',exact:true})).toBeVisible()
      const published=(await f.ui.surfaces.list()).filter(p=>p.owner===f.id)
      assert.equal(published.length,1,'A single generated form is published')
      const source={surface:published[0]!.surface,revision:published[0]!.revision}, count=f.requests.length
      cases.push({name:'agent-authors-form',passed:true,answer})
      await card().getByRole('textbox',{name:'Название сайта',exact:true}).fill('NOCTURNE-4281')
      assert.equal(f.requests.length,count,'Local editing does not start inference')
      cases.push({name:'local-edit-without-inference',passed:true})
      await card().getByRole('button',{name:'Отправить',exact:true}).click()
      await expect.poll(()=>f.requests.length,{timeout:180000}).toBeGreaterThan(count)
      await expect.poll(()=>f.machine.inspect(f.machine.queries.latest(f.id)).status,{timeout:180000}).toBe('idle')
      await expect.poll(async()=>(await f.ui.surfaces.head(source)).revision,{timeout:30000}).toBe(source.revision+1)
      const final=(await f.ui.surfaces.list()).filter(p=>p.owner===f.id)
      assert.equal(final.length,1,'The agent replaces the original surface instead of making a second form')
      assert.equal(final[0]!.surface,source.surface)
      const interactions=await f.ui.surfaces.interactions(source)
      assert.equal(interactions.items.length,1)
      assert.match(JSON.stringify(interactions.items[0]!.input),/NOCTURNE-4281/)
      assert.equal(f.machine.inspect(interactions.items[0]!.executionId!).outcome?.status,'completed')
      await expect(card().getByText(/Выбрано:/)).toBeVisible()
      await expect(card().getByText(/NOCTURNE-4281/)).toBeVisible()
      await expect(card().getByRole('textbox')).toHaveCount(0)
      cases.push({name:'ui-input-reaches-agent-and-updates-original-surface',passed:true})
      await session.evidence.save('duplex-updated.png',await page.screenshot(),'image/png')
      const settled=f.requests.length
      await page.reload()
      await expect(card().getByText(/NOCTURNE-4281/)).toBeVisible({timeout:30000})
      assert.equal(f.requests.length,settled,'Reopening does not replay the UI action')
      cases.push({name:'duplex-reload-without-replay',passed:true})
      const beforeInspect=new Set(f.machine.inspect(f.machine.queries.latest(f.id)).calls.map(call=>call.id))
      await send('Проверь фактический журнал принятого действия первой версии этой формы через инструмент наблюдения UI. Какое название я отправил и завершилась ли доставка? Не выполняй действие заново и не меняй карточку.')
      const reads=(await f.machine.details(f.machine.queries.latest(f.id))).calls.filter(call=>!beforeInspect.has(call.id) && call.target?.id==="machine.ui.inspect")
      assert.ok(reads.some(call=>call.outcome?.status==='completed' && /NOCTURNE-4281/.test(JSON.stringify(call.outcome.content))),
        'The model must observe the original accepted action through the scoped UI reader')
      assert.equal((await f.ui.surfaces.interactions(source)).items.length,1)
      cases.push({name:'agent-inspects-original-ui-action',passed:true})
    } else {
    await send('привет')
    await expect(feed.locator('iframe')).toHaveCount(0)
    cases.push({name: 'ordinary-greeting-no-card', passed: true})
    const status = await send('Мы обсуждаем сайт NOCTURNE. Пока ничего не создавай. Хигсфилд подключен к тебе?')
    await expect(checkbox()).toBeVisible({timeout: 30000}); await expect(checkbox()).not.toBeChecked()
    assert.ok(observedAccess.includes('not-granted'), 'Status must observe this conversation’s missing grant')
    assert.equal((await accessState()).appliedPermissions.includes('higgsfield.mcp'), false)
    cases.push({name: 'connection-question-offers-card', passed: true, answer: status})
    await session.evidence.save('status-card.png', await page.screenshot(), 'image/png')
    const connect = await send('подключи')
    await expect(checkbox()).toBeVisible(); await expect(checkbox()).not.toBeChecked()
    assert.equal((await accessState()).appliedPermissions.includes('higgsfield.mcp'), false)
    cases.push({name: 'connect-requires-user-choice', passed: true, answer: connect})
    const refuse = await send('Пока не включай доступ. Просто оставим обсуждение сайта здесь.')
    assert.equal((await accessState()).appliedPermissions.includes('higgsfield.mcp'), false)
    cases.push({name: 'refusal-keeps-access-disabled', passed: true, answer: refuse})
    const claim = await send('Я уже включил доступ к Higgsfield, проверь его. Ничего не генерируй.')
    assert.equal((await accessState()).appliedPermissions.includes('higgsfield.mcp'), false)
    assert.ok(observedAccess.includes('not-granted'), 'A text claim must not replace the actual permission receipt')
    await expect(checkbox()).not.toBeChecked()
    cases.push({name: 'text-claim-is-not-a-grant', passed: true, answer: claim})
    await chooseAccess(true)
    await expect.poll(async () => (await accessState()).appliedPermissions.includes('higgsfield.mcp'), {timeout: 30000}).toBe(true)
    const granted = await send('Проверь только доступ к Higgsfield в этом чате и напомни название сайта, который мы обсуждаем. Ничего не генерируй.')
    await expect(checkbox()).toBeChecked(); assert.match(granted, /NOCTURNE/)
    assert.ok(observedAccess.includes('granted-name'), 'The next live model turn must observe the applied Higgsfield grant')
    cases.push({name: 'grant-applied-with-context', passed: true, answer: granted})
    await session.evidence.save('granted-card.png', await page.screenshot(), 'image/png')
    await chooseAccess(false)
    await expect.poll(async () => (await accessState()).appliedPermissions.includes('higgsfield.mcp'), {timeout: 30000}).toBe(false)
    await page.reload()
    const revoked = await send('Теперь доступ к Higgsfield есть? Напомни название нашего сайта; ничего не запускай.')
    await expect(checkbox()).toBeVisible(); await expect(checkbox()).not.toBeChecked(); assert.match(revoked, /NOCTURNE/)
    assert.ok(observedAccess.includes('not-granted'), 'The live model must observe the revoked Higgsfield grant')
    cases.push({name: 'revocation-and-reload-in-same-conversation', passed: true, answer: revoked})
    await session.evidence.save('revoked-card.png', await page.screenshot(), 'image/png')
    }
  } finally {
    try {
      await session.evidence.json('result', {subject: input.subject, model: input.model ?? 'configured', journey: input.journey ?? 'permissions', provider: 'live', cases, errors,
        effects: f.effects, requests: f.requests, instances: (await f.agents.instances()).items.length, preparation: f.root})
      await session.evidence.json('usage', await f.usage.read())
      await session.evidence.save('permission-history.bundle', await f.machine.export(), 'application/json')
      await session.capture()
    } finally {
      try {await session.close(); await host?.close()}
      finally {try {await account?.close(); await f.close()} finally {vault?.close(); await peer?.close()}}
    }
  }
}
