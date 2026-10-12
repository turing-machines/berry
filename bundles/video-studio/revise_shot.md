---
name: revise_shot
description: Replace one requested shot, retain other sources, render a new edit and preserve the earlier versions.
language: javascript
input:
  type: object
  properties:
    index:
      type: integer
      minimum: 0
    instruction:
      type: string
  required: [index, instruction]
  additionalProperties: false
tools:
  - machine.instance.state.read
  - machine.instance.state.write
  - prepare_image
  - generate_image
  - higgsfield_clip
  - video.clip
  - video.render
  - inspect_edit
next:
  select: $.output.decision
  cases:
    continue: video_studio
    completed: null
  input: $.output.request
---
export default async function (input, tools) {
  const saved = await tools["machine.instance.state.read"]({key: 'project'}), project = saved.value
  if (!project?.edits?.length || !project.shots?.[input.index] || typeof input.instruction !== 'string' || !input.instruction.trim())
    throw new Error('A revision requires one existing shot and a nonempty correction')
  const plan = project.plan, shot = plan.shots[input.index]
  if (project.pending) throw new Error('Inspect the original pending generation before a new revision')
  let version = saved.version
  project.generations ??= []
  project.automaticRevisionUsed = true
  const save = async () => {version = (await tools["machine.instance.state.write"]({key: 'project', version, value: project})).version}
  const generate = async (kind, args) => {
    const higgsfield = kind === 'clip' && project.videoProvider?.kind === 'higgsfield'
    const image = kind === 'image' ? await tools.prepare_image({...args, context: {brief: project.brief, role: 'revision-frame', instruction: input.instruction}}) : null
    if (!higgsfield) {
      project.pending = {kind, role: 'revision-' + kind, index: input.index, ...(image ? {image} : {})}
      await save()
    }
    let result
    try {
      if (higgsfield) {
        const advanced = await tools.higgsfield_clip({...args, role: 'revision-clip', index: input.index})
        version = advanced.version; project.pending = advanced.pending; project.higgsfieldCredits = advanced.credits
        result = advanced.result
        if (result.pending) return null
      } else result = await tools[image ? 'generate_image' : 'video.' + kind](image ?? args)
    }
    catch (error) {
      if (higgsfield) throw error
      if (error.outcome) {
        project.generations.push({role: 'revision-' + kind, index: input.index, outcome: error.outcome})
        if (kind === 'clip' && error.outcome.content?.job?.$ref) project.pending.job = error.outcome.content.job
        await save()
      }
      throw error
    }
    project.generations.push({role: 'revision-' + kind, index: input.index, result})
    const file = kind === 'image' ? result.file : result.assets?.length === 1 ? result.assets[0].file : null
    if (!file?.$ref) {await save(); throw new Error('The original revision returned no single retained asset; inspect the saved outcome before another attempt')}
    if (kind === 'image') project.revisionFrame = file
    else {
      project.shots[input.index] = {...project.shots[input.index], frame: project.revisionFrame ?? null, file}
      project.needsRender = true
    }
    project.pending = null
    await save()
    return file
  }
  await save()
  const imageMode = project.visualMode === 'image_to_video' || !!project.character
  const frame = imageMode ? await generate('image', {prompt: `${plan.style}\n${plan.character}\n${shot.image}\nCorrection: ${input.instruction}\nNo text.`,
    ...(project.character ? {reference: project.character} : {})}) : null
  await generate('clip', {prompt: `${plan.style}\n${plan.character}\n${shot.image}\n${shot.motion}\nCorrection: ${input.instruction}\nNo text or speech.`,
    ...(frame ? {reference: frame} : {}), seconds: project.videoProvider ? project.shots[input.index].seconds : [4, 6, 8].find(seconds => seconds >= project.shots[input.index].seconds)})
  if (project.pending?.higgsfield) return {decision: 'continue', request: {brief: project.brief, resume: true}}
  const rendered = await tools['video.render']({title: plan.title, music: project.music, musicMode: project.musicMode ?? 'once',
    shots: project.shots.map(({file, seconds, caption}) => ({file, seconds, caption}))})
  project.edits.push(rendered)
  project.needsRender = false
  await save()
  const review = await tools.inspect_edit({brief: project.brief, plan, edit: rendered})
  project.reviews.push(review)
  await save()
  return {decision: 'completed', file: rendered.file, contact: rendered.contact, seconds: rendered.seconds, review, revisedShot: input.index}
}
