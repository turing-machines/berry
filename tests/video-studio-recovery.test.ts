import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {compose} from '../composition/compose.ts'
import {composeRoutines} from '../composition/native.ts'
import {instanceTools} from '../composition/instance.ts'
import {parseRoutine} from '../native/parse.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import type {Binding} from '../machine/control/step.ts'

for (const failure of ['selection', 'probe', 'clip', 'collect', 'render', 'review', 'revision-render']) test(`Video Studio keeps original assets and avoids replay after ${failure} failure`, {timeout: 60000}, async t => {
  const source = await readFile(new URL('../bundles/video-studio/main.md', import.meta.url), 'utf8')
  const inspectEdit = await readFile(new URL('../bundles/video-studio/inspect_edit.md', import.meta.url), 'utf8')
  const witness = `---
name: witness
description: Observe a failed production and explicitly continue that same instance.
language: javascript
tools: [video_studio, machine.instance.state.read]
---
export default async function (input, tools) {
  let firstError, secondError, result;
  try { await tools.video_studio(input) } catch (error) { firstError = String(error) }
  const held = await tools["machine.instance.state.read"]({key: 'project'});
  try { result = await tools.video_studio({...input, resume: true}) } catch (error) { secondError = String(error) }
  return {firstError: firstError ?? null, secondError: secondError ?? null, held: held.value, result: result ?? null};
}`
  const calls: string[] = [], imagePrompts: string[] = []
  let failed = false
  const plan = {title: 'City', style: 'Surreal cyberpunk', character: 'An abstract amber knot; no person', music: 'Instrumental',
    shots: [{seconds: 6, image: 'City at night', motion: 'Slow pan', caption: 'The city wakes'}]}
  const machine = await compose(new MemoryStore(), machine => {
    const tool = (name: string, execute: (input: any) => Promise<any> | any): Binding => ({id: name, version: 'controlled',
      tool: {definition: {name, description: 'Controlled original failure'}, execute: async input => {
        calls.push(name)
        if (failure === 'collect' && name === 'video.clip') return {isError: true, content: {job: {$ref: await machine.retain({operation: 'original'})}, billingUnknown: true}}
        if (failure === 'selection' && name === 'prepare_image' || name === 'video.' + failure && failure !== 'collect' || failure === 'review' && name === 'review_film'
          || failure === 'revision-render' && name === 'video.render' && calls.filter(id => id === name).length === 2) {
          if (!failed) {failed = true; return {isError: true, content: 'Original controlled failure'}}
        }
        return {isError: false, content: await execute(input)}
      }}})
    const asset = async (kind: string) => ({assets: [{file: {$ref: await machine.retain(kind + calls.length)}}],
      receipt: {$ref: await machine.retain({kind, original: true})}, ...(kind === 'image' ? {billingUnknown: true} : {})})
    const bindings = [...instanceTools(machine), tool('higgsfield_clip', () => {throw Error('Unexpected video provider change')}),
      tool('higgsfield_preflight', () => {throw Error('Unexpected provider preflight')}),
      tool('plan_film', () => plan),
      tool('video.music', () => asset('music')), tool('prepare_image', input => ({profile: 'sunburst_final', request: {prompt: input.prompt, ...(input.reference ? {reference: input.reference} : {})}})),
      tool('generate_image', async input => {imagePrompts.push(input.request.prompt); const result = await asset('image'); return {...result, file: result.assets[0]!.file}}),
      tool('video.clip', () => asset('clip')), tool('video.probe', () => ({streams: [{codec_type: 'audio'}], format: {duration: '62.484833'}})),
      tool('video.collect', async input => {assert.deepEqual(await machine.value(input.job.$ref), {operation: 'original'}); return asset('clip')}),
      tool('video.render', async () => ({file: {$ref: await machine.retain('rendered')}, contact: {$ref: await machine.retain('contact')}, seconds: 6, samples: []})),
      tool('files.read', input => input.length ? {data: 'AQ=='} : {bytes: 1}),
      tool('review_film', () => ({verdict: failure === 'revision-render' ? 'revise' : 'accept', replace: failure === 'revision-render' ? 0 : -1, observations: 'Controlled', instruction: 'Keep the original motif'}))]
    const {routines} = composeRoutines([source, inspectEdit, witness].map(parseRoutine), new ModelCatalog([]), bindings,
      [...bindings.map(item => item.id), 'video_studio', 'inspect_edit'], new Map(), false, new Map(), evaluator)
    return [...bindings, ...routines.map(routine => routine.binding)]
  }, 2)
  t.after(() => machine.close())
  const id = await machine.start('witness', {brief: 'Make an abstract city', durationSeconds: 6}, machine.targets.map(target => target.id),
    {calls: 180, steps: 800, concurrency: 2, deadline: Date.now() + 45000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any
  assert.ok(result.firstError)
  assert.equal(calls.filter(name => name === 'video.music').length, 1)
  assert.equal(calls.filter(name => name === 'generate_image').length, failure === 'revision-render' ? 3 : 2)
  assert.equal(calls.filter(name => name === 'video.clip').length, failure === 'revision-render' ? 2 : 1, 'Resuming never repeats generation or expands the one-revision allowance')
  if (!['probe', 'selection'].includes(failure)) {assert.ok(result.held.character?.$ref); assert.ok(result.held.frames['0']?.$ref)}
  assert.equal(result.held.generations.filter((item: any) => item.result?.billingUnknown).length, ['probe', 'selection'].includes(failure) ? 0 : failure === 'revision-render' ? 3 : 2)
  assert.doesNotMatch(imagePrompts[0]!, /full body|neutral pose/)
  if (failure === 'selection') assert.equal(result.held.pending, null, 'Failed selection must not mark an unstarted image as pending')
  if (failure === 'clip') {
    assert.equal(result.result, null)
    assert.ok(result.secondError)
    const trace = await machine.observe(id, {signal: AbortSignal.timeout(5000), limit: 128})
    assert.ok(trace.calls.some(call => JSON.stringify(call.outcome)?.includes('original generation has no adopted outcome')))
    assert.deepEqual(result.held.pending, {kind: 'clip', role: 'clip', index: 0})
  } else {
    assert.equal(result.secondError, null)
    assert.equal(calls.filter(name => name === 'video.collect').length, failure === 'collect' ? 1 : 0)
    assert.equal(result.result.seconds, 6)
    if (!['probe', 'selection'].includes(failure)) assert.deepEqual(result.result.project.character, result.held.character)
    assert.equal(result.result.project.edits.length, failure === 'revision-render' ? 2 : 1)
    if (failure === 'review') {
      assert.equal(result.held.edits.length, 1, 'A review failure cannot hide a completed render')
      assert.equal(calls.filter(name => name === 'video.render').length, 1)
    }
  }
})

for (const recovery of ['retained', 'image', 'higgsfield-job', 'higgsfield-model', 'higgsfield-unconfirmed', 'prepared', 'prepared-submitted', 'prepared-reference',
  'uploading', 'uploaded', 'uploaded-observed', 'prepared-observed', 'observed-content', 'observed-claim'])
test(`Video Studio restores exact project operands and refuses overwrite or inconsistent recovery: ${recovery}`, {timeout: 60000}, async t => {
  const restore = await readFile(new URL('../bundles/video-studio/restore_project.md', import.meta.url), 'utf8')
  const witness = `---
name: restore_witness
description: Restore retained work once without any generation tool.
language: javascript
tools: [restore_project, machine.instance.state.read]
---
export default async (input, tools) => {
  let invalid, repeated;
  try { await tools.restore_project({}) } catch (error) { invalid = String(error) }
  const empty = await tools["machine.instance.state.read"]({key: 'project'});
  const result = await tools.restore_project({});
  try { await tools.restore_project({}) } catch (error) { repeated = String(error) }
  return {invalid, repeated, empty: empty.value ?? null, result, saved: await tools["machine.instance.state.read"]({key: 'project'})};
}`
  let checks = 0, contextReads = 0, invalidChecks = 0
  let project: any
  const invalidProject = () => ({...project, pending: recovery === 'image' ? {...project.pending, index: 50} : recovery === 'retained' ? {kind: 'clip'} : {...project.pending,
    higgsfield: {...project.pending.higgsfield, ...(recovery === 'higgsfield-job' ? {jobId: 'another-job'}
      : recovery === 'higgsfield-model' ? {model: 'another-model'} : recovery === 'prepared-submitted' ? {submission: {id: 'unknown'}}
      : recovery === 'prepared-reference' ? {uploadReceipt: {accepted: true, status: 200, file: project.character}}
      : recovery === 'uploading' ? {upload: {...project.pending.higgsfield.upload, method: 'POST'}}
      : recovery === 'uploaded' ? {uploadReceipt: null}
      : recovery === 'observed-content' ? {uploadObservation: {...project.pending.higgsfield.uploadObservation, file: project.character}}
      : recovery.includes('observed') || recovery === 'observed-claim' ? {uploadObservation: {...project.pending.higgsfield.uploadObservation, bytes: 23}}
      : {phase: 'submitting', jobId: null})}}})
  const machine = await compose(new MemoryStore(), machine => {
    const bindings: Binding[] = [...instanceTools(machine), {id: "machine.context.read", version: 'controlled', tool: {
      definition: {name: "machine.context.read", description: 'Original frozen conversation message'},
      execute: async () => ({isError: false, content: {messages: [{content: {operation: 'restore_project', source: 'Original execution and exact successful outcomes',
        project: ++contextReads === 1 ? invalidProject() : project}}]}})}}, {id: "files.read", version: 'controlled', tool: {
      definition: {name: "files.read", description: 'Metadata for the explicit original operand'},
      execute: async input => {checks++; if (contextReads === 1) invalidChecks++; return {isError: false, content: await machine.value((input as any).file.$ref)}}}}]
    const {routines} = composeRoutines([restore, witness].map(parseRoutine), new ModelCatalog([]), bindings,
      [...bindings.map(binding => binding.id), 'restore_project'], new Map(), false, new Map(), evaluator)
    return [...bindings, ...routines.map(routine => routine.binding)]
  }, 2)
  t.after(() => machine.close())
  project = {format: 'video-studio/2', brief: 'Original abstract city', seconds: 6, visualMode: 'image_to_video', musicMode: 'once',
    plan: {title: 'City', style: 'Cyberpunk', character: 'Amber knot', music: 'Instrumental', shots: [{seconds: 6, image: 'City', motion: 'Pan', caption: 'City wakes'}]},
    music: {$ref: await machine.retain({mediaType: 'audio/mpeg', bytes: 10})}, character: {$ref: await machine.retain({mediaType: 'image/jpeg', bytes: 20})},
    shots: [], edits: [], reviews: [], generations: [{role: 'reference', result: {billingUnknown: true, receipt: {$ref: await machine.retain('original incomplete counters')}}}]}
  if (recovery === 'image') project.pending = {kind: 'image', role: 'frame', index: 0,
    image: {profile: 'sunburst_final', request: {prompt: 'Original image request', reference: project.character}}}
  else if (recovery !== 'retained') {
    project.videoProvider = {kind: 'higgsfield', connection: 'higgsfield.mcp', model: 'kling3_0', maxCredits: 20}
    project.higgsfieldCredits = 9
    project.pending = {kind: 'clip', role: 'clip', index: 0, higgsfield: {phase: 'collecting', jobId: 'original-job',
      model: 'kling3_0', request: {params: {model: 'kling3_0'}}, reference: project.character,
      submission: {id: 'original-job', model: 'kling3_0', status: 'pending'}, quote: {credits_exact: 9}}}
  }
  if (recovery.startsWith('prepared') || recovery.startsWith('upload') || recovery.startsWith('observed')) {
    const metadata = {mediaType: 'image/png', bytes: 22, sha256: 'sha256:' + 'a'.repeat(64)}
    const reference = {$ref: await machine.retain(metadata)}
    project.pending.higgsfield = {phase: 'prepared', model: 'kling3_0', reference, mediaId: 'original-upload',
      uploadReceipt: {accepted: true, status: 200, file: reference},
      request: {params: {model: 'kling3_0', prompt: 'Original shot', duration: 6, count: 1, use_unlim: false}}}
    const operation = project.pending.higgsfield
    if (recovery.startsWith('upload')) {
      operation.phase = recovery === 'uploading' ? 'uploading' : 'uploaded'
      operation.upload = {method: 'PUT', media_id: 'original-upload', content_type: 'image/png',
        url: 'https://media.example.com/original.png', upload_url: 'https://upload.example.com/original'}
      delete operation.mediaId
    }
    if (recovery.includes('observed')) {
      operation.uploadObservation = {...metadata, file: {$ref: await machine.retain({...metadata, filename: 'downloaded.png'})}}
      delete operation.uploadReceipt
    }
    if (recovery === 'uploading') delete operation.uploadReceipt
  }
  const id = await machine.start('restore_witness', {project, source: 'Original execution and exact successful outcomes'}, machine.targets.map(target => target.id),
    {calls: 30, steps: 120, concurrency: 2, deadline: Date.now() + 45000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any
  assert.ok(result.invalid); assert.ok(result.repeated); assert.equal(result.empty, null)
  assert.deepEqual(result.saved.value, project)
  assert.equal(result.result.generated, false)
  assert.equal(checks - invalidChecks, recovery === 'retained' ? 2 : recovery.includes('observed') ? 4 : 3)
})

for (const boundary of ['authorized', 'stale', 'active', 'video'])
test(`Video Studio retains unknown image effects before an explicit replacement: ${boundary}`, {timeout: 30000}, async t => {
  const replacement = await readFile(new URL('../bundles/video-studio/replace_pending_image.md', import.meta.url), 'utf8')
  const witness = `---
name: witness
description: Explicit replacement boundary
language: javascript
tools: [machine.instance.state.read, machine.instance.state.write, replace_pending_image]
---
export default async (input, tools) => {
  const saved = await tools["machine.instance.state.write"]({key: 'project', version: 0, value: input.project});
  let result, error;
  try {result = await tools.replace_pending_image({version: input.stale ? 0 : saved.version, reason: 'User explicitly authorized a separate replacement'});}
  catch (failure) {error = String(failure)}
  return {result: result ?? null, error: error ?? null, saved: await tools["machine.instance.state.read"]({key: 'project'})};
}`
  const machine = await compose(new MemoryStore(), machine => {
    const bindings: Binding[] = [...instanceTools(machine), {id: "machine.context.read", version: 'controlled', tool: {
      definition: {name: "machine.context.read", description: 'Original caller work'}, execute: async () => ({isError: false,
        content: {values: {'$.parent.calls': boundary === 'active' ? [{name: 'video_studio', status: 'running'}] : []}}})}}]
    const {routines} = composeRoutines([replacement, witness].map(parseRoutine), new ModelCatalog([]), bindings,
      [...bindings.map(binding => binding.id), 'replace_pending_image'], new Map(), false, new Map(), evaluator)
    return [...bindings, ...routines.map(routine => routine.binding)]
  }, 2)
  t.after(() => machine.close())
  const project = {music: 'original music', shots: ['original clip'], generations: [{role: 'music', result: {billingUnknown: true}}],
    pending: {kind: boundary === 'video' ? 'clip' : 'image', role: 'frame', index: 1,
      image: {profile: 'sunburst_final', request: {prompt: 'Original unresolved image'}}}}
  const id = await machine.start('witness', {project, stale: boundary === 'stale'}, machine.targets.map(target => target.id),
    {calls: 20, steps: 80, concurrency: 2, deadline: Date.now() + 20000})
  const outcome = await machine.run(id); assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any
  if (boundary !== 'authorized') {assert.ok(result.error); assert.deepEqual(result.saved.value, project); return}
  assert.equal(result.result.generated, false); assert.equal(result.error, null)
  assert.deepEqual(result.saved.value.shots, project.shots); assert.equal(result.saved.value.music, project.music)
  assert.deepEqual(result.saved.value.generations.slice(0, 1), project.generations)
  assert.equal(result.saved.value.pending, null)
  const original = result.saved.value.generations[1]
  assert.deepEqual(original.request, project.pending.image)
  assert.equal(original.outcome.status, 'unknown'); assert.equal(original.outcome.content.billingUnknown, true)
  assert.ok(original.replacement.version > 0)
})
