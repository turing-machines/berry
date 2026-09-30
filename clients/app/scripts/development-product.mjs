import {_electron, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parseEnv} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {imageInputs} from '../../../scripts/fixtures/vision.ts'

if (process.platform !== 'win32') throw new Error('Run with packaged Windows Node')
const [executable, environmentFile, repetitions = '5', clientPort = '17893', serverPort = '0'] = process.argv.slice(2)
for (const port of [clientPort, serverPort]) assert.ok(/^\d+$/.test(port) && Number(port) <= 65535, 'Invalid evaluation port')
const count = Number(repetitions)
assert.ok(Number.isSafeInteger(count) && count >= 1 && count <= 5)
const key = parseEnv(readFileSync(environmentFile, 'utf8')).OPENROUTER_API_KEY
assert.ok(key, 'Provider credential is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-development-product-'))
console.log(`Product evaluation: ${directory}`)
const goal = 'Build me a calorie tracker where I upload food photos through a web UI and the agent takes care of the diary. Make it a beautiful consumer application. The working chain must connect the web UI, a separate process, and the agent.'
const photoResponse = await fetch('https://upload.wikimedia.org/wikipedia/commons/1/15/Red_Apple.jpg')
assert.equal(photoResponse.status, 200)
const photo = Buffer.from(await photoResponse.arrayBuffer())
assert.ok(photo.length > 10000)
writeFileSync(join(directory, 'photo-source.txt'), 'Red Apple by Abhijit Tembhekar, CC BY 2.0: https://commons.wikimedia.org/wiki/File:Red_Apple.jpg')
const reports = []
const environment = {...process.env}
delete environment.OPENROUTER_API_KEY
// WSL does not implicitly forward arbitrary environment variables to Windows.
// Pass isolated host settings explicitly across that process boundary.
environment.BERRY_SERVER_PORT = serverPort
for (let run = 1; run <= count; run++) {
  const artifacts = join(directory, String(run)), profile = join(artifacts, 'profile')
  mkdirSync(artifacts)
  const workspace = join(profile, 'machine', 'workspace')
  mkdirSync(workspace, {recursive: true})
  writeFileSync(join(workspace, 'sample-food.jpg'), photo)
  let app, page, result = {run, goal, status: 'failed'}
  const errors = [], transport = []
  const connection = () => JSON.parse(readFileSync(join(profile, 'machine/connection.json'), 'utf8'))
  const get = async path => {
    // Observe through brief connection loss just as the client does. Only GET
    // reads are retried; HTTP refusals and invalid JSON remain test failures.
    for (let attempt = 0; ; attempt++) {
      const c = connection()
      try {
        const response = await fetch(c.url + path, {headers: {authorization: `Bearer ${c.token}`}, signal: AbortSignal.timeout(15000)})
        assert.equal(response.status, 200, path)
        return await response.json()
      } catch (error) {
        if (!(error instanceof TypeError || error.name === 'TimeoutError')) throw error
        transport.push({path, attempt, at: Date.now(), error: error.message, cause: error.cause?.code})
        writeFileSync(join(artifacts, 'transport.json'), JSON.stringify(transport, null, 2))
        if (attempt === 2) throw error
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
  }
  const allCalls = async id => {
    let after = 0, calls = []
    do {
      const page = await get(`/executions/${encodeURIComponent(id)}/calls?after=${after}&limit=128`)
      calls.push(...page.calls); after = page.more ? page.cursor : 0
    } while (after)
    return calls
  }
  const launch = async () => {
    app = await _electron.launch({executablePath: executable, args: [`--user-data-dir=${profile}`,
      `--client-port=${clientPort}`], env: environment, timeout: 60000})
    // The evaluator observes Electron guests too. Their dialogs belong to the
    // machine's browser driver, not Playwright's default automatic dismissal.
    app.context().on('dialog', () => {})
    await app.evaluate(({dialog}) => {
      globalThis.nativeDialogCalls = 0
      const show = dialog.showMessageBox
      dialog.showMessageBox = (...args) => {globalThis.nativeDialogCalls++; return show(...args)}
    })
    page = await app.firstWindow()
    page.setDefaultTimeout(30000)
    page.on('pageerror', error => errors.push(error.message))
  }
  try {
    await launch()
    await page.getByRole('textbox', {name: 'OpenRouter API key', exact: true}).fill(key)
    await page.getByRole('button', {name: 'Start machine', exact: true}).click()
    const composer = page.getByRole('textbox', {name: 'Message', exact: true})
    await expect(composer).toBeEditable({timeout: 60000})
    await page.getByRole('button', {name: 'Agents', exact: true}).click()
    await page.getByRole('button', {name: 'Open developer', exact: true}).click()
    await composer.fill(goal + '\nA real food photograph, sample-food.jpg, is available in the workspace for testing the upload.')
    await composer.press('Enter')
    await page.getByRole('button', {name: 'Activity', exact: true}).click()
    const developer = (await get('/instances?limit=128')).items.find(item => item.name === 'developer')
    assert.ok(developer)
    const deadline = Date.now() + 3600000
    let calls = [], work, lastLog = '', live = false
    while (Date.now() < deadline) {
      calls = await allCalls(developer.executionId)
      work = calls.find(call => call.name === 'developer_work')
      const active = calls.filter(call => call.status === 'running')
      live ||= active.some(call => call.progress?.content?.type === 'usage' && call.progress.content.output_tokens > 0)
      const log = `${run}/${count}: ${calls.length} calls; ${active.map(call => call.name).join(' → ')}`
      if (log !== lastLog) {console.log(log); lastLog = log}
      if (work?.outcome) break
      const view = await get('/executions/' + encodeURIComponent(developer.executionId))
      assert.equal(view.outcome, null, JSON.stringify(view.outcome))
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    // A rejected inner review is still part of a user conversation. Let the
    // developer report its result before ending the witness, including failure.
    // Otherwise closing Electron interrupts the final response and resembles a
    // machine crash, losing the user's actual terminal experience.
    await expect.poll(async () => {
      const view = await get('/executions/' + encodeURIComponent(developer.executionId))
      return view.status === 'idle' || view.outcome !== null
    }, {timeout: 180000}).toBe(true)
    calls = await allCalls(developer.executionId)
    writeFileSync(join(artifacts, 'calls.json'), JSON.stringify(calls, null, 2))
    assert.equal(work?.outcome?.status, 'completed', 'Development did not complete: ' + JSON.stringify(work?.outcome ?? null))
    assert.equal(work.outcome.content.done, true, JSON.stringify(work.outcome.content))
    assert.equal(await app.evaluate(() => globalThis.nativeDialogCalls), 0,
      'Builder browser actions must not open a native modal over the user window')
    assert.ok(live, 'The active model must expose live progress')
    await page.getByRole('button', {name: 'Activity', exact: true}).click()
    if (await page.getByRole('button', {name: 'Close activity', exact: true}).count() === 0)
      await page.getByRole('button', {name: 'Activity', exact: true}).click()
    await expect(page.getByText(/Input [\d,]+ · Output [\d,]+ tokens/).first()).toBeVisible()
    await page.screenshot({path: join(artifacts, 'activity.png')})
    const modelCalls = []
    for (const call of calls.filter(call => ['generate', 'classify'].includes(call.name) && call.status === 'completed')) {
      const execution = await get('/executions/' + encodeURIComponent(call.executionId))
      const recorded = execution.calls.find(item => item.id === call.id)
      modelCalls.push({name: call.name, metadata: recorded.outcome?.content?.metadata, usage: recorded.outcome?.content?.usage})
    }
    assert.ok(modelCalls.some(call => call.metadata?.model === 'deepseek/deepseek-v4.1-flash'))
    assert.ok(modelCalls.some(call => call.name === 'classify' && call.metadata?.model?.startsWith('typesafe/jev-1.13')))
    const services = (await get('/resources/services')).items.filter(service => service.status === 'running' && service.observation?.url)
    assert.ok(services.length, 'No usable web interface was produced')
    const service = services.at(-1)
    assert.equal(service.driver, 'process', 'The requested authored process must own the UI')
    assert.ok(service.configuration.recipient, 'Application IO must belong to the service, surviving its builder')
    const open = async () => {
      await page.getByRole('button', {name: 'Resources', exact: true}).click()
      // Hosting does not install an agent. Open the observed running service.
      const card = page.locator('div').filter({has: page.getByRole('button', {name: `Open ${service.name}`, exact: true})})
        .filter({has: page.getByText('running', {exact: true})})
      await card.last().getByRole('button', {name: `Open ${service.name}`, exact: true}).click()
      const frame = page.frameLocator(`iframe[title=${JSON.stringify(service.name)}]`)
      await expect(frame.locator('body')).toBeVisible({timeout: 60000})
      return frame
    }
    const uploads = []
    const upload = async (frame, label) => {
      const started = Date.now(), responses = [], photoRequests = new Set(), photoExecutions = new Set()
      const origin = new URL(service.observation.url).origin
      const request = value => {
        if (new URL(value.url()).origin === origin && value.method() === 'POST' && (value.postDataBuffer()?.length ?? 0) > 1000) photoRequests.add(value)
      }
      const observe = async response => {
        if (new URL(response.url()).origin !== origin) return
        if (response.status() >= 400) errors.push(`Application HTTP ${response.status()}: ${response.url()}`)
        if (!response.headers()['content-type']?.includes('json')) return
        try {
          const value = await response.json(), photo = photoRequests.has(response.request())
          if (photo && value.executionId) photoExecutions.add(value.executionId)
          responses.push({url: response.url(), photo: photo || [...photoExecutions].some(id => decodeURIComponent(response.url()).includes(id)), value})
        } catch {}
      }
      page.on('request', request)
      page.on('response', observe)
      try {
        let file = frame.locator('input[type=file]')
        if (!await file.count()) await frame.getByRole('button', {name: /добав|add|photo|фото|upload|загруз/i}).first().click()
        await expect(file.first()).toBeAttached()
        await file.first().setInputFiles({name: `meal-${run}-${label}.jpg`, mimeType: 'image/jpeg', buffer: photo})
        // Auto-upload or an explicit analysis action are both ordinary UI paths.
        await new Promise(resolve => setTimeout(resolve, 1500))
        const analyze = frame.getByRole('button', {name: /анализ|распозна|оцен|analy|estimate|scan|calculate|добавить.*(дневник|при[её]м)|(?:add|log).*(?:meal|diary|food)|загрузить|upload/i})
        if (!photoRequests.size && await analyze.count() && await analyze.first().isEnabled()) await analyze.first().click()
        await expect.poll(() => responses.some(item => item.photo && /apple|яблок/i.test(JSON.stringify(item.value))
          && /calor|kcal|ккал/i.test(JSON.stringify(item.value))), {timeout: 300000}).toBe(true)
        await expect(frame.locator('body')).toContainText(/apple|яблок/i, {timeout: 300000})
        await expect(frame.locator('body')).toContainText(/ккал|kcal|calor/i)
        const save = frame.getByRole('button', {name: /^(save|confirm|log|сохранить|подтвердить)(\b|\s)|add.*diary|добав.*дневник/i})
        if (await save.count() === 1 && await save.isVisible() && await save.isEnabled()) {
          await save.click()
          await expect(frame.locator('body')).toContainText(/apple|яблок/i)
        }
        writeFileSync(join(artifacts, `ui-${label}.txt`), await frame.locator('body').innerText())
        await page.screenshot({path: join(artifacts, `tracker-${label}.png`)})
        uploads.push({started, ended: Date.now(), label, responses})
      } finally {page.off('response', observe); page.off('request', request)}
    }
    let frame = await open()
    await upload(frame, 'first')
    await page.reload()
    await expect(page.getByRole('button', {name: 'Agents', exact: true})).toBeVisible({timeout: 60000})
    frame = await open()
    await expect(frame.locator('body')).toContainText(/apple|яблок/i, {timeout: 60000})
    await app.close(); app = undefined
    const firstTrace = audit(join(profile, 'machine', 'machine.sqlite'), service.id, uploads)
    const retainedFiles = diaryFiles(workspace)
    assert.ok(firstTrace.writes.length || retainedFiles.length, 'No native or authored-backend diary storage was observed')
    const restarted = Date.now()
    await launch()
    await expect(page.getByRole('button', {name: 'Agents', exact: true})).toBeVisible({timeout: 60000})
    frame = await open()
    await expect(frame.locator('body')).toContainText(/apple|яблок/i, {timeout: 60000})
    await upload(frame, 'after-restart')
    await app.close(); app = undefined
    const trace = audit(join(profile, 'machine', 'machine.sqlite'), service.id, uploads)
    if (firstTrace.writes.length) assert.ok(trace.reads.some(read => read.at >= restarted && JSON.stringify(read.value) === JSON.stringify(firstTrace.writes.at(-1).value)),
      'The restored process must read the exact durable diary from before restart')
    else {
      const finalFiles = diaryFiles(workspace)
      assert.ok(retainedFiles.some(first => {
        const last = finalFiles.find(item => item.path === first.path)
        return Array.isArray(first.value) && Array.isArray(last?.value) && last.value.length > first.value.length
          && first.value.every(entry => last.value.some(value => JSON.stringify(value) === JSON.stringify(entry)))
      }), 'Backend diary files must retain earlier entries and add the post-restart photo')
    }
    writeFileSync(join(artifacts, 'chain.json'), JSON.stringify({service, uploads, trace, retainedFiles}, null, 2))
    assert.deepEqual(errors, [])
    result = {...result, status: 'passed', work: work.outcome.content, modelCalls, liveUsage: live, service: service.name,
      checks: ['user prompt in installed desktop', 'DeepSeek V4.1 Flash creation and independent Jev', 'live and final tokens', 'open hosted application from Resources',
        'real photo upload', 'authored HTTP process → stdio → native agent → actual DeepSeek V4.1 Flash image request',
        'automatic durable diary write and displayed result', 'reload persistence', 'backend restart persistence', 'new photo through restored process']}
    console.log(`PASS ${run}/${count}`)
  } catch (error) {
    result.error = error.message
    result.cause = error.cause?.code
    result.stack = error.stack
    if (page && !page.isClosed()) {
      await page.screenshot({path: join(artifacts, 'failure.png')}).catch(() => {})
      writeFileSync(join(artifacts, 'page.txt'), await page.locator('body').innerText().catch(() => ''))
    }
    throw error
  } finally {
    writeFileSync(join(artifacts, 'report.json'), JSON.stringify(result, null, 2))
    reports.push(result)
    writeFileSync(join(directory, 'report.json'), JSON.stringify({goal, requested: count, consecutive: reports.filter(r => r.status === 'passed').length, reports}, null, 2))
    await app?.close()
  }
}

// Independent audit after orderly close: read accepted facts without reopening
// a Machine, invoking a routine or attaching any missing process for the author.
function audit(path, serviceId, uploads) {
  const db = new DatabaseSync(path, {readOnly: true, allowExtension: false})
  try {
    const events = [], values = new Map()
    for (const row of db.prepare('SELECT record FROM commits ORDER BY sequence').iterate()) {
      const record = JSON.parse(row.record)
      events.push(...record.commit.events)
      for (const [ref, value] of Object.entries(record.values)) values.set(ref, value)
    }
    const prefix = 'input:' + createHash('sha256').update(JSON.stringify(serviceId)).digest('hex').slice(0, 32) + ':'
    const reads = [], writes = [], chains = []
    for (const upload of uploads) {
      const roots = events.filter(event => event.type === 'execution.started' && event.requestId?.startsWith(prefix)
        && event.at >= upload.started && event.at <= upload.ended)
      assert.ok(roots.length, 'No process-origin native invocation was recorded for this UI upload')
      let analyzed = false
      for (const root of roots) {
        const tree = new Set(events.filter(event => event.type === 'execution.started' && event.rootId === root.executionId).map(event => event.executionId))
        tree.add(root.executionId)
        const calls = events.filter(event => event.type === 'execution.stepped' && tree.has(event.executionId)).flatMap(event => event.calls)
        const completed = id => {
          const event = events.find(event => event.type === 'call.completed' && event.callId === id)
          return event && values.get(event.outcome)
        }
        const models = calls.filter(call => call.target?.definition.name === 'generate')
        for (const call of models) {
          const request = values.get(call.args), outcome = completed(call.id)
          const images = imageInputs(request)
          if (!images.length) continue
          assert.equal(outcome?.status, 'completed')
          assert.equal(outcome.content.metadata.model, 'deepseek/deepseek-v4.1-flash')
          const encoded = images.find(image => JSON.stringify(values.get(root.input)).includes(image.raw))?.raw
          assert.ok(encoded && Buffer.from(encoded, 'base64').length > 1000, 'Native input must contain actual photo bytes')
          analyzed = true
          const persisted = calls.filter(call => call.target?.definition.name === 'set_state' && completed(call.id)?.status === 'completed')
          for (const saved of persisted) writes.push({id:saved.id, value:completed(saved.id).content.value})
          chains.push({label:upload.label, execution:root.executionId, requestId:root.requestId, imageBytes:Buffer.from(encoded,'base64').length,
            model:outcome.content.metadata.model, usage:outcome.content.usage, calls:calls.map(item => ({id:item.id,name:item.target?.definition.name,status:completed(item.id)?.status}))})
        }
      }
      assert.ok(analyzed, 'No real vision inference in the requested UI → process → agent chain')
    }
    for (const event of events.filter(event => event.type === 'execution.stepped')) for (const call of event.calls) {
      if (call.target?.definition.name !== 'get_state') continue
      const result = events.find(value => value.type === 'call.completed' && value.callId === call.id)
      const outcome = result && values.get(result.outcome)
      if (outcome?.status === 'completed') reads.push({at:result.at,value:outcome.content.value})
    }
    return {chains, reads, writes}
  } finally {db.close()}
}

function diaryFiles(root) {
  return readdirSync(root, {withFileTypes:true}).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.isSymbolicLink()) return []
    const path = join(root,entry.name)
    if (entry.isDirectory()) return diaryFiles(path)
    if (!entry.name.endsWith('.json')) return []
    const text = readFileSync(path,'utf8')
    if (!/apple|яблок/i.test(text) || !/calor|kcal|ккал/i.test(text)) return []
    try {return [{path,value:JSON.parse(text)}]} catch {return []}
  })
}
