import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {Execution} from '../../server/protocol.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

type Input = {request: string; answer: string; tools: string[]; permissions: string[]}

export default async function run(session: DesktopSession, input: Input) {
  const {signal, expect} = session
  await session.connectLocal()
  let api = session.api
  const first = await api.resource('components', signal) as ComponentSnapshot
  const custody = await api.resource('secrets', signal) as SecretsSnapshot
  const vault = custody.stores.find(item => item.id === 'vault' && item.available && item.writable)!
  assert.ok(vault)
  // A finite access grant only; the original profile remains its sole refresh owner.
  const grant = session.credential('HIGGSFIELD_EVALUATION_GRANT')
  const parsed = JSON.parse(grant)
  assert.equal(parsed.tokens.refresh_token, undefined)
  assert.ok(parsed.expiresAt > Date.now() + 2400000)
  await api.resource('secrets', signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'website-trial-higgsfield', value: grant, uses: ['oauth:mcp:higgsfield'], hint: 'Finite evaluation access; no refresh credential'})
  await api.resource('components', signal, {id: 'higgsfield', version: first.selections.find(item => item.id === 'higgsfield')?.version ?? 0,
    selection: {package: 'higgsfield', revision: '2', enabled: true,
      configuration: {authorization: 'website-trial-higgsfield', authentication: 'cli', tools: input.tools}}})
  await session.close(); await session.launch(); await session.attachLocal(); api = session.api
  const components = await api.resource('components', signal) as ComponentSnapshot
  const higgsfield = components.activation.bindings.find(item => item.id === 'higgsfield')
  await session.evidence.json('setup', {artifact: (await api.info(signal)),
    higgsfield: higgsfield && {id: higgsfield.id, status: higgsfield.status}})
  assert.equal(higgsfield?.status, 'ready')
  const captured = await api.resource('configuration', signal, {action: 'capture', package: 'berry/assistant@1'}) as {root: string}
  // Installed means authorized: every installed capability is available to the agent.
  const granted = new Set(components.activation.bindings.flatMap(item => item.capabilities ?? []))
  const admitted = input.permissions.filter(id => granted.has(id))
  const unavailable = input.permissions.filter(id => !granted.has(id))
  await session.evidence.json('permission-scope', {admitted, unavailable})
  assert.ok(admitted.includes('higgsfield.mcp'))
  const installations = await api.installations(signal)
  const selection = installations.find(item => item.id === 'berry/assistant' || item.id === 'assistant')!
  assert.ok(selection)
  const review = await api.reviewInstallation(selection.id, selection.version, captured.root, signal, admitted)
  await api.applyInstallation(selection.id, selection.version, captured.root, review.review, signal, admitted)
  await session.close(); await session.launch(); await session.attachLocal(); api = session.api
  await allAgents(session.page)
  const before = new Set((await api.instances(signal)).map(item => item.id))
  const manage = session.page.getByRole('button', {name: 'Manage Assistant', exact: true})
  const reconnect = session.page.getByRole('button', {name: 'Reconnect workspace', exact: true})
  await expect(manage.or(reconnect)).toBeVisible()
  if (await reconnect.isVisible()) {
    await session.page.getByRole('button', {name: 'Technical details', exact: true}).click()
    await session.evidence.text('startup-error', await session.page.locator('body').innerText())
    await session.evidence.save('startup-error.png', await session.page.screenshot(), 'image/png')
    await reconnect.click()
    await expect(manage).toBeVisible()
  }
  await manage.click()
  await session.page.getByRole('button', {name: 'New conversation with Assistant', exact: true}).click()
  const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
  await expect(composer).toBeEditable()
  const instance = (await api.instances(signal)).find(item => item.name === 'assistant' && !before.has(item.id))!
  assert.ok(instance)
  await session.evidence.json('request', {instance: instance.id, execution: instance.executionId, request: input.request, answer: input.answer})
  await composer.fill(input.request)
  await session.page.getByRole('button', {name: 'Send', exact: true}).click()
  let answered = false, last = '', idleAt = 0
  const answeredQuestions = new Set<string>()
  const observed = new Set([instance.executionId])
  for (;;) {
    signal.throwIfAborted()
    const current = (await api.instances(signal)).find(item => item.id === instance.id)!
    const view = await api.inspect(current.executionId, signal)
    observed.add(view.id)
    const signature = JSON.stringify([view.id, view.waitingInput, view.outcome, view.calls.map(call => [call.id, call.outcome?.status])])
    if (signature !== last) {
      last = signature; idleAt = Date.now()
      console.log(JSON.stringify({phase: 'trajectory', execution: view.id, calls: view.calls.length,
        pending: view.calls.filter(call => !call.outcome).map(call => call.target?.definition.name), waitingInput: view.waitingInput}))
    }
    // A single choice is answered by choosing it; other questions are sent.
    const submit = session.page.getByRole('button', {name: 'Send answer', exact: true})
    const answers = session.page.getByTestId('input-request').getByLabel('Answers', {exact: true}).getByRole('button', {disabled: false})
    if (await answers.count()) {
      const labels = await answers.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''))
      const key = JSON.stringify(labels)
      const index = labels.findIndex(label => /без.*(?:камер|скролл)|статич|static|без.*анимац|Свой кадр/i.test(label))
      if (index >= 0 && !answeredQuestions.has(key)) {
        const ordinal = answeredQuestions.size + 1
        await session.evidence.json('question-options/' + ordinal, labels)
        await session.evidence.save('question/' + ordinal + '.png', await session.page.screenshot(), 'image/png')
        await answers.nth(index).click()
        answeredQuestions.add(key); answered = true; idleAt = Date.now()
      }
    } else if (await submit.isVisible()) {
      const radios = session.page.getByRole('radio')
      const labels = await radios.evaluateAll(nodes => nodes.map(node => node.closest('label')?.textContent ?? node.getAttribute('aria-label') ?? ''))
      const key = JSON.stringify(labels)
      const index = labels.findIndex(label => /без.*(?:камер|скролл)|статич|static|без.*анимац|Свой кадр/i.test(label))
      if (index >= 0 && !answeredQuestions.has(key)) {
        const ordinal = answeredQuestions.size + 1
        await session.evidence.json('question-options/' + ordinal, labels)
        await radios.nth(index).check()
        const text = session.page.getByRole('textbox', {name: 'Your answer', exact: true})
        if (await text.isVisible()) await text.fill(input.answer)
        await session.evidence.save('question/' + ordinal + '.png', await session.page.screenshot(), 'image/png')
        await expect(submit).toBeEnabled()
        await submit.click()
        answeredQuestions.add(key); answered = true; idleAt = Date.now()
      }
    }
    if (view.outcome) {await session.evidence.json('terminal-execution', view); assert.fail('The original execution terminated; no automatic replay')}
    if (view.waitingInput && view.calls.length && view.calls.every(call => call.outcome) && Date.now() - idleAt > 15000) {
      const services = await api.resource('services', signal) as {items: {status: string; observation?: {url?: string; ready?: boolean}}[]}
      if (services.items.some(item => item.status === 'running' && item.observation?.ready && item.observation.url)) break
    }
    await delay(1000, undefined, {signal})
  }
  const trace: Execution[] = [], pending = [...observed], seen = new Set<string>()
  while (pending.length) {
    const id = pending.shift()!
    if (seen.has(id)) continue
    assert.ok(seen.size < 512)
    seen.add(id)
    const view = await api.inspect(id, signal)
    trace.push(view)
    pending.push(...view.calls.flatMap(call => call.childId ? [call.childId] : []))
  }
  await session.evidence.json('trace', trace, {publicSchemas: trace.flatMap(view => [view.target.definition,
    ...view.calls.flatMap(call => call.target ? [call.target.definition] : [])])})
  const calls = trace.flatMap(view => view.calls)
  const reviews = trace.filter(view => view.target?.definition.name === 'task_check')
  assert.ok(reviews.every(view => view.outcome?.status === 'completed'), 'Every invoked task review must finish; retain its original failure for diagnosis')
  const generations = calls.filter(call => /^generate_(image(?:_batch)?|video)$/.test(call.target?.definition.name ?? ''))
  const jobs = generations.flatMap(call => {
    if (call.outcome?.status !== 'completed') return []
    const content = call.outcome.content as {parts?: {text?: string}[]}
    return (content.parts ?? []).flatMap(part => {
      if (!part.text) return []
      let value
      try {value = JSON.parse(part.text)} catch {return []}
      if (value.all_terminal !== true || !Array.isArray(value.jobs)) return []
      return value.jobs.filter((job: {job_id?: string; status?: string; result_url?: string}) =>
        typeof job.job_id === 'string' && job.status === 'completed' && typeof job.result_url === 'string')
        .map((job: {job_id: string; result_url: string}) => ({...job, operation: call.target!.definition.name, call: call.id}))
    })
  })
  assert.ok(new Set(jobs.filter(job => /^generate_image/.test(job.operation)).map(job => job.job_id)).size >= 2,
    'Cost estimates and recommendations are not accepted media jobs')
  assert.ok(jobs.some(job => job.operation === 'generate_video'))
  await session.evidence.json('media-jobs', jobs)
  await session.evidence.save('conversation.png', await session.page.screenshot({fullPage: true}), 'image/png')
  const services = await api.resource('services', signal) as {items: {status: string; observation?: {url?: string; ready?: boolean}}[]}
  await session.evidence.json('services', services)
  const website = services.items.find(item => item.status === 'running' && item.observation?.url && item.observation.ready)
  assert.ok(website?.observation?.url, 'The assistant ended without a running website; retain the conversation for diagnosis')
  const opened = session.app.waitForEvent('window')
  await session.app.evaluate(({BrowserWindow}, url) => {
    const window = new BrowserWindow({show: false, webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true}})
    void window.loadURL(url)
  }, website.observation.url)
  const page = await opened, errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const response = await page.goto(website.observation.url, {waitUntil: 'domcontentloaded'})
  assert.ok(response?.ok())
  await page.waitForFunction(() => [...document.images].filter(image => image.complete && image.naturalWidth >= 256).length >= 2 &&
    [...document.querySelectorAll('video')].some(video => video.readyState >= 2 && video.videoWidth >= 256), undefined, {timeout: 60000})
  const media = await page.evaluate(async () => {
    const video = [...document.querySelectorAll('video')].find(item => item.videoWidth >= 256)!
    const before = video.currentTime
    await new Promise(resolve => setTimeout(resolve, 1500))
    return {images: [...document.images].map(image => ({src: image.currentSrc, width: image.naturalWidth, height: image.naturalHeight})),
      video: {src: video.currentSrc, width: video.videoWidth, height: video.videoHeight, before, after: video.currentTime, paused: video.paused}}
  })
  assert.ok(media.video.after !== media.video.before && !media.video.paused, 'Background video must actually advance without evaluator playback intervention')
  await page.setViewportSize({width: 1440, height: 1000})
  await session.evidence.save('site-desktop.png', await page.screenshot({fullPage: true}), 'image/png')
  await page.setViewportSize({width: 390, height: 844})
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
  await session.evidence.save('site-mobile.png', await page.screenshot({fullPage: true}), 'image/png')
  await session.evidence.json('result', {passed: !overflow && errors.length === 0, answered, url: website.observation.url, media, overflow, errors,
    generationCalls: generations.map(call => ({id: call.id, target: call.target, outcome: call.outcome}))})
  assert.equal(overflow, false); assert.deepEqual(errors, [])
}
