import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import type OpenAI from 'openai'
import {Evidence, EvidenceReader, replace} from '../evals/evidence.ts'
import {Steps, readSteps} from '../evals/steps.ts'
import {uxGrader} from '../evals/graders/ux.ts'
import {serveDashboard} from '../evals/dashboard/server.ts'

const screen = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
const view = async () => ({screenshot: screen, aria: '- button "Send"', url: 'http://127.0.0.1:5000/', viewport: {width: 1180, height: 900}})
const step = (index: number, name: string, durationMs = 300) => ({index, name, started: Date.parse('2026-10-15T10:00:00Z') + index, durationMs, status: 'done', errors: []})

test('a journey step records its screen, duration and platform errors, and keeps the action outcome', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-steps-'))
  try {
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000), diagnostics: unknown[] = []
    let views = 0
    const steps = new Steps(evidence, async () => {if (++views === 3) throw new Error('The window is hidden'); return view()}, () => diagnostics)
    assert.equal(await steps.run('Send the question', async () => {
      diagnostics.push({type: 'warning', message: 'Developer noise'}, {type: 'pageerror', message: 'Renderer failed'})
      return 7
    }), 7)
    await assert.rejects(steps.run('Open the answer', async () => {throw new Error('Expected heading is missing')}), /Expected heading is missing/)
    await steps.run('Close the viewer', async () => {})
    await assert.rejects(steps.run('Send the question', async () => {}), /unique name/)
    await evidence.seal()
    const reader = await EvidenceReader.open(join(directory, 'evidence')), recorded = await readSteps(reader)
    assert.deepEqual(recorded.map(item => [item.index, item.name, item.status]), [[1, 'Send the question', 'done'], [2, 'Open the answer', 'failed'], [3, 'Close the viewer', 'done']])
    assert.deepEqual(recorded[0]!.errors, [{type: 'pageerror', message: 'Renderer failed'}])
    assert.equal(recorded[0]!.screenshot, 'steps/001/screenshot.png')
    assert.equal(Buffer.from(await reader.bytes(recorded[0]!.aria!)).toString(), '- button "Send"')
    assert.equal(recorded[1]!.error, 'Expected heading is missing')
    assert.equal(recorded[2]!.screenshot, undefined)
    assert.equal(recorded[2]!.capture, 'The window is hidden')
    // A failed observation stays in the step record; it is not a gap of the trial.
    assert.deepEqual(reader.index.gaps, [])
  } finally {await rm(directory, {recursive: true, force: true})}
})

test('the model review returns step-referenced hypotheses and needs a credential to run', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ux-'))
  const saved = process.env.OPENROUTER_API_KEY
  try {
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use of the desktop client'})
    for (const [index, name] of [[1, 'Open home'], [2, 'Send the question']] as const) {
      await evidence.save(`desktop/steps/00${index}/screenshot.png`, screen, 'image/png')
      await evidence.text(`desktop/steps/00${index}/aria`, '- textbox "Message"')
      await evidence.json(`desktop/steps/00${index}/step`, step(index, name, index * 1500))
    }
    await evidence.seal()
    const reader = await EvidenceReader.open(join(directory, 'evidence'))
    const bodies: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming[] = []
    const answer = (value: unknown) => ({choices: [{message: {role: 'assistant', content: JSON.stringify(value)}}],
      usage: {prompt_tokens: 100, completion_tokens: 10}}) as unknown as OpenAI.Chat.Completions.ChatCompletion
    const grader = uxGrader({model: 'judge-model', request: async body => {
      bodies.push(body)
      // The grouping pass names both reports of one problem; report 2 stays alone.
      if (body.response_format?.type === 'json_schema' && body.response_format.json_schema.name === 'groups')
        return answer({groups: [{ids: [0, 1], summary: 'The header shows an internal instance identifier.'}, {ids: [7], summary: 'Out of range'}]})
      const second = JSON.stringify(body.messages[1]).includes('This step: 2.')
      return answer({findings: [{category: 'technical', summary: second ? 'The identifier is still in the header.' : 'The header shows an identifier.'},
        ...(second ? [{category: 'visual', summary: 'The Send button overlaps the field.'}, {category: 'unlisted', summary: 'Ignored'}] : [])]})
    }})
    const grade = await grader.assess(reader, AbortSignal.timeout(5000))
    assert.equal(grade.status, 'inconclusive')
    assert.deepEqual(grade.findings, [
      {summary: 'Technical detail shown: The header shows an internal instance identifier.', layer: 'client', confidence: 'hypothesis',
        evidence: ['desktop/steps/001/step', 'desktop/steps/001/screenshot.png', 'desktop/steps/002/step', 'desktop/steps/002/screenshot.png']},
      {summary: 'Visual defect: The Send button overlaps the field.', layer: 'client', confidence: 'hypothesis',
        evidence: ['desktop/steps/002/step', 'desktop/steps/002/screenshot.png']}])
    assert.deepEqual(grade.metrics, {steps: 2, reports: 3, findings: 2, inputTokens: 300, outputTokens: 30})
    const second = bodies.find(body => JSON.stringify(body).includes('This step: 2.'))!
    assert.equal(second.model, 'judge-model')
    assert.equal((second.messages[1]!.content as OpenAI.Chat.Completions.ChatCompletionContentPart[]).filter(part => part.type === 'image_url').length, 2, 'The previous and current screens')
    delete process.env.OPENROUTER_API_KEY
    const missing = await uxGrader().assess(reader, AbortSignal.timeout(5000))
    assert.equal(missing.status, 'inconclusive')
    assert.match(missing.explanation, /OPENROUTER_API_KEY/)
  } finally {
    if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved
    await rm(directory, {recursive: true, force: true})
  }
})

test('an evidence replace waits a bounded time for a reader to release the file', async () => {
  const refused = (code: string) => Object.assign(new Error(code), {code})
  let attempts = 0
  const waits: number[] = [], wait = async (milliseconds: number) => {waits.push(milliseconds)}
  await replace('from', 'to', async () => {if (++attempts < 3) throw refused('EPERM')}, wait)
  assert.equal(attempts, 3)
  assert.deepEqual(waits, [5, 10])
  await assert.rejects(replace('from', 'to', async () => {throw refused('ENOENT')}, wait), /ENOENT/)
  waits.length = 0
  await assert.rejects(replace('from', 'to', async () => {throw refused('EBUSY')}, wait), /EBUSY/)
  assert.equal(waits.reduce((sum, value) => sum + value, 0), 1275, 'The bound is about 1.3 seconds')
})

const call = (url: string, options: {method?: string; host?: string; type?: string; body?: unknown} = {}) => new Promise<{status: number; body: Buffer}>((resolve, reject) => {
  const target = new URL(url)
  const outgoing = request(target, {method: options.method ?? 'GET', headers: {...(options.host ? {host: options.host} : {}), ...(options.type ? {'content-type': options.type} : {})}}, response => {
    const chunks: Buffer[] = []
    response.on('data', chunk => chunks.push(chunk)).on('end', () => resolve({status: response.statusCode!, body: Buffer.concat(chunks)}))
  })
  outgoing.on('error', reject)
  outgoing.end(options.body === undefined ? undefined : JSON.stringify(options.body))
})

test('the review page shows finished and live steps with findings, the previous screen and comments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-'))
  try {
    const scenario = 'evals/scenarios/client-ux.ts'
    const finished = join(root, 'run-1', 'trials', '001')
    await mkdir(finished, {recursive: true})
    await writeFile(join(root, 'run-1', 'experiment.json'), JSON.stringify({started: '2026-01-01T10:00:00.000Z', status: 'pass'}))
    await writeFile(join(finished, 'manifest.json'), JSON.stringify({scenario, started: '2026-01-01T10:00:01.000Z'}))
    await writeFile(join(finished, 'report.json'), JSON.stringify({status: 'pass'}))
    const evidence = new Evidence(join(finished, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    await evidence.save('desktop/steps/001/screenshot.png', screen, 'image/png')
    await evidence.json('desktop/steps/001/step', step(1, 'Open home'))
    await evidence.seal()
    await mkdir(join(finished, 'assessments'))
    await writeFile(join(finished, 'assessments', 'a.json'), JSON.stringify({at: '2026-01-01T10:05:00.000Z', status: 'pass', grades: [
      {id: 'ux', version: '1', required: false, status: 'inconclusive', explanation: 'Reviewed', evidence: ['desktop/steps/001/step'], metrics: {steps: 1},
        findings: [{summary: 'Visual defect: The send button overlaps the field.', layer: 'client', confidence: 'hypothesis', evidence: ['desktop/steps/001/step']}]}]}))
    // A running desktop trial is read from its native session evidence.
    const running = join(root, 'run-2', 'trials', '001'), native = join(root, 'native')
    await mkdir(running, {recursive: true})
    await writeFile(join(root, 'run-2', 'experiment.json'), JSON.stringify({started: '2026-01-01T11:00:00.000Z', status: 'running'}))
    await writeFile(join(running, 'manifest.json'), JSON.stringify({scenario, started: '2026-01-01T11:00:01.000Z'}))
    const progress = new Evidence(join(running, 'evidence'), 1_000_000)
    await progress.json('scenario', {description: 'First use'})
    await progress.json('desktop/location', {directory: native})
    await writeFile(join(running, 'lifecycle.jsonl'), JSON.stringify({phase: 'running'}) + '\n')
    const session = new Evidence(join(native, 'evidence'), 1_000_000)
    await new Steps(session, view, () => []).run('Open home', async () => {})
    // A run that is still preparing its desktop has no start or trials yet.
    await mkdir(join(root, 'run-3'))
    await writeFile(join(root, 'run-3', 'experiment.json'), JSON.stringify({status: 'preparing-desktop'}))

    const dashboard = await serveDashboard(root, 0)
    try {
      const runs = JSON.parse((await call(dashboard.url + 'api/runs')).body.toString())
      assert.deepEqual(runs.map((run: {id: string; status: string; trials: {status: string}[]}) => [run.id, run.status, run.trials[0]?.status]),
        [['run-3', 'preparing-desktop', undefined], ['run-2', 'running', 'running'], ['run-1', 'pass', 'pass']])
      const old = JSON.parse((await call(dashboard.url + 'api/trial?run=run-1&trial=001')).body.toString())
      assert.equal(old.live, false)
      assert.deepEqual(old.findings, [{grader: 'ux', summary: 'Visual defect: The send button overlaps the field.', step: 'Open home', also: []}])
      assert.deepEqual([...(await call(dashboard.url + old.steps[0].screenshot.slice(1))).body], [...screen])
      const live = JSON.parse((await call(dashboard.url + 'api/trial?run=run-2&trial=001')).body.toString())
      assert.equal(live.live, true)
      assert.equal(live.description, 'First use')
      assert.deepEqual(live.steps[0].previous, {run: 'run-1', trial: '001', screenshot: old.steps[0].screenshot})
      assert.equal(old.steps[0].previous, null)
      assert.deepEqual([...(await call(dashboard.url + live.steps[0].screenshot.slice(1))).body], [...screen])
      // While the trial collects, the native replica is moved and removed: the page leaves it alone.
      await writeFile(join(running, 'lifecycle.jsonl'), JSON.stringify({phase: 'running'}) + '\n' + JSON.stringify({phase: 'collecting'}) + '\n')
      const collecting = JSON.parse((await call(dashboard.url + 'api/trial?run=run-2&trial=001')).body.toString())
      assert.deepEqual([collecting.live, collecting.steps.length, collecting.phase], [false, 0, 'collecting'])
      // A screen already shown from the native session stays reachable once collected.
      await progress.save('desktop/steps/001/screenshot.png', screen, 'image/png')
      assert.deepEqual([...(await call(dashboard.url + live.steps[0].screenshot.slice(1))).body], [...screen])

      const json = 'application/json'
      const [comment] = JSON.parse((await call(dashboard.url + 'api/comments', {method: 'POST', type: json,
        body: {author: 'user', scenario, step: 'Open home', run: 'run-1', trial: '001', text: 'The welcome text is too long.'}})).body.toString())
      assert.equal(comment.status, 'open')
      await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'agent', ref: comment.id, text: 'Shortened in the next build.'}})
      await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', ref: comment.id, status: 'resolved'}})
      const [folded] = JSON.parse((await call(dashboard.url + 'api/comments')).body.toString())
      assert.equal(folded.status, 'resolved')
      assert.deepEqual(folded.replies.map((reply: {author: string; text: string}) => [reply.author, reply.text]), [['agent', 'Shortened in the next build.']])

      // Marked areas keep the screen they were drawn on.
      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2])
      const marked = JSON.parse((await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', scenario, step: 'Open home', run: 'run-1', trial: '001',
        text: 'These two buttons look different.', regions: [{x: 0.1, y: 0.2, width: 0.3, height: 0.1}, {x: 0.5, y: 0.2, width: 0.2, height: 0.1}],
        image: 'data:image/png;base64,' + png.toString('base64')}})).body.toString()).find((item: {regions?: unknown}) => item.regions)
      assert.deepEqual(marked.regions, [{x: 0.1, y: 0.2, width: 0.3, height: 0.1}, {x: 0.5, y: 0.2, width: 0.2, height: 0.1}])
      assert.deepEqual([...(await call(dashboard.url + 'api/mark?id=' + marked.id)).body], [...png])
      for (const invalid of [{regions: [{x: 0.9, y: 0, width: 0.3, height: 0.1}]}, {regions: []}, {image: 'data:image/png;base64,' + png.toString('base64')},
        {regions: [{x: 0, y: 0, width: 0.1, height: 0.1}], image: 'data:image/png;base64,AAAA'}])
        assert.equal((await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', scenario, step: 'Open home', text: 'Invalid', ...invalid}})).status, 400)
      assert.equal((await call(dashboard.url + 'api/comments', {method: 'POST', type: 'text/plain', body: {author: 'user'}})).status, 415)
      assert.equal((await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', ref: 'unknown', status: 'resolved'}})).status, 400)
      assert.equal((await call(dashboard.url + 'api/runs', {host: 'attacker.example'})).status, 403)
      assert.equal((await call(dashboard.url + 'api/trial?run=..&trial=001')).status, 400)
      assert.equal((await call(dashboard.url + 'api/evidence?run=run-1&trial=001&name=manifest.json')).status, 400)
    } finally {await dashboard.close()}
  } finally {await rm(root, {recursive: true, force: true})}
})

test('a new run opens the review page unless a page already follows the runs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-open-'))
  const opened: string[] = []
  const dashboard = await serveDashboard(root, 0, {open: url => opened.push(url), scanMs: 20})
  const start = async (id: string) => {
    await mkdir(join(root, id))
    await writeFile(join(root, id, 'experiment.json'), JSON.stringify({status: 'preparing-desktop'}))
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  try {
    await start('run-1')
    assert.deepEqual(opened, [dashboard.url])
    await call(dashboard.url + 'api/runs')
    await start('run-2')
    assert.equal(opened.length, 1, 'A polling page follows the new run itself')
  } finally {
    await dashboard.close()
    await rm(root, {recursive: true, force: true})
  }
})

test('handoffs go to one Claude Code session that each handoff resumes, with the model review first and automatic handoffs of finished runs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-handoff-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const scenario = 'evals/scenarios/client-ux.ts', saved = process.env.ANTHROPIC_API_KEY
  const assessed = async (run: string, findings: readonly string[]) => writeFile(join(root, run, 'trials', '001', 'assessments', randomUUID() + '.json'), JSON.stringify({
    at: new Date().toISOString(), status: 'pass', grades: [{id: 'ux', version: '2', required: false, status: findings.length ? 'inconclusive' : 'pass', explanation: 'Reviewed',
      evidence: ['desktop/steps/001/step'], metrics: {steps: 1}, findings: findings.map(summary => ({summary, layer: 'client', confidence: 'hypothesis', evidence: ['desktop/steps/001/step']}))}]}))
  const trial = async (run: string, started: string) => {
    const directory = join(root, run, 'trials', '001')
    await mkdir(join(directory, 'assessments'), {recursive: true})
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started, status: 'pass'}))
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({scenario, started}))
    await writeFile(join(directory, 'report.json'), JSON.stringify({status: 'pass'}))
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    await evidence.save('desktop/steps/001/screenshot.png', screen, 'image/png')
    await evidence.json('desktop/steps/001/step', step(1, 'Open home'))
    await evidence.seal()
  }
  const started: {command: string; args: readonly string[]; cwd: string; output: string; key: string | undefined; pid: number}[] = [], running = new Set<number>()
  let pid = 100, open: readonly string[] = []
  const dashboard = await serveDashboard(root, 0, {open: () => {}, scanMs: 20, repository, iterations: {
    start: (command, args, options) => {started.push({command, args, cwd: options.cwd, output: options.output, key: options.environment.ANTHROPIC_API_KEY, pid: ++pid}); running.add(pid); return pid},
    alive: id => running.has(id), sessions: async () => open}})
  const until = async (done: () => Promise<boolean>) => {for (let i = 0; i < 200 && !await done(); i++) await new Promise(resolve => setTimeout(resolve, 20))}
  type Handoff = {mode: string; status: string; trials: {run: string}[]; report?: string; session?: string; summary?: string; costUSD?: number; activity?: string}
  const handoffs = async () => (JSON.parse((await call(dashboard.url + 'api/handoffs')).body.toString()) as Handoff[])
  const json = 'application/json', send = (body: unknown) => call(dashboard.url + 'api/handoffs', {method: 'POST', type: json, body})
  const finish = async (session: (typeof started)[number], result: string) => {
    await writeFile(session.output, [{type: 'assistant', message: {content: [{type: 'text', text: 'Done.'}]}}, {type: 'result', is_error: false, result, total_cost_usd: 1.5}]
      .map(event => JSON.stringify(event)).join('\n') + '\n')
    running.delete(session.pid)
  }
  try {
    process.env.ANTHROPIC_API_KEY = 'evaluation-key'
    await mkdir(join(repository, 'evals/suites'), {recursive: true})
    await writeFile(join(repository, 'evals/suites/client.json'), JSON.stringify({cases: [{scenario}]}))
    await trial('run-1', '2026-01-01T10:00:00.000Z')
    await assessed('run-1', [])
    assert.equal((await send({trials: [{run: 'run-1', trial: '001'}]})).status, 200)
    assert.deepEqual((await handoffs()).map(item => item.status), ['empty'], 'Nothing open: no session')

    // The first handoff starts the Berry UX session with the Claude Code login.
    await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', scenario, step: 'Open home', run: 'run-1', trial: '001', text: 'The welcome text is too long.',
      regions: [{x: 0.1, y: 0.2, width: 0.3, height: 0.1}], image: 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')}})
    await send({trials: [{run: 'run-1', trial: '001'}]})
    const review = (await handoffs())[1]!
    assert.equal(review.status, 'working')
    const first = started.at(-1)!, session = JSON.parse((await call(dashboard.url + 'api/settings')).body.toString()).session
    assert.deepEqual([first.command, first.cwd, first.key], ['claude', repository, undefined])
    assert.deepEqual(first.args.slice(0, 7), ['-p', '--permission-mode', 'auto', '--session-id', session, '-n', 'Berry UX'])
    const report = await readFile(review.report!, 'utf8')
    assert.match(report, /## Step 1\. Open home/)
    assert.match(report, /\(reviewer\): The welcome text is too long\./)
    assert.match(report, /Marked areas on the screen of run run-1 \(left, top, width, height of the screen\): 1\) 10%, 20%, 30%, 10%/)
    assert.match(report, new RegExp(`Marked screen: ${join(root, 'marks')}/[0-9a-f-]{36}\\.png`))
    assert.match(report, /npm run eval -- suite evals\/suites\/client\.json --cases evals\/scenarios\/client-ux\.ts/)
    assert.deepEqual([...await readFile(report.match(/Screen after the step: (\S+)/)![1]!)], [...screen])
    // The page shows what the session does right now.
    await writeFile(first.output, JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Bash', input: {command: 'npm run desktop:build -- win32 x64'}}]}}) + '\n')
    assert.equal((await handoffs())[1]!.activity, 'Bash: npm run desktop:build -- win32 x64')
    await finish(first, 'Shortened the welcome text.')
    await until(async () => (await handoffs())[1]!.status === 'done')
    assert.deepEqual([(await handoffs())[1]!.summary, (await handoffs())[1]!.costUSD], ['Shortened the welcome text.', 1.5])

    // Send all takes the newest finished trial of every scenario; a run without a model review gets one first.
    await trial('run-2', '2026-01-02T10:00:00.000Z')
    await send({all: true})
    let batch = (await handoffs())[2]!
    assert.deepEqual([batch.status, batch.trials.map(item => item.run)], ['assessing', ['run-2']])
    const assess = started.at(-1)!
    assert.deepEqual([assess.command, assess.args.slice(-2)], [process.execPath, ['assess', join(root, 'run-2', 'trials', '001')]])
    await assessed('run-2', ['Technical detail shown: the header shows an identifier.'])
    open = [session]
    running.delete(assess.pid)
    await until(async () => (await handoffs())[2]!.status === 'queued')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal((await handoffs())[2]!.status, 'queued', 'A session open in a terminal is not resumed')
    open = []
    await until(async () => (await handoffs())[2]!.status === 'working')
    batch = (await handoffs())[2]!
    assert.deepEqual(started.at(-1)!.args.slice(0, 5), ['-p', '--permission-mode', 'auto', '--resume', session], 'The same session continues')
    assert.match(await readFile(batch.report!, 'utf8'), /\(model finding\): Technical detail shown: the header shows an identifier\./)
    const comments = JSON.parse((await call(dashboard.url + 'api/comments')).body.toString()) as {author: string; origin?: string; text: string}[]
    assert.ok(comments.some(comment => comment.author === 'agent' && comment.origin === 'model' && comment.text.startsWith('Technical detail shown')))
    await finish(started.at(-1)!, 'Removed the identifier.')
    await until(async () => (await handoffs())[2]!.status === 'done')

    // Automatic mode hands off each newly finished run.
    const settings = JSON.parse((await call(dashboard.url + 'api/settings', {method: 'POST', type: json, body: {auto: true}})).body.toString())
    assert.deepEqual([settings.auto, settings.remaining], [true, 3])
    await trial('run-3', new Date(Date.now() + 1000).toISOString())
    await assessed('run-3', ['Visual defect: the send button overlaps the field.'])
    await until(async () => (await handoffs()).some(item => item.mode === 'auto' && item.status === 'working'))
    assert.deepEqual((await handoffs()).find(item => item.mode === 'auto')!.trials.map(item => item.run), ['run-3'])
    assert.equal(JSON.parse((await call(dashboard.url + 'api/settings')).body.toString()).remaining, 2)
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = saved
    await dashboard.close()
    await rm(root, {recursive: true, force: true}); await rm(repository, {recursive: true, force: true})
  }
})
