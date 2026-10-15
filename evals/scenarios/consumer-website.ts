import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import type {Execution} from '../../server/protocol.ts'
import type {Json} from '../../machine/memory/value.ts'

// The owner's original request (2026-10-15). A consumer types it once and gets
// a working site: no setup, access card or follow-up message is part of the job.
const request = 'сделай мне сайт в стиле бегущий по лезвию 2049, ассеты сделай сгенериурй фотореалистичные, на главное на фоне видео зацикленное должно быть на первом экране'
const nudge = 'Decide the details yourself and finish the site.'

type Calls = Awaited<ReturnType<MachineDriver['api']['calls']>>['calls']
const text = (value: Json | undefined) => JSON.stringify(value ?? null)
// The Assistant's offered generation tools for this assembly.
const media = (calls: Calls, kind: 'image' | 'video') => calls.filter(call => call.status === 'completed'
  && (kind === 'image' ? /nano-banana|image/ : /seedance|video|clip/).test(call.name ?? ''))

export default scenario({id: 'consumer-website', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 2400000, evidenceBytes: 536870912,
  description: 'The default Assistant turns one Russian website request into a served site with generated photorealistic images and a looping hero video, without setup, access cards or follow-up messages.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'assemblies/assistant/machine.yaml')
    const assistant = (await driver.api.info(context.signal)).agents.find(agent => agent.name === 'assistant')!
    const conversation = await driver.api.openAgent(assistant.id, context.signal)
    driver.track(conversation)
    const started = Date.now()
    let firstOutput: number | undefined
    const outputs = (view: Execution) => Object.values(view.ports).flatMap(port => port.records.filter(record => record.direction === 'output'))
    const settle = (after: number) => driver.wait(conversation, view => {
      assert.equal(view.outcome, null, 'Assistant conversation ended')
      if (firstOutput === undefined && outputs(view).some(record => record.sequence > 0)) firstOutput = Date.now()
      return view.status === 'idle' && view.calls.every(call => call.outcome !== null) && outputs(view).some(record => record.sequence > after)
    })
    const ask = async (id: string, content: string) => {
      const before = Math.max(0, ...outputs(await driver.api.inspect(conversation, context.signal)).map(record => record.sequence))
      await context.evidence.json('requests/' + id, {content})
      await driver.api.send(conversation, {id, content}, context.signal)
      await settle(before)
    }
    const served = async () => {
      const calls = (await driver.api.calls(conversation, context.signal)).calls
      const services = await driver.api.resource('services', context.signal) as {items: {status: string; observation?: {url?: string; ready?: boolean}}[]}
      const url = services.items.find(item => item.status === 'running' && item.observation?.ready && item.observation.url)?.observation?.url
      return {calls, url}
    }
    await ask('request', request)
    const firstTurnMs = Date.now() - started
    let followUps = 0
    if (!(await served()).url) { followUps++; await ask('nudge', nudge) }
    const {calls, url} = await served()
    const model = calls.filter(call => call.name === 'generate')
    const site: Record<string, Json> = {url: url ?? null}
    if (url) {
      const page = await fetch(url, {signal: context.signal})
      const html = await page.text()
      site.status = page.status
      site.html = html.slice(0, 200000)
      const video = /<video\b[^>]*>/i.exec(html)?.[0] ?? ''
      site.video = video
      site.loop = /\bloop\b/i.test(video) && /\bautoplay\b/i.test(video)
      const references = [...new Set([...html.matchAll(/(?:src|href|poster)=["']([^"'#?]+\.(?:png|jpe?g|webp|mp4|webm))["']|url\(["']?([^"')]+\.(?:png|jpe?g|webp))["']?\)/gi)]
        .map(match => match[1] ?? match[2]!))]
      const assets = []
      for (const reference of references) {
        const response = await fetch(new URL(reference, url), {signal: context.signal})
        const bytes = (await response.arrayBuffer()).byteLength
        assets.push({reference, status: response.status, type: response.headers.get('content-type'), bytes})
      }
      site.assets = assets
    }
    const result = {
      firstTurnMs, firstOutputMs: firstOutput === undefined ? null : firstOutput - started, totalMs: Date.now() - started,
      followUps, modelCalls: model.length, toolCalls: calls.length - model.length,
      catalogReads: calls.filter(call => call.name === 'machine.catalog.read').length,
      images: media(calls, 'image').length, videos: media(calls, 'video').length,
      accessCards: calls.filter(call => /AgentPermissions/.test(text(call.outcome?.content))).length,
      site,
    }
    await context.evidence.json('result', result)
    const assets = (site.assets ?? []) as {type: string | null; status: number; bytes: number}[]
    const ok = (kind: string) => assets.some(asset => asset.status === 200 && asset.type?.startsWith(kind) && asset.bytes > 10000)
    await context.evidence.json('acceptance', {passed: followUps === 0 && result.accessCards === 0 && site.status === 200
      && site.loop === true && ok('image/') && ok('video/') && result.images > 0 && result.videos > 0 && result.catalogReads <= 1, ...result})
  },
  graders: [{id: 'consumer-website', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'One message yields a served site whose page autoplays a looping generated video and loads generated images; no follow-up, access card or machine survey.',
      evidence: ['acceptance', 'result', 'requests/request']}
  }}],
})
