import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {compose} from '../composition/compose.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {instanceTools} from '../composition/instance.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import type {Binding} from '../machine/control/step.ts'

for (const failure of [false, true, 'character']) test(`reference planning receives actual frames before generation (failure: ${failure})`, async t => {
  const sources = await Promise.all(['main', 'plan'].map(name => readFile(new URL('../bundles/video-studio/' + name + '.md', import.meta.url), 'utf8')))
  const events: string[] = [], image = Buffer.from('controlled JPEG payload').toString('base64')
  const machine = await compose(new MemoryStore(), machine => {
    const tool = (id: string, execute: (input: any) => any): Binding => ({id, version: 'controlled',
      tool: {definition: {name: id, description: 'Controlled reference witness'}, execute: async input => ({isError: false, content: await execute(input)})}})
    const bindings = [...instanceTools(machine),
      tool('higgsfield_clip', () => {throw Error('Unexpected provider change')}),
      tool('higgsfield_preflight', () => {throw Error('Unexpected provider preflight')}),
      tool('video.sample', async input => {events.push('sample'); if (failure) throw Error('Original decoder failure'); return {
        source: input.file, mediaType: 'video/mp4', seconds: 40, contact: {$ref: await machine.retain('contact')}, samples: [{cell: 1, seconds: 20}]}}),
      tool('read_file', input => input.length ? {base64: image} : {mediaType: failure === 'character' ? 'video/mp4' : 'image/jpeg', bytes: Buffer.from(image, 'base64').length}),
      tool('design_film', input => {
        events.push('design')
        assert.equal(input.parts[1].raw, image)
        assert.equal(input.parts[1].mediaType, 'image/jpeg')
        const original = JSON.parse(input.parts[0].text)
        assert.equal(original.durationSeconds, 6)
        assert.equal(original.references[0].samples[0].seconds, 20)
        return {title: 'Observed reference', character: 'Motif', style: 'Visible palette', music: 'Instrumental',
          referenceObservations: 'Controlled visible palette; audio and motion unassessed', shots: [{seconds: 6, image: 'Motif', motion: 'Pan', caption: 'Light'}]}
      }),
      tool('video.music', async () => {events.push('music'); return {assets: [{file: {$ref: await machine.retain('music')}}]}}),
      tool('video.clip', async () => ({assets: [{file: {$ref: await machine.retain('clip')}}]})),
      tool('video.probe', () => ({streams: [{codec_type: 'audio'}], format: {duration: '10'}})),
      tool('video.render', async () => ({file: {$ref: await machine.retain('edit')}, contact: {$ref: await machine.retain('contact')}, seconds: 6, samples: []})),
      tool('inspect_edit', () => ({verdict: 'accept', replace: -1, observations: 'Controlled', instruction: ''})),
      tool('prepare_image', () => {throw Error('Unexpected image selection')}), tool('generate_image', () => {throw Error('Unexpected image')}), tool('video.collect', () => {throw Error('Unexpected collection')})]
    const routines = composeRoutines(sources.map(parseRoutine), new ModelCatalog([]), bindings,
      [...bindings.map(b => b.id), 'video_studio', 'plan_film'], new Map(), false, new Map(), evaluator).routines
    return [...bindings, ...routines.map(r => r.binding)]
  }, 2)
  t.after(() => machine.close())
  const file = {$ref: await machine.retain('original video')}
  const id = await machine.start('video_studio', {brief: 'Use the attached visual style', durationSeconds: 6, visualMode: 'text_to_video',
    ...(failure === 'character' ? {reference: file} : {references: [file]}), plan: {title: 'Unobserved guessed direction'}}, machine.targets.map(t => t.id),
  {calls: 80, steps: 240, concurrency: 2, deadline: Date.now() + 30000})
  const result = await machine.run(id)
  if (failure) {assert.notEqual(result.status, 'completed'); assert.deepEqual(events, failure === 'character' ? [] : ['sample'])}
  else {
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.deepEqual(events, ['sample', 'design', 'music'])
    const project = (result.content as any).project
    assert.equal(project.character, null)
    assert.deepEqual(project.plan.references[0].file, file)
    assert.equal(project.plan.title, 'Observed reference')
  }
})
