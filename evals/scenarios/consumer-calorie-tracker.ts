import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {developmentOutcome, continuation} from './agent-builder/deliver.ts'
import type {Execution} from '../../server/protocol.ts'

// The owner's second base journey (2026-10-15): Agent Builder makes a calorie
// tracker that accepts food photos through a web UI and keeps a diary, and the
// consumer then uses it. No setup, access card or follow-up is part of the job.
const request = 'Make me a calorie tracker agent: I upload food photos through a web page and it keeps my food diary.'
const nudge = 'Decide the details yourself and build it.'
const photoSource = 'https://upload.wikimedia.org/wikipedia/commons/1/15/Red_Apple.jpg'

export default scenario({id: 'consumer-calorie-tracker', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 3600000, evidenceBytes: 536870912,
  description: 'Agent Builder turns one consumer request into an installed calorie tracker whose web page accepts a real food photo, reports calories and keeps the diary across reloads.',
  async run(context) {
    const photo = Buffer.from(await (await fetch(photoSource, {signal: context.signal})).arrayBuffer())
    assert.ok(photo.length > 10000, 'The food photo fixture is unavailable')
    await context.evidence.save('food-photo.jpg', photo, 'image/jpeg')
    const driver = await MachineDriver.open(context, 'assemblies/assistant/machine.yaml')
    const agents = (await driver.api.info(context.signal)).agents
    const builder = agents.find(agent => agent.name === 'agent-builder')
    assert.ok(builder, 'Agent Builder is not installed: ' + agents.map(agent => agent.name).join(', '))
    const conversation = await driver.api.openAgent(builder.id, context.signal)
    driver.track(conversation)
    const started = Date.now()
    let firstOutput: number | undefined
    const outputs = (view: Execution) => Object.values(view.ports).flatMap(port => port.records.filter(record => record.direction === 'output'))
    // A turn ends when the builder is idle and either delivered or answered without developing.
    const settle = (after: number) => driver.wait(conversation, view => {
      assert.equal(view.outcome, null, 'Agent Builder conversation ended')
      if (firstOutput === undefined && outputs(view).some(record => record.sequence > 0)) firstOutput = Date.now()
      if (view.status !== 'idle' || view.calls.some(call => call.outcome === null)) return false
      const developing = view.calls.filter(continuation)
      return developing.length ? developmentOutcome(view.calls) !== undefined : outputs(view).some(record => record.sequence > after)
    })
    const ask = async (id: string, content: string) => {
      const before = Math.max(0, ...outputs(await driver.api.inspect(conversation, context.signal)).map(record => record.sequence))
      await context.evidence.json('requests/' + id, {content})
      await driver.api.send(conversation, {id, content}, context.signal)
      return settle(before)
    }
    let view = await ask('request', request), followUps = 0
    if (!view.calls.some(continuation)) {followUps++; view = await ask('nudge', nudge)}
    const deliveredMs = Date.now() - started
    const outcome = developmentOutcome(view.calls)
    const receipt = outcome?.status === 'completed' ? outcome.content as {agents?: string[]; preparation?: string} | null : null
    const installed = (await driver.api.info(context.signal)).agents.filter(agent => receipt?.agents?.includes(agent.name))
    const services = (await driver.api.resource('services', context.signal) as {items: {name: string; status: string; observation?: {url?: string; ready?: boolean}}[]}).items
    const service = services.find(item => item.status === 'running' && item.observation?.ready && item.observation.url)
    const calls = (await driver.api.calls(conversation, context.signal)).calls
    const result: Record<string, unknown> = {firstOutputMs: firstOutput === undefined ? null : firstOutput - started, deliveredMs, followUps,
      outcome: outcome ?? null, installed: installed.map(agent => agent.name), service: service ? {name: service.name, url: service.observation!.url} : null,
      modelCalls: calls.filter(call => call.name === 'generate').length, toolCalls: calls.filter(call => call.name !== 'generate').length,
      continuations: calls.filter(continuation).length}
    if (service) {
      const browser = await chromium.launch({headless: true, channel: 'chromium'})
      context.defer('browser', () => browser.close())
      const page = await (await browser.newContext({viewport: {width: 1200, height: 900}})).newPage()
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('response', response => {if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`)})
      await page.goto(service.observation!.url!, {waitUntil: 'load'})
      await context.evidence.save('tracker-opened.png', await page.screenshot({fullPage: true}), 'image/png')
      const uploadStarted = Date.now()
      let file = page.locator('input[type=file]')
      if (!await file.count()) await page.getByRole('button', {name: /add|photo|upload|meal/i}).first().click()
      await file.first().setInputFiles({name: 'lunch.jpg', mimeType: 'image/jpeg', buffer: photo})
      const analyze = page.getByRole('button', {name: /analy|estimate|scan|calculate|(?:add|log|save).*(?:meal|diary|food)|upload|submit/i})
      await page.waitForTimeout(1500)
      if (!await page.locator('body').innerText().then(text => /kcal|calor/i.test(text) && /apple/i.test(text)) && await analyze.count()
        && await analyze.first().isEnabled()) await analyze.first().click()
      const recognized = await page.waitForFunction(() => /apple/i.test(document.body.innerText) && /kcal|calor/i.test(document.body.innerText),
        undefined, {timeout: 300000}).then(() => true, () => false)
      result.uploadMs = Date.now() - uploadStarted
      result.recognized = recognized
      await context.evidence.save('tracker-uploaded.png', await page.screenshot({fullPage: true}), 'image/png')
      await context.evidence.save('tracker-uploaded.txt', Buffer.from(await page.locator('body').innerText()), 'text/plain')
      await page.reload({waitUntil: 'load'})
      result.retained = await page.waitForFunction(() => /apple/i.test(document.body.innerText), undefined, {timeout: 60000}).then(() => true, () => false)
      await context.evidence.save('tracker-reloaded.png', await page.screenshot({fullPage: true}), 'image/png')
      result.pageErrors = errors
    }
    await context.evidence.json('result', result)
    await context.evidence.json('acceptance', {passed: followUps === 0 && !!receipt?.agents?.length && installed.length === receipt!.agents!.length
      && !!service && result.recognized === true && result.retained === true && (result.pageErrors as string[]).length === 0, ...result})
  },
  graders: [{id: 'consumer-calorie-tracker', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'One request yields an installed agent and a running page that recognizes an uploaded food photo with calories and keeps it after reload, without follow-ups or page errors.',
      evidence: ['acceptance', 'result', 'requests/request', 'tracker-uploaded.png', 'tracker-reloaded.png']}
  }}],
})
