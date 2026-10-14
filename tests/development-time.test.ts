import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {summarize, traceEvents, type Segment} from '../evals/analysis/development-time.ts'
import {codexTiming} from '../evals/analysis/codex-time.ts'
import {qualificationTiming, timingJournals, workloadTiming} from '../evals/analysis/development-sources.ts'
import {beginTiming} from '../evals/timing.ts'
import {otelTiming} from '../evals/analysis/otel-time.ts'

const segment = (id: string, category: string, start: number, end: number, parentId?: string): Segment =>
  ({id, category, start, end, sessionId: 'session', name: id, source: 'fixture', status: 'complete', ...(parentId ? {parentId} : {})})

test('parallel and nested work uses wall-time unions, keeps idle outside turns and preserves unknown time', () => {
  const items = [segment('turn1', 'turn', 0, 100), segment('turn2', 'turn', 200, 250),
    segment('qualification', 'qualification', 10, 80), segment('test1', 'test', 20, 60, 'qualification'),
    segment('test2', 'test', 40, 70, 'qualification'), segment('build', 'build', 50, 90), segment('later', 'command', 210, 230)]
  const report = summarize(items)
  assert.equal(report.activeMs, 150)
  assert.equal(report.measuredMs, 100)
  assert.equal(report.unattributedMs, 50)
  assert.equal(report.categories.find(item => item.category === 'test')?.wallMs, 50)
  assert.equal(report.categories.find(item => item.category === 'test')?.cumulativeMs, 70)
  assert.equal(report.longest.find(item => item.id === 'qualification')?.selfMs, 20)
  const events = traceEvents(items).traceEvents as {ph: string; pid: number; tid: number; ts: number; dur: number}[]
  const lanes = new Map<string, number>()
  for (const item of events.filter(item => item.ph === 'X')) {
    assert.equal(typeof item.tid, 'number')
    const key = item.pid + ':' + item.tid
    assert.ok((lanes.get(key) ?? -Infinity) <= item.ts, 'No crossing synchronous slices in Perfetto')
    lanes.set(key, item.ts + item.dur)
  }
})

test('native rollout times survive duplicate items, compaction and open tools without exporting private content', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-native-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'rollout.jsonl')
  const row = (time: number, type: string, payload: object) => JSON.stringify({timestamp: new Date(time).toISOString(), type, payload})
  const item = {type: 'item_completed', started_at_ms: 40, completed_at_ms: 60,
    item: {id: 'command', type: 'CommandExecution', command: ['private-credential'], aggregated_output: 'private-output'}}
  await writeFile(path, [row(10, 'event_msg', {type: 'task_started', turn_id: 'turn'}),
    row(20, 'response_item', {type: 'custom_tool_call', name: 'exec', call_id: 'call', input: 'private-prompt'}),
    row(60, 'event_msg', item), row(61, 'event_msg', item),
    row(70, 'response_item', {type: 'custom_tool_call_output', call_id: 'call', output: 'private-output'}),
    row(80, 'event_msg', {type: 'item_completed', started_at_ms: 70, completed_at_ms: 80, item: {id: 'compact', type: 'ContextCompaction'}}),
    row(90, 'response_item', {type: 'function_call', name: 'wait', call_id: 'open'}),
    row(100, 'event_msg', {type: 'token_count'}), '{unfinished'].join('\n'))
  const result = await codexTiming(path, 'session', 30, 1000)
  assert.equal(result.observedUntil, 100)
  assert.equal(result.malformed, 1)
  assert.equal(result.segments.filter(item => item.id === 'command').length, 1)
  assert.equal(result.segments.find(item => item.id === 'turn')?.end, 100)
  assert.equal(result.segments.find(item => item.id === 'open')?.status, 'open')
  assert.equal(result.segments.find(item => item.id === 'call')?.start, 30)
  assert.ok(!JSON.stringify(result).includes('private-'))
  const report = summarize(result.segments)
  assert.equal(report.activeMs, 70)
  assert.equal(report.measuredMs, 60)
  assert.equal(report.unattributedMs, 10)
  assert.ok(!report.categories.some(item => item.category === 'model'))
})

test('aborted and missing terminal turns cannot stretch over every later turn', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-aborted-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'rollout.jsonl')
  const rows = [[0, {type: 'task_started', turn_id: 'aborted'}], [10, {type: 'turn_aborted', turn_id: 'aborted'}],
    [100, {type: 'task_started', turn_id: 'lost'}], [120, {type: 'token_count'}],
    [200, {type: 'task_started', turn_id: 'last'}], [210, {type: 'task_complete', turn_id: 'last'}]] as const
  await writeFile(path, rows.map(([time, payload]) => JSON.stringify({timestamp: new Date(time).toISOString(), type: 'event_msg', payload})).join('\n'))
  const native = await codexTiming(path, 'session', 0, 1000), report = summarize(native.segments)
  assert.equal(native.segments.find(item => item.id === 'aborted')?.end, 10)
  assert.equal(native.segments.find(item => item.id === 'aborted')?.status, 'aborted')
  assert.equal(native.segments.find(item => item.id === 'lost')?.end, 120)
  assert.equal(native.segments.find(item => item.id === 'lost')?.status, 'unknown')
  assert.equal(report.activeMs, 40)
  assert.equal(report.uncertainTurns, 1)
})

test('stage journals pair exact IDs, retain failure and parent evidence, and join only their workload', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-journal-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const host = 'a'.repeat(32), environment = {BERRY_DEVELOPMENT_TIME_ROOT: directory, CODEX_THREAD_ID: 'session',
    BERRY_DEVELOPMENT_PARENT_ID: 'parent', BERRY_WORKLOAD_ID: 'job', BERRY_WORKLOAD_SESSION: host,
    PRIVATE_KEY: 'private-credential'}
  const timing = beginTiming('test', 'selected-tests', environment)
  timing.finish('error', {selectedTests: 2}); timing.finish('pass')
  beginTiming('build', 'abandoned', environment)
  beginTiming('test', 'foreign', {...environment, CODEX_THREAD_ID: 'another-session'}).finish('pass')
  const until = Date.now() + 100, stages = await timingJournals(directory, 'session', 0, until)
  assert.equal(stages.segments.length, 2)
  assert.equal(stages.segments.find(item => item.id === timing.id)?.status, 'error')
  assert.equal(stages.segments.find(item => item.id === timing.id)?.parentId, 'parent')
  assert.equal(stages.segments.find(item => item.name === 'abandoned')?.status, 'open')
  const bytes = await readFile(join(directory, (await readdir(directory)).find(name => name.endsWith('.jsonl'))!), 'utf8')
  assert.ok(!bytes.includes('private-credential'))
  const native = join(directory, 'events-' + host + '.jsonl')
  await writeFile(native, [['queued', 10, 'job'], ['started', 20, 'job'], ['finished', 50, 'job'],
    ['queued', 0, 'foreign'], ['started', 1, 'foreign'], ['finished', 99, 'foreign']]
    .map(([type, time, job]) => JSON.stringify({type, time: new Date(time as number).toISOString(), job})).join('\n'))
  const jobs = await workloadTiming(directory, stages.jobs, 'session', 0, 100)
  assert.deepEqual(jobs.map(item => [item.category, item.end - item.start]), [['queue', 10], ['workload', 30]])
})

test('explicit historical qualifications retain attribution provenance and reject a recorded foreign session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-receipt-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'qualification.json')
  const receipt = {steps: [{name: 'check', started: new Date(20).toISOString(), elapsedMs: 50, status: 'error'}]}
  await writeFile(path, JSON.stringify(receipt))
  const rows = await qualificationTiming(directory, 'session', 30, 60)
  assert.equal(rows[0]?.start, 30); assert.equal(rows[0]?.end, 60)
  assert.equal(rows[0]?.args?.association, 'explicit-input')
  await writeFile(path, JSON.stringify({...receipt, timing: {sessionId: 'foreign'}}))
  await assert.rejects(qualificationTiming(directory, 'session', 0, 100), /different session/)
})

test('the command produces a private standard trace and useful report from original native receipts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-cli-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const input = join(directory, 'native.jsonl'), output = join(directory, 'report')
  await mkdir(join(directory, 'journals'))
  await writeFile(input, [
    {timestamp: new Date(1000).toISOString(), type: 'event_msg', payload: {type: 'task_started', turn_id: 'turn'}},
    {timestamp: new Date(2000).toISOString(), type: 'event_msg', payload: {type: 'item_completed', started_at_ms: 1200,
      completed_at_ms: 1800, item: {id: 'compact', type: 'ContextCompaction', content: 'private-prompt'}}},
    {timestamp: new Date(3000).toISOString(), type: 'event_msg', payload: {type: 'task_complete', turn_id: 'turn', duration_ms: 2000}},
  ].map(item => JSON.stringify(item)).join('\n'))
  const child = spawnSync(process.execPath, ['scripts/development-time.ts', '--session', 'session', '--codex', input,
    '--journal', join(directory, 'journals'), '--output', output, '--until', new Date(4000).toISOString()],
    {encoding: 'utf8', timeout: 30000, env: {...process.env, BERRY_WORKLOAD_CONFIG: join(directory, 'unconfigured')}})
  assert.equal(child.status, 0, child.stderr)
  const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'))
  assert.equal(report.activeMs, 2000)
  assert.equal(report.measuredMs, 600)
  assert.equal(report.unattributedMs, 1400)
  const trace = await readFile(join(output, 'trace.json'), 'utf8')
  assert.ok(JSON.parse(trace).traceEvents.some((item: {ph: string}) => item.ph === 'X'))
  assert.ok(!trace.includes('private-prompt'))
})

test('standard OTLP timestamps add transport intervals, while native containers cannot hide unknown work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-otel-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const attribute = (key: string, value: string) => ({key, value: {stringValue: value}})
  await writeFile(join(directory, 'logs-fixture.jsonl'), JSON.stringify({resourceLogs: [{resource: {attributes: []}, scopeLogs: [{logRecords: [
    {observedTimeUnixNano: '80000000', traceId: 'trace', spanId: 'same-span', body: {stringValue: 'codex.api_request'}, attributes: [attribute('conversation.id', 'session'),
      attribute('duration_ms', '30'), attribute('output', 'private-output')]},
    {observedTimeUnixNano: '80000000', traceId: 'trace', spanId: 'same-span', body: {stringValue: 'codex.api_request'}, attributes: [attribute('conversation.id', 'session'), attribute('duration_ms', '30')]},
    {observedTimeUnixNano: '100000000', body: {stringValue: 'codex.sse_event'}, attributes: [attribute('conversation.id', 'session')]},
    {timeUnixNano: '90000000', body: {stringValue: 'codex.api_request'}, attributes: [attribute('conversation.id', 'foreign'), attribute('duration_ms', '80')]},
  ]}]}]}) + '\n')
  await writeFile(join(directory, 'traces-fixture.jsonl'), JSON.stringify({resourceSpans: [{resource: {attributes: [attribute('conversation.id', 'session')]},
    scopeSpans: [{spans: [{name: 'run_turn', traceId: 'trace', spanId: 'root', startTimeUnixNano: '0', endTimeUnixNano: '100000000'}]}]}]}) + '\n')
  const native = await otelTiming(directory, 'session', 0, 100)
  assert.equal(native.segments.length, 4)
  assert.equal(new Set(native.segments.map(item => item.id)).size, 4, 'Log records in the same native span remain distinct')
  assert.equal(native.unassociated, 1)
  assert.ok(!JSON.stringify(native).includes('private-output'))
  const report = summarize([segment('turn', 'turn', 0, 100), ...native.segments])
  assert.equal(report.measuredMs, 30)
  assert.equal(report.unattributedMs, 70)
  const marker = native.segments.find(item => item.category === 'native-event')!
  assert.equal(marker.start, 100); assert.equal(marker.end, 100); assert.equal(marker.status, 'observed')
  assert.ok(traceEvents(native.segments).traceEvents.some(item => (item as {ph: string}).ph === 'i'),
    'An observed terminal event without duration remains visible without inventing an interval')
})

test('OTLP parent context joins model spans and logs without assigning sibling conversations or cyclic evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-timing-parents-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const attribute = (key: string, value: string) => ({key, value: {stringValue: value}})
  const span = (id: string, parent: string | undefined, attrs: object[] = []) => ({traceId: 'trace', spanId: id,
    ...(parent ? {parentSpanId: parent} : {}), name: 'provider', startTimeUnixNano: '20000000', endTimeUnixNano: '100000000', attributes: attrs})
  await writeFile(join(directory, 'traces-fixture.jsonl'), JSON.stringify({resourceSpans: [{scopeSpans: [{spans: [
    span('model', 'root', [attribute('gen_ai.operation.name', 'chat'), attribute('thread.id', '16')]),
    span('foreign-child', 'foreign', [attribute('gen_ai.operation.name', 'chat')]),
    span('unrelated', undefined), span('cycle-a', 'cycle-b'), span('cycle-b', 'cycle-a'),
    span('foreign', 'root', [attribute('gen_ai.conversation.id', 'other-session')]),
    span('root', undefined, [attribute('gen_ai.conversation.id', 'session'), attribute('gen_ai.operation.name', 'invoke_agent')]),
  ]}]}]}) + '\n')
  await writeFile(join(directory, 'logs-fixture.jsonl'), JSON.stringify({resourceLogs: [{scopeLogs: [{logRecords: [{
    traceId: 'trace', spanId: 'model', observedTimeUnixNano: '80000000', body: {stringValue: 'codex.sse_event'},
    attributes: [attribute('duration_ms', '10')],
  }]}]}]}) + '\n')
  const native = await otelTiming(directory, 'session', 0, 100)
  assert.equal(native.segments.length, 3)
  assert.equal(native.unassociated, 5)
  assert.equal(native.segments.find(item => item.id === 'trace:model')?.category, 'model-transport')
  assert.equal(native.segments.find(item => item.id === 'trace:root')?.category, 'native-scope')
  assert.ok(native.segments.some(item => item.name === 'codex.sse_event'))
  assert.equal(summarize([segment('turn', 'turn', 0, 100), ...native.segments]).measuredMs, 80)
})
