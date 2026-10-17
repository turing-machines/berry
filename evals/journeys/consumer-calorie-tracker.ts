import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import type {DesktopSession} from '../windows/session.ts'
import type {Execution} from '../../server/protocol.ts'
import {allAgents, switchTo} from '../../tests/fixtures/client-navigation.ts'
import {continuation, developmentOutcome} from '../scenarios/agent-builder/deliver.ts'
import {browse, current, latest, outputs, receiving, served, watch} from './consumer.ts'

// The owner's second base journey (2026-10-15): Agent Builder makes a calorie
// tracker that accepts food photos through a web page and keeps a diary, and
// the consumer then uses it. No setup, access card or follow-up is part of the job.
const request = 'Make me a calorie tracker agent: I upload food photos through a web page and it keeps my food diary.'
const nudge = 'Decide the details yourself and build it.'
// "Nikon D80 Apple" by Abhijit Tembhekar, CC BY 2.0
// (https://commons.wikimedia.org/wiki/File:Red_Apple.jpg).
const photo = new URL('../fixtures/food/red-apple.jpg', import.meta.url)

export default async function run(session: DesktopSession) {
  const {page, expect, signal} = session
  await session.connectLocal()
  // The agents are known once the machine finished initializing, not when its transport answers.
  const builder = (await session.ready()).agents.find(agent => agent.name === 'agent-builder')
  assert.ok(builder, 'Agent Builder is not installed')
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  // Every section starts on the home screen, the Assistant's conversation; a
  // section about Agent Builder first returns to its conversation.
  const section = session.sections(async () => {
    await page.setViewportSize({width: 1280, height: 860})
    await page.reload()
    await page.getByRole('button', {name: 'Home', exact: true}).click({timeout: 30000})
    await expect(composer).toBeEditable()
  })
  await page.setViewportSize({width: 1280, height: 860})
  let sessionId: string | undefined, started = 0, deliveredMs: number | undefined, followUps = 0, after = 0
  let view: Execution | undefined
  // A turn ends when the builder is idle and either delivered or answered without developing.
  const finished = (mark: number) => (view: Execution) => {
    if (view.status !== 'idle' || view.calls.some(call => call.outcome === null)) return false
    return view.calls.some(continuation) ? developmentOutcome(view.calls) !== undefined : outputs(view).some(record => record.sequence > mark)
  }
  const ask = await section('Request', async () => {
    await session.step('Open Agents', async () => {
      await allAgents(page)
      await expect(page.getByRole('button', {name: `Open ${builder.title ?? builder.name}`, exact: true})).toBeVisible()
    })
    await session.step('Open Agent Builder', async () => {
      await page.getByRole('button', {name: `Open ${builder.title ?? builder.name}`, exact: true}).click()
      await expect(composer).toBeEditable()
    })
    await session.step('Type the request', async () => {
      await composer.fill(request)
      await expect(composer).toHaveValue(request)
    })
    await session.evidence.json('requests/request', {content: request})
    // The answer is what follows the conversation's last output before the request.
    const marks = new Map<string, number>()
    for (const item of (await session.api.sessions(signal)).filter(item => item.name === 'agent-builder'))
      marks.set(item.id, latest(await session.api.inspect(item.executionId, signal)))
    await session.step('Send the request', async () => {
      await page.getByRole('button', {name: 'Send', exact: true}).click()
      started = Date.now()
      sessionId = await receiving(session, 'agent-builder', 'calorie tracker')
    })
    after = marks.get(sessionId!) ?? 0
  })
  const built = ask && await section('Building the agent', async () => {
    await switchTo(page, builder.title ?? builder.name)
    await expect(composer).toBeEditable()
    view = await watch(session, sessionId!, finished(after),
      {early: 'Watch Agent Builder work for 30 seconds', later: 'Watch Agent Builder work for 2 minutes', ready: 'Wait until the agent is ready'})
    if (!view.calls.some(continuation)) {
      followUps++
      const mark = latest(view)
      await session.evidence.json('requests/nudge', {content: nudge})
      await session.step('Ask Agent Builder to build it', async () => {
        await composer.fill(nudge)
        await page.getByRole('button', {name: 'Send', exact: true}).click()
      })
      view = await session.step('Wait for the agent after asking again', () => session.wait(() => current(session, sessionId!), finished(mark)))
    }
    deliveredMs = Date.now() - started
    const status = developmentOutcome(view.calls)?.status
    assert.ok(status === 'completed', `Agent Builder finished without delivering an agent: its development ended ${status ?? 'without an outcome'}`)
  })
  const outcome = view ? developmentOutcome(view.calls) : undefined
  const receipt = outcome?.status === 'completed' ? outcome.content as {agents?: string[]; preparation?: string} | null : null
  const installed = (await session.api.info(signal)).agents.filter(agent => receipt?.agents?.includes(agent.name))
  const listed = built && await section('The new agent', async () => {
    await session.step('Find the new agent in Agents', async () => {
      await allAgents(page)
      assert.ok(installed.length, 'No delivered agent is installed')
      for (const agent of installed) await expect(page.getByRole('button', {name: `Open ${agent.title ?? agent.name}`, exact: true})).toBeVisible()
    })
  })
  const service = built ? await served(session) : undefined
  const result: Record<string, unknown> = {deliveredMs: deliveredMs ?? null, followUps, outcome: outcome ?? null, installed: installed.map(agent => agent.name),
    service: service ? {name: service.name, url: service.observation!.url} : null}
  const used = service && await section('The tracker page', async () => {
    const browser = await browse(session, {width: 1200, height: 900})
    result.pageErrors = browser.errors
    await session.step('Open the tracker page', () => browser.page.goto(service.observation!.url!, {waitUntil: 'load'}), browser.page)
    const uploaded = Date.now()
    await session.step('Upload a food photo', async () => {
      const file = browser.page.locator('input[type=file]')
      if (!await file.count()) await browser.page.getByRole('button', {name: /add|photo|upload|meal/i}).first().click()
      await file.first().setInputFiles({name: 'lunch.jpg', mimeType: 'image/jpeg', buffer: await readFile(photo)})
      await browser.page.waitForTimeout(1500)
      const analyze = browser.page.getByRole('button', {name: /analy|estimate|scan|calculate|(?:add|log|save).*(?:meal|diary|food)|upload|submit/i})
      if (!await browser.page.locator('body').innerText().then(text => /kcal|calor/i.test(text) && /apple/i.test(text)) && await analyze.count()
        && await analyze.first().isEnabled()) await analyze.first().click()
    }, browser.page)
    await session.step('See the calories', async () => {
      result.recognized = await browser.page.waitForFunction(() => /apple/i.test(document.body.innerText) && /kcal|calor/i.test(document.body.innerText),
        undefined, {timeout: 300000}).then(() => true, () => false)
      result.uploadMs = Date.now() - uploaded
      assert.ok(result.recognized, 'The page shows no calories for the photo')
    }, browser.page)
    await session.evidence.save('tracker-uploaded.png', await browser.page.screenshot({fullPage: true}), 'image/png')
    await session.evidence.save('tracker-uploaded.txt', Buffer.from(await browser.page.locator('body').innerText()), 'text/plain')
    await session.step('Reload the page', async () => {
      await browser.page.reload({waitUntil: 'load'})
      result.retained = await browser.page.waitForFunction(() => /apple/i.test(document.body.innerText), undefined, {timeout: 60000}).then(() => true, () => false)
      assert.ok(result.retained, 'The diary lost the entry after a reload')
    }, browser.page)
  })
  const calls = sessionId ? (await session.api.calls(sessionId, signal, 'threads')).calls : []
  Object.assign(result, {modelCalls: calls.filter(call => call.name === 'generate').length, toolCalls: calls.filter(call => call.name !== 'generate').length,
    continuations: calls.filter(continuation).length, sections: {ask, built: !!built, listed: !!listed, used: !!used}})
  await session.evidence.json('result', result)
  // The acceptance of the API journey this replaces.
  await session.evidence.json('acceptance', {passed: followUps === 0 && !!receipt?.agents?.length && installed.length === receipt!.agents!.length
    && !!service && result.recognized === true && result.retained === true && ((result.pageErrors ?? []) as string[]).length === 0, ...result})
}
