import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile, mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compose} from '../composition/compose.ts'
import {loadComposition} from '../composition/native.ts'
import {instanceTools} from '../composition/instance.ts'
import {buildComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import type {Binding} from '../machine/control/step.ts'
import {RetryClock} from './helpers.ts'
import {higgsfieldJobs} from '../components/higgsfield/jobs.ts'

// Runs the shipped worker, its authored provider module and Native's actual
// directly offered Tool contracts. Only external services and media encoding are
// controlled here; real transport/media qualification is a separate journey.
for (const scenario of ['text', 'image', 'input-preview', 'final-input-preview', 'foreign-job', 'foreign-model', 'seedance', 'invalid-bool', 'invalid-parameter', 'missing-upload', 'unknown-upload', 'recovered-upload', 'mismatched-upload', 'unknown-submit', 'failed-job', 'collect-failure', 'credit-cap', 'preset', 'preset-quote-failure', 'preset-repeated', 'preset-contradictory', 'preset-unadvertised', 'preset-with-job'] as const)
test(`Higgsfield film uses captured resources and original jobs: ${scenario}`, {timeout: 60000}, async t => {
  // This witness checks retained jobs and effects, not real-time admission.
  // Keep the existing outer timeout, with Control's clock owned by the fixture.
  const clock = new RetryClock()
  const names = ['main.md', 'higgsfield_clip.md', 'higgsfield_preflight.md', 'higgsfield.mjs', 'revise_shot.md']
  const sources = await Promise.all(names.map(async path => ({path, content: await readFile(new URL('../bundles/video-studio/' + path, import.meta.url), 'utf8')})))
  sources.push({path: 'witness.md', content: `---
name: witness
description: Create, inspect and continue one exact film inside its original instance.
language: javascript
tools: [video_studio, revise_shot, machine.instance.state.read]
---
export default async (input, tools) => {
  let first = null, error = null, continued = null, recoveryError = null, revised = null;
  try {first = await tools.video_studio(input)} catch (failure) {error = String(failure)}
  const held = (await tools["machine.instance.state.read"]({key: 'project'})).value;
  if (error && held) {
    try {continued = await tools.video_studio({brief: input.brief, resume: true})} catch (failure) {recoveryError = String(failure)}
  }
  if (first) revised = await tools.revise_shot({index: 0, instruction: 'Keep the scene; shift to a lower camera angle'});
  return {first, error, held, continued, recoveryError, revised};
}`})
  const images = scenario.startsWith('preset') || ['image', 'input-preview', 'final-input-preview', 'missing-upload', 'unknown-upload', 'recovered-upload', 'mismatched-upload'].includes(scenario)
  const directory = scenario === 'image' ? await mkdtemp(join(tmpdir(), 'berry-higgsfield-film-')) : undefined
  const calls: string[] = [], requests: any[] = [], renders: any[] = []
  const jobs = new Map<string, number>()
  const quotes: any[] = []
  let quoteFailure = scenario === 'preset-quote-failure'
  let statusFailure = scenario === 'collect-failure'
  const seedance = scenario === 'seedance' || scenario === 'invalid-bool'
  const model = {id: seedance ? 'seedance_2_5' : 'kling3_0', output_type: 'video', parameters: seedance ? [
    {name: 'duration', type: 'number', min: 4, max: 30}, {name: 'mode', type: 'string', options: ['t2v', 'omni_reference']},
    {name: 'generate_audio', type: 'bool'}, {name: 'draft', type: 'bool'}] : [
    {name: 'duration', type: 'number', min: 3, max: 15}, {name: 'mode', type: 'string', options: ['std', 'pro']},
    {name: 'sound', type: 'string', options: ['on', 'off']}],
  aspect_ratios: ['16:9'], medias: [{type: 'image', roles: ['start_image']}]}
  const open = () => compose(directory ? join(directory, 'machine.sqlite') : new MemoryStore(), machine => {
    const tool = (id: string, run: (input: any) => any): Binding => ({id, version: 'controlled', tool: {
      definition: {name: id, description: 'Controlled external boundary'},
      execute: async input => {calls.push(id); return {isError: false, content: await run(input)}}}})
    const file = async (value: string) => ({$ref: await machine.retain(value)})
    const wire = (value: any) => ({parts: [{text: JSON.stringify(value)}]})
    const names = ['models_explore', 'generate_video', 'jobs_wait', 'media_upload', 'media_confirm']
    const provider = async (name: string, args: any) => {
      calls.push('provider:' + name)
      let output: any
      if (name === 'models_explore') output = model
      else if (name === 'media_upload') output = {uploads: [{method: 'PUT', media_id: 'uploaded-reference',
        upload_url: 'https://upload.example.com/original', url: 'https://media.example.com/original.png', content_type: 'image/png'}]}
      else if (name === 'media_confirm') {
        assert.equal(args.media_id, 'uploaded-reference'); output = {results: [{media_id: args.media_id, status: 'uploaded'}]}
      } else if (name === 'generate_video') {
        assert.equal(args.params.model, model.id); assert.equal(args.params.use_unlim, false)
        if (seedance) {assert.equal(args.params.generate_audio, false); assert.equal(args.params.draft, false)}
        if (images) assert.deepEqual(args.params.medias, [{value: 'uploaded-reference', role: 'start_image'}])
        if (args.params.get_cost) {
          quotes.push(args)
          if (scenario.startsWith('preset') && (!args.params.declined_preset_id || scenario === 'preset-repeated'))
            output = {notice: {type: 'preset_recommendation', data: {preset: {id: 'original-preset'},
              retry_literal_with: {declined_preset_id: scenario === 'preset-contradictory' ? 'another-preset' : 'original-preset'},
              use_preset_with: {model: 'higgsfield_preset', preset_id: 'original-preset'}}},
              ...(scenario === 'preset-with-job' ? {results: [{id: 'unexpected-job'}]} : {})}
          else {
            if (quoteFailure) {quoteFailure = false; throw Error('Read-only quote reply lost after literal decision was retained')}
            output = {cost: {credits: 2, credits_exact: 2}}
          }
        }
        else {
          requests.push(args)
          if (scenario === 'unknown-submit') throw Error('Original submission reply lost')
          const id = 'original-job-' + requests.length; jobs.set(id, 0)
          output = {results: [{id, model: model.id, type: 'video', status: 'queued'}]}
        }
      } else if (name === 'jobs_wait') {
        const jobId = args.jobs[0].job_id;
        assert.ok(jobs.has(jobId), 'Only the original admitted job is observed')
        if (statusFailure) {statusFailure = false; throw Error('Original status observation failed')}
        const observed = jobs.get(jobId)!; jobs.set(jobId, observed + 1)
        const preview = scenario === 'final-input-preview' || scenario === 'input-preview' && !observed
        output = {jobs: [{index: 0, job_id: scenario === 'foreign-job' ? 'different-job' : jobId,
          model: scenario === 'foreign-model' ? 'different-model' : model.id, type: preview ? 'image' : 'video',
          status: scenario === 'failed-job' ? 'failed' : observed || scenario === 'final-input-preview' ? 'completed' : 'in_progress',
          ...(preview ? {result_url: 'https://image.example.com/input.png'}
            : observed ? {result_url: 'https://video.example.com/' + jobId + '.mp4'} : {})}]}
      } else throw Error('Unexpected provider operation: ' + name)
      return wire(output)
    }
    const definition = (name: string) => ({name, description: 'Controlled provider operation', input: {type: 'object' as const, document: JSON.stringify({type: 'object', properties: {params: {type: 'object',
      ...(scenario === 'preset-unadvertised' ? {} : {anyOf: [{properties: {declined_preset_id: {type: 'string'}}}]})}}})}, output: {type: 'object' as const}})
    const mcp: Binding = {id: 'studio-higgsfield.mcp', version: 'controlled', tool: {
      definition: {name: 'studio-higgsfield.mcp', description: 'Controlled provider catalog'},
      execute: async () => {throw new Error('Select a provider operation')}, catalog: {
        list: () => names.map(name => ({name: 'higgsfield/' + name, selection: name, definition: definition(name)})),
        resolve: (name, selected) => names.includes(name) ? {definition: selected, execute: async args => ({isError: false, content: await provider(name, args)})} : undefined,
      }}}
    const bindings = [...instanceTools(machine), higgsfieldJobs(mcp, clock),
      ...(scenario === 'missing-upload' ? [] : [tool("web.upload", input => {
        assert.ok(input.file.$ref)
        if (['unknown-upload', 'recovered-upload', 'mismatched-upload'].includes(scenario)
          && calls.filter(name => name === "web.upload").length === 1) throw Error('Upload reply lost after original dispatch')
        return {accepted: true, status: 200}
      })]),
      tool("web.download", async input => {
        if (input.url === 'https://media.example.com/original.png') {
          if (scenario === 'unknown-upload') throw Error('Original uploaded object is still unavailable')
          return {file: await file('observed-original-upload'), mediaType: 'image/png', bytes: 100,
            sha256: 'sha256:' + (scenario === 'mismatched-upload' ? 'b' : 'a').repeat(64)}
        }
        return {file: await file(input.url), mediaType: 'video/mp4'}
      }),
      tool("files.read", () => ({mediaType: 'image/png', filename: 'frame.png', bytes: 100, sha256: 'sha256:' + 'a'.repeat(64)})),
      tool('plan_film', () => {throw Error('Supplied plan must remain exact')}),
      tool('prepare_image', input => ({request: input})), tool('generate_image', async () => ({file: await file('generated-frame-' + calls.length)})),
      tool('video.clip', () => {throw Error('Higgsfield selection cannot fall back to another provider')}),
      tool('video.collect', () => {throw Error('Another provider cannot collect this job')}),
      tool('video.music', async () => ({assets: [{file: await file('original-music')}]})),
      tool('video.probe', () => ({streams: [{codec_type: 'audio'}], format: {duration: '30'}})),
      tool('video.render', async input => {renders.push(input); return {file: await file('edit-' + renders.length), contact: await file('contact'), seconds: 8}}),
      tool('inspect_edit', () => ({verdict: 'accept', replace: -1, observations: 'Controlled', instruction: ''}))]
    const grants = bindings.map(binding => binding.id).concat('video_studio', 'revise_shot', 'higgsfield_clip', 'higgsfield_preflight')
    const {memory, root} = importBundle(buildComposition(sources, 'witness', [], grants))
    const prepared = loadComposition(ref => memory.get(ref), root, new ModelCatalog([]), bindings, grants, evaluator, false)
    return [...new Map([...bindings, ...prepared.bindings].map(binding => [binding.id, binding])).values()]
  }, 3, {clock})
  let machine = await open()
  t.after(async () => {await machine.close(); if (directory) await rm(directory, {recursive: true, force: true})})
  const plan = {title: 'Film', style: 'Restrained cinematic light', character: 'Amber motif', music: 'Instrumental cue',
    shots: [{seconds: 2, image: 'Wide city', motion: 'Slow pan', caption: 'Начало'}, {seconds: 6, image: 'Close motif', motion: 'Slow approach', caption: 'Свет'}]}
  const id = await machine.start('witness', {brief: 'Сделай 8-секундный фильм', durationSeconds: 8, plan,
    visualMode: images ? 'image_to_video' : 'text_to_video',
    videoProvider: {kind: 'higgsfield', connection: 'studio-higgsfield.mcp', model: model.id, maxCredits: scenario === 'credit-cap' ? 3 : 20,
      parameters: seedance ? {mode: 't2v', generate_audio: scenario === 'invalid-bool' ? 'false' : false, draft: false}
        : {mode: 'pro', sound: scenario === 'invalid-parameter' ? true : 'off'}}}, machine.targets.map(target => target.id),
  {calls: 600, steps: 1800, concurrency: 3, deadline: clock.now() + 45000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const value = outcome.content as any
  if (scenario === 'invalid-parameter' || scenario === 'invalid-bool' || scenario === 'missing-upload') {
    assert.ok(value.error); assert.equal(value.first, null); assert.equal(value.held, null)
    assert.equal(calls.filter(name => name === 'video.music' || name === 'generate_image' || name === 'provider:generate_video').length, 0)
  } else if (scenario === 'unknown-upload' || scenario === 'mismatched-upload') {
    assert.ok(value.error); assert.ok(value.recoveryError)
    assert.equal(value.held.pending.higgsfield.phase, 'uploading')
    assert.equal(calls.filter(name => name === "web.upload").length, 1)
    assert.equal(calls.filter(name => name === 'provider:media_confirm').length, 0)
    assert.equal(requests.length, 0); assert.equal(renders.length, 0)
  } else if (scenario === 'recovered-upload') {
    assert.ok(value.error); assert.equal(value.recoveryError, null)
    assert.equal(value.held.pending.higgsfield.phase, 'uploading')
    assert.ok(value.continued); assert.equal(value.continued.project.pending, null)
    assert.equal(requests.length, 2); assert.equal(renders.length, 1)
    // One uncertain PUT for the first shot, one ordinary PUT for the second.
    assert.equal(calls.filter(name => name === "web.upload").length, 2)
    assert.equal(calls.filter(name => name === 'provider:media_upload').length, 2)
    assert.equal(calls.filter(name => name === 'provider:media_confirm').length, 2)
  } else if (['final-input-preview', 'foreign-job', 'foreign-model'].includes(scenario)) {
    assert.ok(value.error); assert.ok(value.recoveryError)
    assert.equal(requests.length, 1); assert.equal(value.held.pending.higgsfield.phase, 'submitting')
    assert.equal(calls.filter(name => name === "web.download").length, 0)
    assert.equal(renders.length, 0)
  } else if (scenario === 'failed-job') {
    assert.ok(value.error); assert.ok(value.recoveryError)
    assert.equal(requests.length, 1); assert.equal(value.held.pending.higgsfield.phase, 'submitting')
    assert.equal(renders.length, 0)
  } else if (scenario === 'unknown-submit' || scenario === 'collect-failure') {
    assert.ok(value.error); assert.ok(value.recoveryError)
    const trace = await machine.observe(id, {signal: AbortSignal.timeout(5000), limit: 128})
    assert.match(JSON.stringify(trace), /no confirmed job ID/)
    assert.equal(value.held.pending.higgsfield.phase, 'submitting'); assert.equal(requests.length, 1); assert.equal(renders.length, 0)
    assert.equal(value.held.higgsfieldCredits, 2, 'An unknown charge keeps its reservation')
  } else if (['preset-repeated', 'preset-contradictory', 'preset-unadvertised', 'preset-with-job'].includes(scenario)) {
    assert.ok(value.error); assert.ok(value.recoveryError)
    assert.equal(value.held.pending.higgsfield.phase, 'prepared')
    assert.equal(requests.length, 0); assert.equal(renders.length, 0)
    assert.equal(calls.filter(name => name === "web.upload").length, 1)
    assert.equal(quotes.length, scenario === 'preset-repeated' ? 3 : 2, 'No unbounded recommendation loop')
  } else if (scenario === 'credit-cap') {
    assert.ok(value.error); assert.ok(value.recoveryError)
    const trace = await machine.observe(id, {signal: AbortSignal.timeout(5000), limit: 128})
    assert.match(JSON.stringify(trace), /credit allowance/)
    assert.equal(requests.length, 1); assert.equal(value.held.shots.length, 1)
  } else {
    const result = value.first ?? value.continued
    assert.ok(result, JSON.stringify(value)); assert.equal(result.seconds, 8)
    assert.deepEqual(result.project.plan, plan)
    assert.equal(requests.length, scenario === 'preset-quote-failure' ? 2 : 3)
    assert.deepEqual(requests.slice(0, 2).map(input => input.params.duration), [seedance ? 4 : 3, 6])
    assert.equal(calls.filter(name => name === 'video.music').length, 1)
    assert.deepEqual(renders[0].shots.map((shot: any) => shot.seconds), [2, 6])
    if (value.revised) {
      assert.deepEqual(renders[0].music, renders[1].music)
      assert.deepEqual(renders[0].shots[1], renders[1].shots[1])
      assert.notDeepEqual(renders[0].shots[0].file, renders[1].shots[0].file)
    }
    assert.equal(calls.filter(name => name === "web.upload").length, images ? requests.length : 0)
    if (scenario.startsWith('preset')) {
      for (const request of requests) {
        assert.equal(request.params.declined_preset_id, 'original-preset')
        assert.equal(request.params.preset_id, undefined)
        const original = quotes.find(quote => quote.params.prompt === request.params.prompt && !quote.params.declined_preset_id)
        assert.ok(original)
        const {get_cost, ...literal} = original.params
        assert.deepEqual(request.params, {...literal, declined_preset_id: 'original-preset'})
      }
      if (scenario === 'preset-quote-failure') {
        assert.equal(value.held.pending.higgsfield.presetDecision.choice, 'literal')
        assert.equal(value.held.pending.higgsfield.request.params.declined_preset_id, 'original-preset')
      }
    }
    const dispatched = calls.length
    if (directory) {await machine.close(); machine = await open()}
    assert.deepEqual(await machine.run(id), outcome); assert.equal(calls.length, dispatched)
  }
})
