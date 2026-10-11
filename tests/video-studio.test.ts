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
import type {Json} from '../machine/memory/value.ts'

for (const scenario of [
  {name: 'new film', durations: [6, 6, 6, 6, 6, 6], reuse: 0, images: true},
  {name: '47-second edit with supplied assets', durations: [4, 8, 3, 6, 8, 7, 8, 3], reuse: 2, images: false},
  {name: '60-second film with detailed scene instructions and full contact sheets', durations: Array<number>(10).fill(6), reuse: 0, images: true, detailed: true},
  {name: '125-second edit', durations: [...Array<number>(15).fill(8), 5], reuse: 3, images: false},
]) test(`the authored video agent preserves duration and unrelated sources during revision: ${scenario.name}`, {timeout: 60000}, async t => {
  const source = await readFile(new URL('../bundles/video-studio/main.md', import.meta.url), 'utf8')
  const revision = await readFile(new URL('../bundles/video-studio/revise_shot.md', import.meta.url), 'utf8')
  const inspectEdit = await readFile(new URL('../bundles/video-studio/inspect_edit.md', import.meta.url), 'utf8')
  const witness = '---\nname: witness\ndescription: Create and explicitly revise one existing scene in the same conversation instance.\nlanguage: javascript\ntools: [video_studio, revise_shot]\n---\nexport default async (input, tools) => {const result = await tools.video_studio(input); const manual = await tools.revise_shot({index: 0, instruction: "Adjust only the first scene"}); return {...result, manual}}'
  const renders: any[] = [], generations: string[] = [], clipSeconds: number[] = []
  const seconds = scenario.durations.reduce((sum, duration) => sum + duration, 0)
  const plan = {title: 'Witness', style: 'Style', character: 'Character', music: 'Music',
    shots: scenario.durations.map((seconds, index) => ({seconds, image: 'Frame ' + index + ('detailed' in scenario ? 'Keep the luminous motif consistent in the rainy city. '.repeat(24) : ''), motion: 'Motion ' + index + ('detailed' in scenario ? 'Slow restrained camera movement. '.repeat(12) : ''), caption: 'Caption ' + index}))}
  const contact = 'detailed' in scenario ? Buffer.alloc(128 * 1024, 1).toString('base64') : 'AQ=='
  let reviews = 0
  const machine = await compose(new MemoryStore(), machine => {
    const tool = (name: string, execute: (input: any) => Promise<Json> | Json): Binding => ({id: name, version: 'controlled',
      tool: {definition: {name, description: 'Controlled composition witness'}, execute: async input => ({isError: false, content: await execute(input)})}})
    const asset = async (kind: string) => {generations.push(kind); return {assets: [{file: {$ref: await machine.retain(kind + generations.length)}}]}}
    const bindings = [
      ...instanceTools(machine),
      tool('higgsfield_clip', () => {throw Error('Unexpected video provider change')}),
      tool('higgsfield_preflight', () => {throw Error('Unexpected provider preflight')}),
      tool('plan_film', input => {assert.equal(input.durationSeconds, seconds); return plan}),
      tool('prepare_image', input => ({profile: 'sunburst_final', request: {prompt: input.prompt, ...(input.reference ? {reference: input.reference} : {})}})),
      tool('generate_image', async () => {const result = await asset('image'); return {file: result.assets[0]!.file}}),
      ...['clip', 'music'].map(kind => tool('video.' + kind, input => {if (kind === 'clip') clipSeconds.push(input.seconds); return asset(kind)})),
      tool('video.collect', () => {throw Error('Unexpected collection')}),
      tool('video.probe', () => ({streams: [{codec_type: 'audio'}], format: {duration: String(seconds + 4)}})),
      tool('video.render', async input => {renders.push(input); assert.equal(input.shots.reduce((sum: number, shot: any) => sum + shot.seconds, 0), seconds);
        return {file: {$ref: await machine.retain('edit-' + renders.length)}, contact: {$ref: await machine.retain('contact')}, seconds,
          samples: [{cell: 1, seconds: 1, shot: 0}, {cell: 2, seconds: scenario.durations[0]! + scenario.durations[1]! + 1, shot: 2}]}}),
      tool('read_file', input => input.length ? {base64: contact} : {bytes: Buffer.from(contact, 'base64').length}),
      tool('review_film', input => {
        assert.equal(input.parts[1].mediaType, 'image/jpeg')
        assert.equal(input.parts[1].raw, contact, 'Review receives actual media representation, not a file name')
        assert.equal(JSON.parse(input.parts[0].text).samples[1].shot, 2)
        reviews++
        return reviews === 1 ? {verdict: 'revise', replace: 2, observations: 'Controlled visible defect', instruction: 'Repair shot 3'}
          : {verdict: 'accept', replace: -1, observations: 'Controlled revision accepted', instruction: ''}
      }),
    ]
    const {routines} = composeRoutines([source, revision, inspectEdit, witness].map(parseRoutine), new ModelCatalog([]), bindings,
      [...bindings.map(value => value.id), 'video_studio', 'revise_shot', 'inspect_edit'], new Map(), false, new Map(), evaluator)
    return [...bindings, ...routines.map(routine => routine.binding)]
  }, 2)
  t.after(() => machine.close())
  const permissions = machine.targets.map(target => target.id)
  const supplied = await Promise.all(plan.shots.slice(0, scenario.reuse).map(async (shot, index) => ({index, seconds: shot.seconds, caption: shot.caption,
    file: {$ref: await machine.retain('supplied-shot-' + index)}})))
  const id = await machine.start('witness', {brief: 'Controlled variable-duration composition', durationSeconds: seconds,
    visualMode: scenario.images ? 'image_to_video' : 'text_to_video',
    ...(scenario.reuse ? {music: {$ref: await machine.retain('supplied-music')}, shots: supplied} : {})}, permissions,
    {calls: 160, steps: 640, concurrency: 2, deadline: Date.now() + 45000})
  const result = await machine.run(id)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(renders.length, 3)
  assert.deepEqual(renders[0].music, renders[1].music)
  for (let index = 0; index < plan.shots.length; index++) {
    if (index === 2) assert.notDeepEqual(renders[0].shots[index].file, renders[1].shots[index].file)
    else assert.deepEqual(renders[0].shots[index], renders[1].shots[index])
  }
  assert.deepEqual(renders[0].shots.slice(0, scenario.reuse).map((shot: any) => shot.file), supplied.map(shot => shot.file))
  assert.deepEqual(renders[1].music, renders[2].music)
  assert.notDeepEqual(renders[1].shots[0].file, renders[2].shots[0].file)
  assert.deepEqual(renders[1].shots.slice(1), renders[2].shots.slice(1), 'An explicit scene correction keeps every other retained source')
  const newClips = plan.shots.length - scenario.reuse + 2
  assert.equal(generations.filter(kind => kind === 'music').length, scenario.reuse ? 0 : 1)
  assert.equal(generations.filter(kind => kind === 'clip').length, newClips)
  assert.equal(generations.filter(kind => kind === 'image').length, scenario.images ? newClips + 1 : 0)
  assert.deepEqual(clipSeconds, [...plan.shots.slice(scenario.reuse), plan.shots[2]!, plan.shots[0]!].map(shot => [4, 6, 8].find(duration => duration >= shot.seconds)))
  const dispatched = generations.length
  assert.deepEqual(await machine.run(id), result)
  assert.equal(generations.length, dispatched, 'Inspecting completed work cannot repeat a paid operation')
  const project = (result.content as any).project
  assert.equal(project.edits.length, 2); assert.equal(project.reviews.length, 2)
})
