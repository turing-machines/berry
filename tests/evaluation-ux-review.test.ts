import {test} from 'node:test'
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {execFile, execFileSync} from 'node:child_process'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {basename, dirname, join} from 'node:path'
import type OpenAI from 'openai'
import {Evidence, EvidenceReader, replace} from '../evals/evidence.ts'
import {Steps, readSections, readStarted, readSteps, sectionComment} from '../evals/steps.ts'
import {uxGrader, uxVersion} from '../evals/graders/ux.ts'
import {Dashboard, serveDashboard} from '../evals/dashboard/server.ts'
import {Scenarios} from '../evals/dashboard/scenarios.ts'
import {snapshot} from '../evals/snapshot.ts'
import {pageCommand, refusal} from '../evals/dashboard/guard.ts'
import {logRetention} from '../adapters/log/node.ts'
import {guarded} from '../evals/dashboard/iteration.ts'

const screen = new Uint8Array([137, 80, 78, 71, 1, 2, 3])
const view = async () => ({screenshot: screen, aria: '- button "Send"', url: 'http://127.0.0.1:5000/', viewport: {width: 1180, height: 900}})
// Triage answers from a model; tests that do not exercise it find no matches.
const untriaged = async () => ({choices: [{message: {content: '{"matches":[]}'}}]}) as unknown as OpenAI.Chat.Completions.ChatCompletion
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
    // A step in progress is visible before its record.
    let finish = () => {}
    const closing = steps.run('Close the viewer', () => new Promise<void>(resolve => {finish = resolve}))
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.deepEqual(await readStarted(await EvidenceReader.open(join(directory, 'evidence'))).then(item => item && [item.index, item.name]), [3, 'Close the viewer'])
    finish(); await closing
    assert.equal(await readStarted(await EvidenceReader.open(join(directory, 'evidence'))), undefined)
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

test('a journey section contains its failure, starts from the starting screen and fails the journey when it ends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-sections-'))
  try {
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000), cancellation = new AbortController()
    const steps = new Steps(evidence, view, () => [], cancellation.signal), starts: number[] = []
    let ran = 0
    const section = steps.sections(async () => {starts.push(ran); if (starts.length === 3) throw new Error('The home button is missing')})
    assert.equal(await section('Ask', () => steps.run('Open home', async () => {ran++})), true)
    assert.equal(await section('Install', async () => {
      await steps.run('Choose a file', async () => {ran++})
      await steps.run('Install', async () => {throw new Error('Install is disabled')})
      await steps.run('Never reached', async () => {})
    }), false)
    assert.equal(await section('Read', async () => {await steps.run('Open history', async () => {ran++}); assert.fail('Rows are not virtualized')}), false)
    assert.equal(await section('Draw', async () => {ran++}), false, 'A section that cannot reach the starting screen does not run')
    assert.equal(await section('Attach', () => steps.run('Attach files', async () => {ran++})), true)
    assert.deepEqual([starts, ran], [[1, 2, 3, 3], 4], 'Every section but the first starts from the starting screen, whatever the one before it did')
    await assert.rejects(section('Attach', async () => {}), /unique name/)
    assert.throws(() => steps.throwIfFailed(), /3 of 5 journey sections failed: Install \(step 3: Install is disabled\); Read \(Rows are not virtualized\); Draw \(Could not return to the starting screen: The home button is missing\)/)
    // Cancellation still ends the journey.
    cancellation.abort()
    await assert.rejects(section('Cancelled', async () => {throw new Error('Target closed')}), /Target closed/)
    await evidence.seal()
    const reader = await EvidenceReader.open(join(directory, 'evidence')), sections = await readSections(reader)
    assert.deepEqual(sections.map(item => [item.index, item.name, item.status, item.steps, item.step ?? null]), [[1, 'Ask', 'passed', [1], null],
      [2, 'Install', 'failed', [2, 3], 3], [3, 'Read', 'failed', [4], null], [4, 'Draw', 'failed', [], null], [5, 'Attach', 'passed', [5], null], [6, 'Cancelled', 'failed', [], null]])
    assert.deepEqual((await readSteps(reader)).map(item => [item.name, item.section]),
      [['Open home', 'Ask'], ['Choose a file', 'Install'], ['Install', 'Install'], ['Open history', 'Read'], ['Attach files', 'Attach']])
    // A failure outside a step keeps the screen at that moment; a failed step already has its own.
    assert.deepEqual(sections.map(item => item.screenshot ?? null), [null, null, 'sections/03/screenshot.png', 'sections/04/screenshot.png', null, 'sections/06/screenshot.png'])
  } finally {await rm(directory, {recursive: true, force: true})}
})

test('the model reviewer sees the journey sections and does not take the return to the starting screen for a user action', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ux-sections-'))
  try {
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use of the desktop client'})
    for (const [index, name, section] of [[1, 'Open home', 'Ask'], [2, 'Open history', 'Read']] as const) {
      await evidence.save(`desktop/steps/00${index}/screenshot.png`, screen, 'image/png')
      await evidence.json(`desktop/steps/00${index}/step`, {...step(index, name), section})
      await evidence.json(`desktop/sections/0${index}/section`, {index, name: section, started: 0, durationMs: 300, status: index === 1 ? 'passed' : 'failed', steps: [index], error: 'Missing', step: index})
    }
    await evidence.seal()
    const bodies: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming[] = []
    await uxGrader({request: async body => {
      bodies.push(body)
      return {choices: [{message: {role: 'assistant', content: JSON.stringify({findings: [], groups: []})}}], usage: {prompt_tokens: 1, completion_tokens: 1}}as unknown as OpenAI.Chat.Completions.ChatCompletion
    }}).assess(await EvidenceReader.open(join(directory, 'evidence')), AbortSignal.timeout(5000))
    const text = (body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming) => JSON.stringify(body.messages[1])
    const second = bodies.find(body => text(body).includes('This step: 2. Open history (section Read)'))!
    for (const body of [second, bodies.find(body => body.response_format?.type === 'json_schema' && body.response_format.json_schema.name === 'flow')!]) {
      assert.match(text(body), /returns the application to its starting screen; that change is not a user action/)
      assert.match(text(body), /Section 1\. Ask \(passed\):\\n  1\. Open home[^\\]*\\nSection 2\. Read \(failed\):\\n  2\. Open history/)
    }
    assert.equal((second.messages[1]!.content as OpenAI.Chat.Completions.ChatCompletionContentPart[]).filter(part => part.type === 'image_url').length, 1,
      'The screen before a section is not the screen before its first step')
  } finally {await rm(directory, {recursive: true, force: true})}
})

test('the model reviews each screen and the whole flow for consumers, returns step-referenced hypotheses and needs a credential', async () => {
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
      const name = body.response_format?.type === 'json_schema' ? body.response_format.json_schema.name : ''
      // The grouping pass names both reports of one problem; the others stay alone.
      if (name === 'groups') return answer({groups: [{ids: [0, 1], summary: 'The header shows an internal instance identifier.'}, {ids: [7], summary: 'Out of range'}]})
      if (name === 'flow') return answer({findings: [{category: 'friction', summary: 'Asking and sending take two steps; Apple designers would send on choosing.', steps: [1, 2]},
        {category: 'friction', summary: 'Ignored without steps.', steps: [9]}]})
      const second = JSON.stringify(body.messages[1]).includes('This step: 2.')
      return answer({findings: [{category: 'technical', summary: second ? 'The identifier is still in the header.' : 'The header shows an identifier.'},
        ...(second ? [{category: 'visual', summary: 'The Send button overlaps the field.'}, {category: 'unlisted', summary: 'Ignored'}] : [])]})
    }})
    const grade = await grader.assess(reader, AbortSignal.timeout(5000))
    const second = bodies.find(body => JSON.stringify(body.messages[1]).includes('This step: 2.'))!
    assert.equal(grade.status, 'inconclusive')
    const both = ['desktop/steps/001/step', 'desktop/steps/001/screenshot.png', 'desktop/steps/002/step', 'desktop/steps/002/screenshot.png']
    assert.deepEqual(grade.findings, [
      {summary: 'Technical detail shown: The header shows an internal instance identifier.', layer: 'client', confidence: 'hypothesis', evidence: both},
      {summary: 'Friction: Asking and sending take two steps; Apple designers would send on choosing.', layer: 'client', confidence: 'hypothesis', evidence: both},
      {summary: 'Visual defect: The Send button overlaps the field.', layer: 'client', confidence: 'hypothesis',
        evidence: ['desktop/steps/002/step', 'desktop/steps/002/screenshot.png']}])
    assert.deepEqual(grade.metrics, {steps: 2, reports: 4, findings: 3, inputTokens: 400, outputTokens: 40})
    // Both reviews take the consumer view and the Apple design standard; the flow review sees every screen in order.
    const flow = bodies.find(body => body.response_format?.type === 'json_schema' && body.response_format.json_schema.name === 'flow')!
    for (const body of [flow, second]) assert.match(String(body.messages[0]!.content), /world's best Apple designers[\s\S]*mainstream, non-technical people/)
    assert.equal((flow.messages[1]!.content as OpenAI.Chat.Completions.ChatCompletionContentPart[]).filter(part => part.type === 'image_url').length, 2)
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
    const recorder = new Steps(session, view, () => [])
    await recorder.sections(async () => {})('Home', () => recorder.run('Open home', async () => {}))
    // A run that is still preparing its desktop has no start or trials yet.
    await mkdir(join(root, 'run-3'))
    await writeFile(join(root, 'run-3', 'experiment.json'), JSON.stringify({status: 'preparing-desktop'}))
    // A run whose owner is gone was interrupted, whatever it last recorded.
    await mkdir(join(root, 'run-0'))
    await writeFile(join(root, 'run-0', 'experiment.json'), JSON.stringify({status: 'preparing-desktop', started: '2026-01-01T09:00:00.000Z',
      owner: {pid: 2147483646, boot: 'gone', start: '1'}}))

    const dashboard = await serveDashboard(root, 0, {triage: {request: untriaged}})
    try {
      const runs = JSON.parse((await call(dashboard.url + 'api/runs')).body.toString())
      assert.deepEqual(runs.map((run: {id: string; status: string; active: boolean; trials: {status: string}[]}) => [run.id, run.status, run.active, run.trials[0]?.status]),
        [['run-3', 'preparing-desktop', true, undefined], ['run-2', 'running', true, 'running'], ['run-1', 'pass', false, 'pass'], ['run-0', 'interrupted', false, undefined]])
      const old = JSON.parse((await call(dashboard.url + 'api/trial?run=run-1&trial=001')).body.toString())
      assert.equal(old.live, false)
      assert.deepEqual(old.findings, [{grader: 'ux', summary: 'Visual defect: The send button overlaps the field.', step: 'Open home', steps: [1], also: [], task: null, rejected: null}])
      assert.deepEqual([...(await call(dashboard.url + old.steps[0].screenshot.slice(1))).body], [...screen])
      assert.deepEqual(JSON.parse((await call(dashboard.url + 'api/evidence?run=run-1&trial=001&name=scenario')).body.toString()), {description: 'First use'})
      const live = JSON.parse((await call(dashboard.url + 'api/trial?run=run-2&trial=001')).body.toString())
      assert.equal(live.live, true)
      assert.deepEqual([live.steps[0].section, live.sections.map((item: {name: string; status: string}) => [item.name, item.status])], ['Home', [['Home', 'passed']]])
      assert.deepEqual([old.steps[0].section, old.sections], [null, []])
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
      // An agent's reply says whether it fixed the item or is blocked; only an agent reply has a resolution.
      for (const invalid of [{author: 'agent'}, {author: 'agent', resolution: 'explained'}, {author: 'user', resolution: 'fixed'}])
        assert.equal((await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {ref: comment.id, text: 'Shortened in the next build.', ...invalid}})).status, 400)
      await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'agent', ref: comment.id, resolution: 'fixed', text: 'Shortened in the next build.'}})
      await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', ref: comment.id, status: 'resolved'}})
      const [folded] = JSON.parse((await call(dashboard.url + 'api/comments')).body.toString())
      assert.equal(folded.status, 'resolved')
      assert.deepEqual(folded.replies, [{at: folded.replies[0].at, author: 'agent', text: 'Shortened in the next build.', resolution: 'fixed'}])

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
      // A comment is deleted with its marked screen.
      assert.equal((await call(dashboard.url + 'api/comments?id=' + marked.id, {method: 'DELETE'})).status, 200)
      assert.equal((await call(dashboard.url + 'api/mark?id=' + marked.id)).status, 400)
      assert.ok(!(JSON.parse((await call(dashboard.url + 'api/comments')).body.toString()) as {id: string}[]).some(item => item.id === marked.id))
      assert.equal((await call(dashboard.url + 'api/comments', {method: 'POST', type: 'text/plain', body: {author: 'user'}})).status, 415)
      assert.equal((await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', ref: 'unknown', status: 'resolved'}})).status, 400)
      assert.equal((await call(dashboard.url + 'api/runs', {host: 'attacker.example'})).status, 403)
      assert.equal((await call(dashboard.url + 'api/trial?run=..&trial=001')).status, 400)
      assert.equal((await call(dashboard.url + 'api/evidence?run=run-1&trial=001&name=manifest.json')).status, 400)
      // A run without a live owner cannot be stopped; deleting it removes its directory and its comments.
      assert.equal((await call(dashboard.url + 'api/runs', {method: 'POST', type: json, body: {run: 'run-2', action: 'stop'}})).status, 400)
      assert.deepEqual(JSON.parse((await call(dashboard.url + 'api/runs', {method: 'POST', type: json, body: {action: 'delete', runs: ['run-1', 'run-0', 'unknown']}})).body.toString()),
        {deleted: ['run-1', 'run-0'], refused: [{run: 'unknown', error: 'Unknown run'}]}, 'An interrupted run can be deleted')
      assert.deepEqual((JSON.parse((await call(dashboard.url + 'api/runs')).body.toString()) as {id: string}[]).map(run => run.id), ['run-3', 'run-2'])
      assert.ok(!(JSON.parse((await call(dashboard.url + 'api/comments')).body.toString()) as {run?: string}[]).some(item => item.run === 'run-1'))
    } finally {await dashboard.close()}
  } finally {await rm(root, {recursive: true, force: true})}
})

test('the trace level keeps more log generations so a long diagnosed run keeps its beginning', () => {
  assert.deepEqual([logRetention('trace'), logRetention('info,history=trace'), logRetention('debug'), logRetention(undefined)], [{generations: 16}, {generations: 16}, {}, {}])
})

test('a review session stops only its own processes, never Windows desktops or processes found by name', () => {
  const own = (pid: number) => pid === 41
  for (const command of ['taskkill /PID 6072 /T /F', 'powershell.exe -Command "Stop-Process -Id 6072"', 'powershell -c "(Get-Process -Id 1).Kill()"',
    'wmic process where processid=1 call terminate', 'Invoke-CimMethod -InputObject $p -MethodName Terminate'])
    assert.match(refusal(command, own) ?? '', /Windows processes/, command)
  for (const command of ['pkill -f Berry', 'killall node', 'systemctl --user stop berry-ux-1', 'fuser -k 4848/tcp'])
    assert.match(refusal(command, own) ?? '', /by name, group or service/, command)
  assert.match(refusal('kill 42', own) ?? '', /Process 42 is not one this session started/)
  assert.match(refusal('pgrep node | xargs kill', own) ?? '', /Name the process IDs/)
  assert.match(refusal('kill -- -41', own) ?? '', /Name the process IDs/, 'A process group is not one process')
  // Journey runs belong to the review page, so they go on when the session stops.
  for (const command of ['BERRY_LOG=trace npm run eval -- run evals/scenarios/consumer-website.ts --output x', 'npm run eval -- suite evals/suites/client.json',
    'node --env-file-if-exists=.env scripts/eval.ts run evals/scenarios/client-ux.ts'])
    assert.match(refusal(command, own) ?? '', /Journey runs belong to the review page/, command)
  for (const command of ['kill 41', 'kill -9 41', 'kill -s TERM 41', 'sleep 1 & kill $!', 'kill %1', 'kill -0 42', 'npm test; echo done', 'node -e "process.kill(1)"',
    'npm run eval -- status x', 'npm run eval -- assess x'])
    assert.equal(refusal(command, own), undefined, command)
  const settings = JSON.parse(guarded('/repo', 'http://localhost:4848/'))
  assert.deepEqual(settings.hooks.PreToolUse[0].hooks[0].command, `"${process.execPath}" "/repo/evals/dashboard/guard.ts" "http://localhost:4848/"`)
  // The page's own command is allowed, so the auto mode classifier never guesses about it.
  assert.deepEqual(settings.permissions.allow, [`Bash(${pageCommand('http://localhost:4848/')} *)`])
  assert.equal(pageCommand('http://localhost:9/'), `node ${join(process.cwd(), 'evals/dashboard/page.ts')} http://localhost:9/`)
  assert.ok(refusal('npm run eval -- run evals/scenarios/x.ts', own, undefined, 'http://localhost:9/')!.includes(`\`${pageCommand('http://localhost:9/')} run <scenario path>\``))
  // Process IDs read from a file are checked like written ones.
  const files: Record<string, string> = {'/tmp/own.pid': '41\n', '/tmp/other.pid': '42\n'}
  assert.equal(refusal('kill $(cat /tmp/own.pid)', own, path => files[path]), undefined)
  assert.equal(refusal('kill `cat /tmp/own.pid`; rm /tmp/own.pid', own, path => files[path]), undefined)
  assert.match(refusal('kill $(cat /tmp/other.pid)', own, path => files[path]) ?? '', /Process 42 is not one this session started/)
  assert.match(refusal('kill $(cat /tmp/missing.pid)', own, path => files[path]) ?? '', /is not one this session started|Name the process IDs/)
})

test('a new run opens the review page unless a page already follows the runs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-open-'))
  const opened: string[] = []
  const dashboard = await serveDashboard(root, 0, {open: url => opened.push(url), scanMs: 20, triage: {request: untriaged}})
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

test('each scenario works in its own worktree and session: scenarios in parallel, one scenario in order, with pause, stop and messages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-handoff-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const worktrees = await mkdtemp(join(tmpdir(), 'berry-review-worktrees-')), saved = process.env.ANTHROPIC_API_KEY
  const ux = 'evals/scenarios/client-ux.ts', navigation = 'evals/scenarios/client-navigation.ts'
  const assessed = async (run: string, findings: readonly string[], goals: readonly unknown[] = []) => writeFile(join(root, run, 'trials', '001', 'assessments', randomUUID() + '.json'), JSON.stringify({
    at: new Date().toISOString(), status: 'pass', grades: [...goals, {id: 'ux', version: uxVersion, required: false, status: findings.length ? 'inconclusive' : 'pass', explanation: 'Reviewed',
      evidence: ['desktop/steps/001/step'], metrics: {steps: 1}, findings: findings.map(summary => ({summary, layer: 'client', confidence: 'hypothesis', evidence: ['desktop/steps/001/step']}))}]}))
  // A run becomes visible with its experiment record, so that is written last.
  const trial = async (run: string, scenario: string, started: string, findings?: readonly string[], failed = false) => {
    const directory = join(root, run, 'trials', '001')
    await mkdir(join(directory, 'assessments'), {recursive: true})
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({scenario, started, logLevel: 'trace'}))
    await writeFile(join(directory, 'report.json'), JSON.stringify({status: 'pass'}))
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    await evidence.save('desktop/steps/001/screenshot.png', screen, 'image/png')
    await evidence.json('desktop/steps/001/step', {...step(1, 'Open home'), ...(failed ? {section: 'Home', status: 'failed', error: 'Home is missing',
      errors: [{type: 'requestfailed', at: 1, error: 'net::ERR_ABORTED', url: 'http://127.0.0.1:1/hero.mp4'}, {type: 'requestfailed', at: 2, error: 'net::ERR_ABORTED', url: 'http://127.0.0.1:1/hero.mp4'}]} : {})})
    if (failed) {
      await evidence.json('desktop/acceptance', {passed: false, installed: [], service: null})
      await evidence.save('desktop/history.bundle', Buffer.from('{"bundle":"history"}'), 'application/json')
      await evidence.json('desktop/diagnostics', [{type: 'pageerror', at: 9e15, message: 'Renderer failed'}, {type: 'warning', at: 9e15, message: 'Developer noise'}])
      await evidence.text('desktop/logs/runtime.jsonl.12', '{"severityNumber":17,"scope":"model","name":"model.failed","attributes":{"error":"Connection reset"}}\n')
    }
    await evidence.text('desktop/logs/runtime.jsonl', '{"level":"trace","message":"Opened home"}\n' + (failed ? '{"severityNumber":13,"scope":"control","name":"call.retrying"}\n' : ''))
    if (failed) await evidence.json('desktop/sections/01/section', {index: 1, name: 'Home', started: 0, durationMs: 300, status: 'failed', steps: [1], error: 'Home is missing', step: 1})
    await evidence.seal()
    if (findings) await assessed(run, findings, failed ? [{id: 'tracker', version: '1', required: true, status: 'fail', explanation: 'No agent was installed.',
      evidence: ['desktop/acceptance', 'desktop/steps/001/screenshot.png'], metrics: {}}] : [])
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started, status: 'pass'}))
  }
  type Started = {command: string; args: readonly string[]; cwd: string; output: string; key: string | undefined; pid: number}
  const started: Started[] = [], running = new Set<number>(), signals: [number, string][] = []
  let pid = 100, open: readonly string[] = []
  const dashboard = await serveDashboard(root, 0, {open: () => {}, triage: {request: untriaged}, scanMs: 20, repository, iterations: {
    start: (command, args, options) => {started.push({command, args, cwd: options.cwd, output: options.output, key: options.environment.ANTHROPIC_API_KEY, pid: ++pid}); running.add(pid); return pid},
    identify: async id => ({pid: id, boot: 'boot', start: String(id)}), alive: async process => running.has(process.pid),
    signal: async (process, signal) => {signals.push([process.pid, signal]); if (signal === 'SIGTERM') running.delete(process.pid)},
    sessions: async () => open,
    worktree: async scenario => {const path = join(worktrees, scenario.split('/').pop()!.replace('.ts', '')); await mkdir(path, {recursive: true}); return path}}})
  const until = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 500; i++) {if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20))}
    assert.fail('The expected handoff state did not arrive')
  }
  type Handoff = {id: string; mode: string; scenario: string; status: string; trials: {run: string}[]; report?: string; session?: string; worktree?: string; summary?: string; costUSD?: number; activity?: string
    checked?: boolean; open?: string[]; round?: number}
  const handoffs = async () => JSON.parse((await call(dashboard.url + 'api/handoffs')).body.toString()) as Handoff[]
  const settings = async () => JSON.parse((await call(dashboard.url + 'api/settings')).body.toString()) as {sessions: Record<string, string>; remaining: number; auto: boolean}
  const json = 'application/json', send = (body: unknown) => call(dashboard.url + 'api/handoffs', {method: 'POST', type: json, body})
  const control = (id: string, action: string) => call(dashboard.url + 'api/control', {method: 'POST', type: json, body: {id, action}})
  const sessionOf = (handoff: Handoff) => started.find(item => item.command === 'claude' && item.output.includes(handoff.id))!
  const finish = async (session: Started, result: string) => {
    await writeFile(session.output, JSON.stringify({type: 'result', is_error: false, result, total_cost_usd: 1.5}) + '\n')
    running.delete(session.pid)
  }
  const status = async (id: string) => (await handoffs()).find(item => item.id === id)!.status
  try {
    process.env.ANTHROPIC_API_KEY = 'evaluation-key'
    await mkdir(join(repository, 'evals/suites'), {recursive: true})
    await writeFile(join(repository, 'evals/suites/client.json'), JSON.stringify({cases: [{scenario: ux}, {scenario: navigation}]}))
    await trial('run-1', ux, '2026-01-01T10:00:00.000Z', [])
    const [empty] = JSON.parse((await send({trials: [{run: 'run-1', trial: '001'}]})).body.toString()) as Handoff[]
    await until(async () => await status(empty!.id) === 'empty')

    // The first handoff of a scenario creates its worktree session, signed in as the person's Claude Code.
    await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', scenario: ux, step: 'Open home', run: 'run-1', trial: '001', text: 'The welcome text is too long.',
      regions: [{x: 0.1, y: 0.2, width: 0.3, height: 0.1}], image: 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')}})
    const [review] = JSON.parse((await send({trials: [{run: 'run-1', trial: '001'}], note: 'Keep the welcome calm.\nNothing else matters today.'})).body.toString()) as Handoff[]
    await until(async () => await status(review!.id) === 'working')
    const first = sessionOf(review!), uxSession = (await settings()).sessions[ux]!
    assert.deepEqual([first.cwd, first.key], [join(worktrees, 'client-ux'), undefined])
    assert.equal(first.args[first.args.indexOf('--settings') + 1], guarded(repository, dashboard.url), 'Every session runs with the process guard')
    assert.deepEqual(first.args.slice(0, 7), ['-p', '--permission-mode', 'auto', '--session-id', uxSession, '-n', 'Berry UX · client-ux'])
    const report = await readFile((await handoffs()).find(item => item.id === review!.id)!.report!, 'utf8')
    // The reviewer's note about the run comes first and takes precedence.
    assert.match(report, /^# Review: client-ux\n\n## Reviewer's note\n\n[^\n]*the note wins\.\n\n> Keep the welcome calm\.\n> Nothing else matters today\.\n\n## Goal/)
    assert.match(report, /2\. Follow the reviewer's note above\. First study each run/)
    // A review is platform work too: every session turn starts from the first-principles skill.
    assert.match(first.args.at(-1)!, /^First load the kill-the-class skill with the Skill tool[^\n]* Take the review in \S+report\.md into work\./)
    assert.match(report, /## Goal\n\nThese iterations derive the platform, not only its screens\.[^\n]*in the canon of the LLM and agent era[^\n]*\n\nWork by the kill-the-class skill:[^\n]*grow-the-mechanism[^\n]*rewrite-from-the-laws[^\n]*patches turn the architecture into mush\./)
    assert.match(report, /- Each fix lives in the right primitive:/)
    assert.match(report, /7\. End with a summary in four parts: Platform \(each invariant you enforced, the primitive you derived/)
    assert.match((await send({trials: [{run: 'run-1', trial: '001'}], note: 7})).body.toString(), /A note is text of at most 20000 characters/)
    assert.match(report, /What those primitives produce must be a consumer-grade product\. The audience is mainstream, non-technical people[\s\S]*the world's best Apple designers would[\s\S]*remove what they would remove, redo what they would redo/)
    assert.match(report, /Reviewer:\n- Comment `[0-9a-f-]{36}` \(reviewer, written on run run-1\): The welcome text is too long\./)
    assert.match(report, new RegExp(`Marked screen: ${join(root, 'marks')}/[0-9a-f-]{36}\\.png is the screen of run run-1 with one red box numbered 1; the comment is about what is inside it\\.`))
    assert.match(report, /Boxes as fractions of that screen \(left, top, width, height\): 1\) 10%, 20%, 30%, 10%/)
    assert.match(report, /worktree of client-ux on branch `review\/client-ux`[\s\S]*git rebase main[\s\S]*merge --ff-only review\/client-ux[\s\S]*run the journey again through the review page/)
    assert.deepEqual([...await readFile(report.match(/Screen after the step: (\S+)/)![1]!)], [...screen])
    // The run's platform logs are files the session may read; reruns log at the trace level.
    const log = report.match(/## Platform logs\n\nJSON lines of this run at log level trace[^\n]*\n\n- (\S+) \(42 bytes\)/)![1]!
    assert.equal(await readFile(log, 'utf8'), '{"level":"trace","message":"Opened home"}\n')
    assert.ok(report.includes(`\`${pageCommand(dashboard.url)} run evals/scenarios/client-ux.ts\``))
    assert.ok(report.includes(`\`${pageCommand(dashboard.url)} wait <run>\` waits again`))
    assert.doesNotMatch(report, /npm run eval -- (?:run|suite)/)
    assert.match(report, /Stop only processes you started yourself/)
    await writeFile(first.output, JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Bash', input: {description: 'Rebuild the desktop'}}]}}) + '\n')
    assert.equal((await handoffs()).find(item => item.id === review!.id)!.activity, 'Bash: Rebuild the desktop')

    // Pause and resume reach the session's process tree.
    await control(review!.id, 'pause')
    assert.deepEqual([await status(review!.id), signals.at(-1)], ['paused', [first.pid, 'SIGSTOP']])
    await control(review!.id, 'resume')
    assert.deepEqual([await status(review!.id), signals.at(-1)], ['working', [first.pid, 'SIGCONT']])

    // Another scenario works at the same time in its own worktree and session; the same scenario waits.
    // A failed journey section is a requirement even without comments.
    await trial('run-2', navigation, '2026-01-02T10:00:00.000Z', [], true)
    // A comment on a section's failure is listed with that failed section.
    await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', scenario: navigation, step: sectionComment('Home'), run: 'run-2', trial: '001', text: 'Home should never disappear.'}})
    const [other] = JSON.parse((await send({trials: [{run: 'run-2', trial: '001'}]})).body.toString()) as Handoff[]
    await until(async () => await status(other!.id) === 'working')
    const failedReport = await readFile((await handoffs()).find(item => item.id === other!.id)!.report!, 'utf8')
    assert.match(failedReport, /## Failed sections\n\nEach journey section starts[\s\S]*- Section 1\. Home failed at step 1\. Open home\.\n  - Screen at the failure: (\S+)\n  - Error:\n\n```\nHome is missing\n```/)
    assert.deepEqual([...await readFile(failedReport.match(/Screen at the failure: (\S+)/)![1]!)], [...screen])
    assert.match(failedReport, /- Section 1\. Home failed at step 1\. Open home\.[\s\S]*?```\n\nReviewer:\n- Comment `[0-9a-f-]{36}` \(reviewer, written on run run-2\): Home should never disappear\./)
    // Every platform error goes to the session: during and between the steps, in the logs, and the outcome.
    assert.match(failedReport, /## Platform errors\n\nEvery error the platform raised[\s\S]*- Step 1\. Open home \(section Home\): 2 errors; screen after the step: \S+\n  - 2 × \{"type":"requestfailed","error":"net::ERR_ABORTED","url":"http:\/\/127\.0\.0\.1:1\/hero\.mp4"\}/)
    assert.match(failedReport, /- Outside the steps:\n  - \{"type":"pageerror","message":"Renderer failed"\}\n/)
    assert.doesNotMatch(failedReport, /Developer noise/)
    assert.match(failedReport, /- Error and fatal records of the logs \(log · scope name — detail\):\n  - runtime\.jsonl · model model\.failed — "Connection reset"/)
    assert.match(failedReport, /- Warnings in the logs: control call\.retrying × 1/)
    // The goals the run did not reach and why, its trajectory, and to study it all first.
    const goal = failedReport.match(/## Goals not reached\n\n[^\n]*\n\n- tracker \(required\): fail\. No agent was installed\.\n  - (\S+) \(\d+ bytes\)/)![1]!
    assert.deepEqual(JSON.parse(await readFile(goal, 'utf8')), {passed: false, installed: [], service: null})
    assert.equal(await readFile(failedReport.match(/## Trajectory\n\n[^\n]*\n\n- (\S+) \(\d+ bytes\)/)![1]!, 'utf8'), '{"bundle":"history"}')
    assert.match(failedReport, /First study each run as a whole: the goals it did not reach and why, its failed sections, every platform error, its trajectory and its platform logs; find the root cause before changing anything\./)
    assert.match(failedReport, /consumer-website-logs\/desktop-logs-runtime\.jsonl\.12|client-navigation-logs\/desktop-logs-runtime\.jsonl\.12/, 'Every rotated generation is copied')
    assert.equal(sessionOf(other!).cwd, join(worktrees, 'client-navigation'))
    assert.notEqual((await settings()).sessions[navigation], uxSession)
    // A model finding is a suggestion: only the one the reviewer accepted goes to the session.
    await trial('run-3', ux, '2026-01-03T10:00:00.000Z', ['Technical detail shown: the header shows an identifier.', 'Visual defect: the logo is blurry.'])
    await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', origin: 'model', status: 'open', scenario: ux, step: 'Open home', run: 'run-3', trial: '001',
      text: 'Technical detail shown: the header shows an identifier.'}})
    const [next] = JSON.parse((await send({trials: [{run: 'run-3', trial: '001'}]})).body.toString()) as Handoff[]
    await until(async () => await status(next!.id) === 'queued')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(await status(next!.id), 'queued', 'One scenario takes its handoffs in order')
    // Finished work with a clean rerun and a reply to every comment is done.
    const welcome = (JSON.parse((await call(dashboard.url + 'api/comments')).body.toString()) as {id: string; text: string}[]).find(item => item.text === 'The welcome text is too long.')!
    await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {ref: welcome.id, author: 'agent', resolution: 'fixed', text: 'Shortened it to one line.'}})
    await trial('run-1-rerun', ux, new Date().toISOString(), [])
    await finish(first, 'Shortened the welcome text.')
    await until(async () => await status(review!.id) === 'done')
    await until(async () => (await handoffs()).find(item => item.id === review!.id)!.checked === true)
    assert.deepEqual((await handoffs()).find(item => item.id === review!.id)!.open, [])
    await until(async () => await status(next!.id) === 'working')
    assert.deepEqual(sessionOf(next!).args.slice(0, 5), ['-p', '--permission-mode', 'auto', '--resume', uxSession], 'The scenario session continues')
    const nextReport = await readFile((await handoffs()).find(item => item.id === next!.id)!.report!, 'utf8')
    assert.match(nextReport, /\(model finding the reviewer accepted, written on run run-3\): Technical detail shown: the header shows an identifier\./)
    assert.doesNotMatch(nextReport, /the logo is blurry/, 'An undecided suggestion stays out')
    assert.doesNotMatch(nextReport, /The welcome text is too long/, 'A comment on run-1 does not move to run-3')

    // Stop ends the session's tree and stays the outcome.
    await control(next!.id, 'stop')
    assert.deepEqual([await status(next!.id), signals.at(-1)], ['stopped', [sessionOf(next!).pid, 'SIGTERM']])
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(await status(next!.id), 'stopped')

    // A message continues the session of an earlier handoff, where it worked.
    const [message] = [JSON.parse((await send({follow: review!.id, text: 'Make the welcome even shorter.'})).body.toString()) as Handoff]
    await until(async () => await status(message!.id) === 'working')
    const followed = sessionOf(message!)
    assert.deepEqual([followed.cwd, followed.args.slice(3, 5)], [join(worktrees, 'client-ux'), ['--resume', uxSession]])
    assert.match(followed.args.at(-1)!, /^First load the kill-the-class skill with the Skill tool[^\n]* The reviewer sent you a message about your last handoff; it is in \S+message\.md/)
    const sent = await readFile((await handoffs()).find(item => item.id === message!.id)!.report!, 'utf8')
    assert.match(sent, /Make the welcome even shorter\./)
    assert.match(sent, new RegExp(`Its report, with the goal and the rules[^\\n]*${(await handoffs()).find(item => item.id === review!.id)!.report!.replaceAll('/', '\\/')}`))

    // Automatic mode hands off each newly finished run; it waits for its scenario's session.
    const enabled = JSON.parse((await call(dashboard.url + 'api/settings', {method: 'POST', type: json, body: {auto: true}})).body.toString())
    assert.deepEqual([enabled.auto, enabled.remaining], [true, 3])
    await trial('run-4', navigation, new Date(Date.now() + 1000).toISOString(), ['Visual defect: the send button overlaps the field.'])
    await until(async () => (await handoffs()).some(item => item.mode === 'auto' && item.status === 'queued'))
    const automatic = (await handoffs()).find(item => item.mode === 'auto')!
    assert.deepEqual(automatic.trials.map(item => item.run), ['run-4'])
    assert.match(await readFile(automatic.report!, 'utf8'), /\(model finding, written on run run-4\): Visual defect: the send button overlaps the field\./,
      'Without a reviewer, automatic mode hands undecided suggestions off as hypotheses')
    assert.equal((await settings()).remaining, 2)
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = saved
    await dashboard.close()
    for (const directory of [root, repository, worktrees]) await rm(directory, {recursive: true, force: true})
  }
})

test('a finished trial gets its model review at once, and a handoff waits for it instead of starting another', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-auto-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const started: {args: readonly string[]; log: string; pid: number}[] = [], running = new Set<number>()
  let pid = 700
  const ux = 'evals/scenarios/client-ux.ts', json = 'application/json'
  const trial = async (run: string, steps: boolean) => {
    const directory = join(root, run, 'trials', '001')
    await mkdir(directory, {recursive: true})
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({scenario: ux, started: '2026-01-01T10:00:00.000Z'}))
    await writeFile(join(directory, 'report.json'), JSON.stringify({status: 'pass'}))
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    if (steps) await evidence.json('desktop/steps/001/step', step(1, 'Open home'))
    await evidence.seal()
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started: '2026-01-01T10:00:00.000Z', status: 'pass'}))
  }
  const dashboard = await serveDashboard(root, 0, {open: () => {}, triage: {request: untriaged}, scanMs: 20, repository, iterations: {
    start: (_command, args, options) => {started.push({args, log: options.log, pid: ++pid}); running.add(pid); return pid},
    identify: async id => ({pid: id, boot: 'boot', start: String(id)}), alive: async process => running.has(process.pid),
    signal: async () => {}, sessions: async () => [], worktree: async () => repository}})
  const reviews = () => started.filter(item => item.args.includes('assess'))
  const review = async (run: string) => (JSON.parse((await call(dashboard.url + `api/trial?run=${run}&trial=001`)).body.toString()) as {review: {state: string; error?: string}}).review
  const until = async (done: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 500; i++) {if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20))}
    assert.fail('The expected review state did not arrive')
  }
  try {
    await trial('run-1', true); await trial('run-2', false)
    await until(() => reviews().length === 1)
    assert.deepEqual(reviews()[0]!.args.slice(1), ['scripts/eval.ts', 'assess', join(root, 'run-1', 'trials', '001')])
    assert.equal((await review('run-1')).state, 'reviewing')
    assert.equal((await review('run-2')).state, 'none', 'A trial without steps has nothing to review')
    // A handoff waits for the review in progress.
    await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body: {author: 'user', scenario: ux, step: 'Open home', run: 'run-1', trial: '001', text: 'Too slow.'}})
    const [handoff] = JSON.parse((await call(dashboard.url + 'api/handoffs', {method: 'POST', type: json, body: {trials: [{run: 'run-1', trial: '001'}]}})).body.toString()) as
      {status: string; assessing: {pid: number}[]}[]
    assert.deepEqual([handoff!.status, handoff!.assessing.map(item => item.pid), reviews().length], ['assessing', [reviews()[0]!.pid], 1])
    // A review that ends without a result failed; it is not retried by itself.
    await writeFile(reviews()[0]!.log, 'OpenRouter refused the request\n')
    running.delete(reviews()[0]!.pid)
    await until(async () => (await review('run-1')).state === 'failed')
    assert.match((await review('run-1')).error!, /OpenRouter refused the request/)
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(reviews().length, 1)
    // The page starts it again; a completed review is shown as reviewed.
    assert.equal((await call(dashboard.url + 'api/reviews', {method: 'POST', type: json, body: {run: 'run-1', trial: '001'}})).status, 200)
    assert.deepEqual([reviews().length, (await review('run-1')).state], [2, 'reviewing'])
    await mkdir(join(root, 'run-1', 'trials', '001', 'assessments'), {recursive: true})
    await writeFile(join(root, 'run-1', 'trials', '001', 'assessments', 'review.json'), JSON.stringify({at: new Date().toISOString(), status: 'pass', grades: [
      {id: 'ux', version: uxVersion, required: false, status: 'pass', explanation: 'Reviewed', evidence: [], metrics: {steps: 1}, findings: []}]}))
    running.delete(reviews()[1]!.pid)
    assert.equal((await review('run-1')).state, 'reviewed')
  } finally {
    await dashboard.close()
    for (const directory of [root, repository]) await rm(directory, {recursive: true, force: true})
  }
})

test('finished work is checked against the definition of done and what remains goes back to the session at most twice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-done-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const ux = 'evals/scenarios/client-ux.ts', json = 'application/json'
  const started: {command: string; args: readonly string[]; output: string; pid: number}[] = [], running = new Set<number>()
  let pid = 800
  // A run whose trial passed or failed, with or without a platform error on its step.
  const run = async (id: string, at: string, status: string, error = false) => {
    const directory = join(root, id, 'trials', '001')
    await mkdir(join(directory, 'assessments'), {recursive: true})
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({scenario: ux, started: at}))
    await writeFile(join(directory, 'report.json'), JSON.stringify({status}))
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    await evidence.json('desktop/steps/001/step', {...step(1, 'Open home'), ...(error ? {errors: [{type: 'requestfailed', at: 1, error: 'net::ERR_ABORTED', url: 'http://127.0.0.1:1/hero.mp4'}]} : {})})
    await evidence.seal()
    await writeFile(join(directory, 'assessments', 'a.json'), JSON.stringify({at: at, status, grades: [{id: 'ux', version: uxVersion, required: false, status: 'pass', explanation: 'Reviewed', evidence: [], metrics: {steps: 1}, findings: []}]}))
    await writeFile(join(root, id, 'experiment.json'), JSON.stringify({started: at, status}))
  }
  const dashboard = await serveDashboard(root, 0, {open: () => {}, triage: {request: untriaged}, scanMs: 20, repository, iterations: {
    start: (command, args, options) => {started.push({command, args, output: options.output, pid: ++pid}); running.add(pid); return pid},
    identify: async id => ({pid: id, boot: 'boot', start: String(id)}), alive: async process => running.has(process.pid),
    signal: async () => {}, sessions: async () => [], worktree: async () => repository}})
  type Handoff = {id: string; mode: string; status: string; checked?: boolean; open?: string[]; blocked?: string[]; round?: number; report?: string}
  const handoffs = async () => JSON.parse((await call(dashboard.url + 'api/handoffs')).body.toString()) as Handoff[]
  const comment = async (body: Record<string, unknown>) => JSON.parse((await call(dashboard.url + 'api/comments', {method: 'POST', type: json, body})).body.toString()) as {id: string; text: string}[]
  const until = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 500; i++) {if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20))}
    assert.fail('The expected check did not arrive')
  }
  const session = () => started.filter(item => item.command === 'claude').at(-1)!
  const finish = async (rerun: string, failed: boolean) => {
    await run(rerun, new Date(Date.now() + 1000).toISOString(), failed ? 'fail' : 'pass', failed)
    await writeFile(session().output, JSON.stringify({type: 'result', is_error: false, result: 'I explained the error away.'}) + '\n')
    running.delete(session().pid)
  }
  try {
    await mkdir(join(repository, 'evals/suites'), {recursive: true})
    await writeFile(join(repository, 'evals/suites/client.json'), JSON.stringify({cases: [{scenario: ux}]}))
    // The session's worktree is a Git checkout whose branch has a fix main lacks, and an unfinished file.
    const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], {encoding: 'utf8',
      env: {...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'}})
    git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'Suite')
    git('checkout', '-q', '-b', 'review/client-ux'); await writeFile(join(repository, 'fix.ts'), 'fixed'); git('add', '-A'); git('commit', '-q', '-m', 'Fix'); git('checkout', '-q', 'main')
    await writeFile(join(repository, 'draft.ts'), 'unfinished')
    await run('run-1', '2026-01-01T10:00:00.000Z', 'fail', true)
    const at = {scenario: ux, step: 'Open home', run: 'run-1', trial: '001'}
    await comment({author: 'user', ...at, text: 'The welcome text is too long.'})
    const comments = await comment({author: 'user', ...at, text: 'Tell me when the site is ready.'})
    const [welcome, notify] = [comments.find(item => item.text.startsWith('The welcome'))!, comments.find(item => item.text.startsWith('Tell me'))!]
    const [first] = JSON.parse((await call(dashboard.url + 'api/handoffs', {method: 'POST', type: json, body: {trials: [{run: 'run-1', trial: '001'}]}})).body.toString()) as Handoff[]
    await until(async () => (await handoffs()).find(item => item.id === first!.id)!.status === 'working')
    const report = await readFile((await handoffs()).find(item => item.id === first!.id)!.report!, 'utf8')
    assert.match(report, /## Definition of done\n\nYour work is done only when all of these hold\.[\s\S]*There is no "not a defect"[\s\S]*Improve the system, not only this run/)
    assert.match(report, /Work that needs more code, a new mechanism or more time is not blocked: do it\./)
    assert.ok(report.includes(`\`${pageCommand(dashboard.url)} reply <comment id> fixed "<what changed and the evidence>"\``))
    assert.match(report, /\n4\. Integrate each fix as soon as its checks and the build pass; do not hold it for the journey\.[^\n]*\n {0}5\. Once main has your fixes, run the journey again/)
    assert.doesNotMatch(report, /say so with the evidence/)
    // A rerun that still shows the error is not done, nor is a comment without
    // a resolution: the same session gets what remains.
    await finish('run-2', true)
    await until(async () => (await handoffs()).some(item => item.mode === 'message' && item.round === 1))
    const checked = (await handoffs()).find(item => item.id === first!.id)!
    assert.equal(checked.checked, true)
    assert.ok(checked.open!.some(item => /^The rerun run-2 did not pass: fail/.test(item)))
    assert.ok(checked.open!.some(item => /^Step 1\. Open home raised 1 platform error in the rerun run-2, such as .*hero\.mp4/.test(item)))
    assert.ok(checked.open!.includes(`Comment ${welcome.id} on step "Open home" has no reply saying it is fixed or blocked: The welcome text is too long.`))
    // Work that main does not have yet is not done.
    assert.ok(checked.open!.includes('1 commit of review/client-ux is not in main: integrate each checked fix into main at once, as step 4 of the report says.'))
    assert.ok(checked.open!.includes(`The worktree ${repository} has 1 uncommitted change: check, commit and integrate them, or remove what is not needed.`))
    assert.deepEqual(checked.blocked, [])
    const second = (await handoffs()).find(item => item.round === 1)!
    assert.match(await readFile(second.report!, 'utf8'), /^# Not done yet\n\nThe review page checked your work against the definition of done in \S+report\.md\. These remain:\n\n- The rerun run-2 did not pass/)
    await until(async () => (await handoffs()).find(item => item.id === second.id)!.status === 'working')
    assert.match(session().args.at(-1)!, /^First load the kill-the-class skill with the Skill tool[^\n]* Your last work is not done yet; what remains is in \S+message\.md/)
    // A fixed comment is closed; a blocked one waits for the reviewer instead of going back.
    await comment({author: 'agent', ref: welcome.id, resolution: 'fixed', text: 'Shortened it to one line.'})
    await comment({author: 'agent', ref: notify.id, resolution: 'blocked', text: 'A notification would also pop up from background evaluation runs; decide how to tell them apart.'})
    // A second round, then the reviewer decides.
    await finish('run-3', true)
    await until(async () => (await handoffs()).some(item => item.round === 2))
    const third = (await handoffs()).find(item => item.round === 2)!
    const secondChecked = (await handoffs()).find(item => item.id === second.id)!
    assert.ok(!secondChecked.open!.some(item => item.startsWith('Comment ')))
    assert.deepEqual(secondChecked.blocked, [`Comment ${notify.id} on step "Open home": Tell me when the site is ready. — blocked: A notification would also pop up from background evaluation runs; decide how to tell them apart.`])
    await until(async () => (await handoffs()).find(item => item.id === third.id)!.status === 'working')
    await finish('run-4', true)
    await until(async () => (await handoffs()).find(item => item.id === third.id)!.checked === true)
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.ok(!(await handoffs()).some(item => (item.round ?? 0) > 2), 'At most two automatic rounds')
    assert.ok((await handoffs()).find(item => item.id === third.id)!.open!.length > 0)
    // A problem seen again after its fix is not fixed.
    await comment({author: 'user', origin: 'model', scenario: ux, step: 'Open home', run: 'run-4', trial: '001', text: 'The welcome text is still long.', duplicate: welcome.id})
    // The reviewer's answer reopens a blocked comment, and a message carries it.
    await comment({author: 'user', ref: notify.id, text: 'Notify only from the installed app.'})
    const message = JSON.parse((await call(dashboard.url + 'api/handoffs', {method: 'POST', type: json, body: {follow: third.id, text: 'See my answer.'}})).body.toString()) as Handoff
    assert.match(await readFile(message.report!, 'utf8'), new RegExp(`## The reviewer answered your replies\n\nAct on each answer[^\n]*\n\n- Comment \`${notify.id}\` on step "Open home": Tell me when the site is ready\.\n  - Your reply \\(blocked\\): A notification[^\n]*\n  - The reviewer: Notify only from the installed app\.`))
    await until(async () => (await handoffs()).find(item => item.id === message.id)!.status === 'working')
    git('merge', '-q', '--ff-only', 'review/client-ux'); await rm(join(repository, 'draft.ts'))
    await finish('run-5', false)
    await until(async () => (await handoffs()).find(item => item.id === message.id)!.checked === true)
    const last = (await handoffs()).find(item => item.id === message.id)!
    assert.deepEqual([last.open, last.blocked], [[`Comment ${welcome.id} on step "Open home": seen again after your reply, on run run-4 at step "Open home": The welcome text is still long.`,
      `Comment ${notify.id} on step "Open home": the reviewer answered your reply: Notify only from the installed app.`], []])
  } finally {
    await dashboard.close()
    for (const directory of [root, repository]) await rm(directory, {recursive: true, force: true})
  }
})

test('a review session runs a journey through the page command, waits for it and replies on a comment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-page-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const started: {args: readonly string[]; cwd: string}[] = []
  const dashboard = await serveDashboard(root, 0, {open: () => {}, scanMs: 20, repository, triage: {request: untriaged}, scenarios: {
    start: (_command, args, options) => {started.push({args, cwd: options.cwd}); return 700 + started.length},
    identify: async id => ({pid: id, boot: 'boot', start: String(id)}), alive: async () => true}})
  const page = (...args: string[]) => new Promise<{code: number; output: string}>(resolve => execFile(process.execPath, [join(process.cwd(), 'evals/dashboard/page.ts'), dashboard.url, ...args],
    {cwd: repository, env: {...process.env, BERRY_PAGE_POLL_MS: '20'}}, (error, stdout, stderr) => resolve({code: error ? Number(error.code ?? 1) : 0, output: stdout + stderr})))
  try {
    await mkdir(join(repository, 'evals/suites'), {recursive: true}); await mkdir(join(repository, 'evals/scenarios'))
    await writeFile(join(repository, 'evals/suites/client.json'), JSON.stringify({cases: [{scenario: 'evals/scenarios/finite.ts'}]}))
    await writeFile(join(repository, 'evals/scenarios/finite.ts'), "scenario({boundary: 'api'})")
    // The page runs the journey from the session's checkout; the command waits for its end.
    const running = page('run', 'evals/scenarios/finite.ts')
    for (let i = 0; i < 500 && !started.length; i++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(started[0]!.cwd, repository)
    const run = basename(started[0]!.args.at(-1)!)
    await mkdir(join(root, run), {recursive: true})
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started: new Date().toISOString(), status: 'pass'}))
    const ran = await running
    assert.equal(ran.code, 0, ran.output)
    assert.match(ran.output, new RegExp(`\\{"run":"${run}","started":true\\}\\n\\{"run":"${run}","at":"[^"]+","state":"finished","status":"pass"\\}`))
    assert.equal((await page('wait', run)).code, 0)
    // A reply carries its resolution; one without a valid resolution is refused.
    const [task] = JSON.parse((await call(dashboard.url + 'api/comments', {method: 'POST', type: 'application/json',
      body: {author: 'user', scenario: 'evals/scenarios/finite.ts', step: 'Open home', text: 'Too slow.'}})).body.toString()) as {id: string}[]
    assert.equal((await page('reply', task!.id, 'fixed', 'Answers', 'at', 'once.')).code, 0)
    const refused = await page('reply', task!.id, 'explained', 'Not a defect.')
    assert.notEqual(refused.code, 0)
    assert.match(refused.output, /Only an agent reply with text has a resolution/)
    const [replied] = JSON.parse((await call(dashboard.url + 'api/comments')).body.toString()) as {replies: {author: string; text: string; resolution?: string}[]}[]
    assert.deepEqual(replied!.replies.map(reply => [reply.author, reply.resolution, reply.text]), [['agent', 'fixed', 'Answers at once.']])
  } finally {
    await dashboard.close()
    for (const directory of [root, repository]) await rm(directory, {recursive: true, force: true})
  }
})

test('triage marks a suggestion that repeats an open task of another run, and that task gathers where it was seen again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-triage-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const ux = 'evals/scenarios/client-ux.ts', tracker = 'evals/scenarios/consumer-calorie-tracker.ts', json = 'application/json'
  const asked: {findings: {id: number; summary: string}[]; decisions: {id: string; kind: string; journey: string; text: string}[]}[] = []
  // The model names the task about the bundle wording for the finding about it.
  const request = async (body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming) => {
    const input = JSON.parse(String(body.messages.at(-1)!.content)) as (typeof asked)[number]
    asked.push(input)
    const task = input.decisions.find(item => /bundle/.test(item.text)), finding = input.findings.find(item => /bundle/.test(item.summary))
    return {choices: [{message: {content: JSON.stringify({matches: task && finding ? [{finding: finding.id, decision: task.id}, {finding: 99, decision: 'unknown'}] : []})}}]} as unknown as OpenAI.Chat.Completions.ChatCompletion
  }
  const trial = async (run: string, scenario: string, findings: readonly string[]) => {
    const directory = join(root, run, 'trials', '001')
    await mkdir(join(directory, 'assessments'), {recursive: true})
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({scenario, started: '2026-01-01T10:00:00.000Z'}))
    await writeFile(join(directory, 'report.json'), JSON.stringify({status: 'pass'}))
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    await evidence.save('desktop/steps/001/screenshot.png', screen, 'image/png')
    await evidence.json('desktop/steps/001/step', step(1, 'Open home'))
    await evidence.seal()
    await writeFile(join(directory, 'assessments', 'a.json'), JSON.stringify({at: '2026-01-01T10:10:00.000Z', status: 'pass', grades: [{id: 'ux', version: uxVersion, required: false,
      status: 'inconclusive', explanation: 'Reviewed', evidence: ['desktop/steps/001/step'], metrics: {steps: 1},
      findings: findings.map(summary => ({summary, layer: 'client', confidence: 'hypothesis', evidence: ['desktop/steps/001/step']}))}]}))
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started: '2026-01-01T10:00:00.000Z', status: 'pass'}))
  }
  const started: {args: readonly string[]; pid: number}[] = []
  let pid = 900
  const dashboard = await serveDashboard(root, 0, {open: () => {}, scanMs: 20, repository, triage: {request}, iterations: {
    start: (_command, args) => {started.push({args, pid: ++pid}); return pid}, identify: async id => ({pid: id, boot: 'boot', start: String(id)}),
    alive: async () => true, signal: async () => {}, sessions: async () => [], worktree: async () => repository}})
  const comment = async (body: Record<string, unknown>) => call(dashboard.url + 'api/comments', {method: 'POST', type: json, body})
  type Finding = {summary: string; task: {id: string; scenario: string; run: string; step: string; text: string; state: string} | null}
  const findings = async () => (JSON.parse((await call(dashboard.url + 'api/trial?run=run-2&trial=001')).body.toString()) as {findings: Finding[]}).findings
  const until = async (done: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 500; i++) {if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20))}
    assert.fail('The expected triage did not arrive')
  }
  try {
    await mkdir(join(repository, 'evals/suites'), {recursive: true})
    await writeFile(join(repository, 'evals/suites/client.json'), JSON.stringify({cases: [{scenario: ux}]}))
    await trial('run-1', ux, [])
    // A task of the client-ux review, and a later run of another scenario that meets the same problem.
    const task = (JSON.parse((await comment({author: 'user', scenario: ux, step: 'Open home', run: 'run-1', trial: '001', text: 'Rename "Install a bundle" in plain words.'})).body.toString()) as {id: string}[])[0]!
    await trial('run-2', tracker, ['Technical detail shown: the Agents page says "Install a bundle".', 'Visual defect: the logo is blurry.'])
    await until(async () => (await findings())[0]!.task !== null)
    const [same, other] = await findings()
    assert.deepEqual(same!.task, {id: task.id, scenario: ux, run: 'run-1', trial: '001', step: 'Open home', text: 'Rename "Install a bundle" in plain words.', state: 'accepted'})
    assert.equal(other!.task, null)
    assert.deepEqual(asked[0]!.decisions.map(item => [item.id, item.kind, item.journey]), [[task.id, 'task', 'client-ux']], 'Tasks of other runs, with their journey')
    // Without new tasks a trial is not triaged again; a new task triages it again when it is viewed.
    await findings(); await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(asked.length, 1)
    await comment({author: 'user', scenario: ux, step: 'Open home', run: 'run-1', trial: '001', text: 'The logo is blurry.'})
    await findings()
    await until(() => asked.length === 2)
    // A duplicate names an existing task and is resolved where it was seen.
    for (const invalid of [{duplicate: 'unknown'}, {duplicate: task.id, status: 'open'}])
      assert.equal((await comment({author: 'user', origin: 'model', scenario: tracker, step: 'Open home', run: 'run-2', trial: '001', text: same!.summary, ...invalid})).status, 400)
    const added = JSON.parse((await comment({author: 'user', origin: 'model', scenario: tracker, step: 'Open home', run: 'run-2', trial: '001', text: same!.summary, duplicate: task.id})).body.toString()) as
      {id: string; duplicate?: string; status: string}[]
    const duplicate = added.find(item => item.duplicate)!
    assert.deepEqual([duplicate.duplicate, duplicate.status], [task.id, 'resolved'])
    assert.equal((await comment({author: 'user', origin: 'model', scenario: tracker, step: 'Open home', run: 'run-2', trial: '001', text: 'Again', duplicate: duplicate.id})).status, 400,
      'A duplicate of a duplicate names no task')
    // The task's session sees where it was seen again, with that run's screen.
    const [handoff] = JSON.parse((await call(dashboard.url + 'api/handoffs', {method: 'POST', type: json, body: {trials: [{run: 'run-1', trial: '001'}]}})).body.toString()) as {id: string}[]
    await until(async () => (JSON.parse((await call(dashboard.url + 'api/handoffs')).body.toString()) as {id: string; report?: string}[]).find(item => item.id === handoff!.id)!.report !== undefined)
    const report = await readFile((JSON.parse((await call(dashboard.url + 'api/handoffs')).body.toString()) as {id: string; report: string}[]).find(item => item.id === handoff!.id)!.report, 'utf8')
    const seen = report.match(/  - Seen again on run run-2 at step "Open home" \(screen: (\S+)\): Technical detail shown: the Agents page says "Install a bundle"\./)
    assert.ok(seen, report)
    assert.deepEqual([...await readFile(seen[1]!)], [...screen])
    assert.equal((await findings())[0]!.task!.state, 'in work', 'A handed-off task is in work')
  } finally {
    await dashboard.close()
    for (const directory of [root, repository]) await rm(directory, {recursive: true, force: true})
  }
})

test('a suggestion rejected in one run is not proposed again in any run until the rejection is undone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-rejected-')), json = 'application/json'
  const agents = 'evals/scenarios/consumer-coding-agents.ts', website = 'evals/scenarios/consumer-website.ts'
  const asked: {findings: {id: number; summary: string}[]; decisions: {id: string; kind: string; journey: string; step: string; text: string}[]}[] = []
  // The model takes the reworded icon finding for the rejected suggestion about the same icon.
  const request = async (body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming) => {
    const input = JSON.parse(String(body.messages.at(-1)!.content)) as (typeof asked)[number]
    asked.push(input)
    const rejected = input.decisions.find(item => item.kind === 'rejected' && /OpenCode/.test(item.text)), finding = input.findings.find(item => /OpenCode/.test(item.summary))
    return {choices: [{message: {content: JSON.stringify({matches: rejected && finding ? [{finding: finding.id, decision: rejected.id}] : []})}}]} as unknown as OpenAI.Chat.Completions.ChatCompletion
  }
  const trial = async (run: string, scenario: string, findings: readonly string[]) => {
    const directory = join(root, run, 'trials', '001')
    await mkdir(join(directory, 'assessments'), {recursive: true})
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({scenario, started: '2026-01-01T10:00:00.000Z'}))
    await writeFile(join(directory, 'report.json'), JSON.stringify({status: 'pass'}))
    const evidence = new Evidence(join(directory, 'evidence'), 1_000_000)
    await evidence.json('scenario', {description: 'First use'})
    await evidence.save('desktop/steps/001/screenshot.png', screen, 'image/png')
    await evidence.json('desktop/steps/001/step', step(1, 'Open home'))
    await evidence.seal()
    await writeFile(join(directory, 'assessments', 'a.json'), JSON.stringify({at: '2026-01-01T10:10:00.000Z', status: 'pass', grades: [{id: 'ux', version: uxVersion, required: false,
      status: 'inconclusive', explanation: 'Reviewed', evidence: ['desktop/steps/001/step'], metrics: {steps: 1},
      findings: findings.map(summary => ({summary, layer: 'client', confidence: 'hypothesis', evidence: ['desktop/steps/001/step']}))}]}))
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started: '2026-01-01T10:00:00.000Z', status: 'pass'}))
  }
  const dashboard = await serveDashboard(root, 0, {open: () => {}, scanMs: 20, triage: {request}})
  type Place = {id: string; scenario: string; run: string; trial: string; step: string; text: string}
  type Finding = {summary: string; task: Place | null; rejected: Place | null}
  const findings = async (run: string) => (JSON.parse((await call(dashboard.url + `api/trial?run=${run}&trial=001`)).body.toString()) as {findings: Finding[]}).findings
  const until = async (done: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 500; i++) {if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20))}
    assert.fail('The expected triage did not arrive')
  }
  try {
    const icon = 'Visual defect: The OpenCode icon in the bottom bar is a tiny hollow rectangle that looks like a missing-image placeholder.'
    await trial('run-1', agents, [icon])
    const rejection = (JSON.parse((await call(dashboard.url + 'api/comments', {method: 'POST', type: json,
      body: {author: 'user', origin: 'model', status: 'rejected', scenario: agents, step: 'Open home', run: 'run-1', trial: '001', text: icon}})).body.toString()) as {id: string}[])[0]!
    // Another scenario's review meets the same icon in other words.
    await trial('run-2', website, ['Visual defect: The bottom bar shows an empty box instead of the OpenCode logo.', 'Friction: Sending takes two clicks.'])
    await until(async () => (await findings('run-2'))[0]!.rejected !== null)
    const [same, other] = await findings('run-2')
    assert.deepEqual(same!.rejected, {id: rejection.id, scenario: agents, run: 'run-1', trial: '001', step: 'Open home', text: icon})
    assert.equal(same!.task, null, 'A repeated rejection is not a task')
    assert.deepEqual([other!.rejected, other!.task], [null, null], 'A different problem is still proposed')
    assert.deepEqual(asked.at(-1)!.decisions.map(item => [item.id, item.kind, item.journey]), [[rejection.id, 'rejected', 'consumer-coding-agents']])
    // Undoing the rejection lets the problem be proposed again at once, without asking the model again.
    const count = asked.length
    assert.equal((await call(dashboard.url + 'api/comments?id=' + rejection.id, {method: 'DELETE'})).status, 200)
    assert.equal((await findings('run-2'))[0]!.rejected, null)
    assert.equal(asked.length, count)
  } finally {
    await dashboard.close()
    await rm(root, {recursive: true, force: true})
  }
})

test('the scenario manager builds each run from its checkout\'s current source, one launch per checkout at a time', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-scenarios-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const started: {command: string; args: readonly string[]; cwd: string; log: string | undefined; pid: number}[] = [], running = new Set<number>()
  let pid = 500
  const dashboard = await serveDashboard(root, 0, {open: () => {}, triage: {request: untriaged}, scanMs: 20, repository, scenarios: {
    start: (command, args, options) => {started.push({command, args, cwd: options.cwd, log: options.environment.BERRY_LOG, pid: ++pid}); running.add(pid); return pid},
    identify: async id => ({pid: id, boot: 'boot', start: String(id)}), alive: async process => running.has(process.pid)}})
  const json = 'application/json'
  type Launch = {run: string; at: string; state: string; status?: string; checkout?: string}
  const catalog = async () => (JSON.parse((await call(dashboard.url + 'api/scenarios')).body.toString()) as
    {scenarios: {scenario: string; name: string; suite: string | null; desktop: boolean; steps: boolean; live: boolean; launch: Launch | null}[]}).scenarios
  const launch = async (name: string) => (await catalog()).find(item => item.name === name)!.launch!
  const run = (scenario: string, checkout?: string) => call(dashboard.url + 'api/scenarios', {method: 'POST', type: json, body: {scenario, ...(checkout ? {checkout} : {})}})
  const id = async (scenario: string, checkout?: string) => (JSON.parse((await run(scenario, checkout)).body.toString()) as {run: string}).run
  const until = async (done: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 500; i++) {if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20))}
    assert.fail('The expected launch did not arrive')
  }
  const status = async (run: string, value: string) => {
    await mkdir(join(root, run), {recursive: true})
    await writeFile(join(root, run, 'experiment.json'), JSON.stringify({started: new Date().toISOString(), status: value}))
  }
  try {
    await mkdir(join(repository, 'evals/suites'), {recursive: true}); await mkdir(join(repository, 'evals/scenarios')); await mkdir(join(repository, 'evals/journeys'))
    await writeFile(join(repository, 'evals/suites/client.json'), JSON.stringify({cases: [{scenario: 'evals/scenarios/client-ux.ts'}, {scenario: 'evals/scenarios/finite.ts'}]}))
    await writeFile(join(repository, 'evals/scenarios/client-ux.ts'), "scenario({boundary: 'desktop', run: () => desktop.run('evals/journeys/client-ux.ts')})")
    await writeFile(join(repository, 'evals/journeys/client-ux.ts'), "await session.step('Open home', async () => {})")
    await writeFile(join(repository, 'evals/scenarios/finite.ts'), "scenario({boundary: 'api'})")
    // A live scenario is listed when its journey records steps for review.
    await writeFile(join(repository, 'evals/scenarios/consumer-website.ts'), "scenario({boundary: 'desktop', modelMode: 'live', run: () => desktop.run('evals/journeys/consumer-website.ts')})")
    await writeFile(join(repository, 'evals/journeys/consumer-website.ts'), "await session.step('Type the request', async () => {})")
    await writeFile(join(repository, 'evals/scenarios/live-api.ts'), "scenario({boundary: 'api', modelMode: 'live'})")
    assert.deepEqual((await catalog()).map(item => [item.name, item.suite, item.desktop, item.steps, item.live, item.launch]),
      [['client-ux', 'evals/suites/client.json', true, true, false, null], ['consumer-website', null, true, true, true, null], ['finite', 'evals/suites/client.json', false, false, false, null]])
    // A desktop run first builds the desktop of its checkout, then replaces itself with the run.
    const ux = await id('evals/scenarios/client-ux.ts')
    assert.match(ux, /^\d{8}-\d{6}-client-ux$/)
    const evaluation = (output: string, ...rest: string[]) => [`--env-file-if-exists=${join(repository, '.env')}`, 'scripts/eval.ts', ...rest, '--output', join(root, output)]
    assert.deepEqual([started[0]!.command, started[0]!.cwd, started[0]!.log, started[0]!.args.slice(2)], ['/bin/sh', repository, 'trace',
      ['launch', process.execPath, ...evaluation(ux, 'suite', 'evals/suites/client.json', '--cases', 'evals/scenarios/client-ux.ts', '--desktop', 'clients/desktop/release/win-unpacked')]])
    assert.match(started[0]!.args[1]!, /"\$node" scripts\/desktop-build\.ts win32 x64 && exec "\$node" "\$@"/)
    assert.equal((await launch('client-ux')).state, 'starting')
    // Its build and preparation write and read the checkout's files: the next launch there waits.
    const live = await id('evals/scenarios/consumer-website.ts'), finite = await id('evals/scenarios/finite.ts')
    assert.deepEqual([(await launch('consumer-website')).state, (await launch('finite')).state, started.length], ['waiting', 'waiting', 1])
    assert.equal((await run('evals/scenarios/client-ux.ts')).status, 400, 'One scenario runs once at a time')
    assert.equal((await run('evals/scenarios/live-api.ts')).status, 400, 'A live scenario without reviewed steps is not offered')
    assert.equal((await run('evals/scenarios/unknown.ts')).status, 400)
    // Once a run is past its preparation, the next one starts; a live scenario runs on the explicit live path.
    await status(ux, 'preparing-desktop')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(started.length, 1, 'A run still preparing holds its checkout')
    await status(ux, 'running')
    await until(() => started.length === 2)
    assert.deepEqual(started[1]!.args.slice(4), evaluation(live, 'run', 'evals/scenarios/consumer-website.ts', '--desktop', 'clients/desktop/release/win-unpacked'))
    await status(live, 'running')
    // A scenario without a desktop runs without a build.
    await until(() => started.length === 3)
    assert.deepEqual([started[2]!.command, started[2]!.args], [process.execPath, evaluation(finite, 'suite', 'evals/suites/client.json', '--cases', 'evals/scenarios/finite.ts')])
    await status(ux, 'pass')
    assert.deepEqual([(await launch('client-ux')).state, (await launch('client-ux')).status], ['finished', 'pass'])
    // A launch that ends before its run records itself failed, and its log says what it wrote.
    running.delete(started[2]!.pid)
    await writeFile(join(root, 'launches', `${finite}.err`), 'Desktop build failed (1)\n')
    assert.equal((await launch('finite')).state, 'failed')
    assert.match((await call(dashboard.url + `api/launch-log?run=${finite}`)).body.toString(), /Desktop build failed/)

    // A review session's run starts from its worktree, and other checkouts do not wait for it.
    const worktree = join(dirname(repository), `berry-review-${basename(repository)}`)
    await writeFile(join(repository, 'evals/scenarios/consumer-tracker.ts'), "scenario({boundary: 'desktop', modelMode: 'live', run: () => desktop.run('evals/journeys/consumer-website.ts')})")
    for (const checkout of ['/tmp', join(dirname(repository), 'elsewhere'), worktree])
      assert.equal((await run('evals/scenarios/consumer-tracker.ts', checkout)).status, 400, `${checkout} is not a review worktree beside the main checkout`)
    await mkdir(worktree)
    await status(live, 'preparing')
    const reviewed = await id('evals/scenarios/consumer-tracker.ts', worktree)
    assert.deepEqual([started.at(-1)!.cwd, started.at(-1)!.args[4], started.at(-1)!.log], [worktree, `--env-file-if-exists=${join(repository, '.env')}`, 'trace'])
    assert.deepEqual(JSON.parse((await call(dashboard.url + `api/launch?run=${reviewed}`)).body.toString()),
      {run: reviewed, at: (await launch('consumer-tracker')).at, state: 'starting', checkout: worktree})
    assert.equal((await call(dashboard.url + 'api/launch?run=unknown')).status, 400)
  } finally {
    await dashboard.close()
    for (const directory of [root, repository, join(dirname(repository), `berry-review-${basename(repository)}`)]) await rm(directory, {recursive: true, force: true})
  }
})

test('a run names the product it tested: its commit against main and the files it ran uncommitted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-review-tested-')), repository = await mkdtemp(join(tmpdir(), 'berry-review-repository-'))
  const environment = {...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'}
  const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], {env: environment, encoding: 'utf8'}).trim()
  const commit = async (path: string, text: string) => {
    await mkdir(join(repository, path, '..'), {recursive: true}); await writeFile(join(repository, path), text)
    git('add', '-A'); git('commit', '-q', '-m', path)
    return git('rev-parse', 'HEAD')
  }
  try {
    git('init', '-q', '-b', 'main')
    const tested = await commit('machine/core.ts', 'one')
    // Only later commits of main that change the product make the run's product older.
    await commit('evals/README.md', 'harness'); await commit('machine/core.ts', 'two')
    git('checkout', '-q', '-b', 'review/client-ux')
    const branch = await commit('clients/app/view.ts', 'renamed')
    git('checkout', '-q', 'main')
    const scenarios = new Scenarios(new Dashboard(root), repository)
    assert.deepEqual(await scenarios.revision(tested), {commit: tested, merged: true, newer: 1, branch: 'main'})
    assert.deepEqual(await scenarios.revision(branch), {commit: branch, merged: false, newer: null, branch: 'review/client-ux'})
    assert.deepEqual(await scenarios.revision('0'.repeat(40)), {commit: '0'.repeat(40), merged: false, newer: null, branch: null})
    // The source a run takes records what differed from its commit.
    await writeFile(join(repository, 'machine/core.ts'), 'three'); await writeFile(join(repository, 'utils.ts'), 'new')
    const captured = await snapshot(repository, join(root, 'source'))
    assert.deepEqual([captured.commit, [...captured.uncommitted!].sort()], [git('rev-parse', 'HEAD'), ['machine/core.ts', 'utils.ts']])
  } finally {
    for (const directory of [root, repository]) await rm(directory, {recursive: true, force: true})
  }
})
