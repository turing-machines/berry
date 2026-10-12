---
name: video_studio
description: Produce and review one finite original film, retaining every source and revision.
language: javascript
input:
  type: object
  properties:
    brief:
      type: string
    durationSeconds:
      type: integer
      minimum: 1
    resume:
      type: boolean
    reference:
      type: object
      properties:
        $ref: {type: string}
      required: [$ref]
      additionalProperties: false
    references:
      type: array
      maxItems: 4
      items:
        type: object
        properties:
          $ref: {type: string}
        required: [$ref]
        additionalProperties: false
    plan:
      type: object
    music:
      type: object
    musicMode:
      type: string
      enum: [once, loop]
    visualMode:
      type: string
      enum: [image_to_video, text_to_video]
    videoProvider:
      type: object
      description: Explicit Higgsfield video selection from the machine and provider catalogs. Omit to use the prepared video.clip resource. The credit allowance applies to all original and revised video shots; it is separate from USD and music/image charges.
      properties:
        kind: {type: string, const: higgsfield}
        connection: {type: string}
        model: {type: string}
        parameters: {type: object}
        maxCredits: {type: number, minimum: 0}
      required: [kind, connection, model, maxCredits]
      additionalProperties: false
    shots:
      type: array
      items:
        type: object
  required: [brief]
  additionalProperties: false
tools:
  - plan_film
  - files.read
  - inspect_edit
  - prepare_image
  - generate_image
  - higgsfield_clip
  - higgsfield_preflight
  - video.clip
  - video.collect
  - video.music
  - video.probe
  - video.render
  - machine.instance.state.read
  - machine.instance.state.write
next:
  select: $.output.decision
  cases:
    continue: video_studio
    completed: null
  input: $.output.request
---
export default async function (input, tools) {
  const saved = await tools["machine.instance.state.read"]({key: 'project'})
  if (input.resume && !saved.value) throw new Error('There is no saved project to continue')
  if (!input.resume && saved.value) throw new Error('This conversation already has a project; continue it with resume:true or start a new conversation')
  if (input.resume && saved.value.pending && (saved.value.pending.kind !== 'clip' || !saved.value.pending.job?.$ref && !saved.value.pending.higgsfield))
    throw new Error('The original generation has no adopted outcome; inspect that call before continuing. Do not repeat it.')
  if (input.resume) input = {...input, brief: saved.value.brief, plan: saved.value.plan, durationSeconds: saved.value.seconds,
    music: saved.value.music ?? undefined, reference: saved.value.character ?? input.reference,
    visualMode: saved.value.visualMode, musicMode: saved.value.musicMode, shots: saved.value.shots, videoProvider: saved.value.videoProvider}
  if (input.reference && !input.resume) {
    const metadata = await tools['files.read']({file: input.reference, length: 0})
    if (!metadata.mediaType?.startsWith('image/')) throw new Error('The character reference must be an image. Pass style videos in references instead.')
  }
  const plan = input.plan && (!input.references?.length || input.resume) ? input.plan
    : await tools.plan_film({brief: input.brief, ...(input.durationSeconds === undefined ? {} : {durationSeconds: input.durationSeconds}),
      ...(input.references?.length ? {references: input.references} : {}), ...(input.plan ? {direction: input.plan} : {})})
  const images = input.visualMode !== 'text_to_video'
  if (!Array.isArray(plan.shots) || !plan.shots.length) throw new Error('The plan must contain at least one shot')
  if (![plan.title, plan.style, plan.character, plan.music].every(value => typeof value === 'string' && value.trim())
    || plan.shots.some(shot => ![shot.image, shot.motion, shot.caption].every(value => typeof value === 'string' && value.trim())))
    throw new Error('The plan requires complete creative instructions')
  if (plan.shots.some(shot => !Number.isInteger(shot.seconds) || shot.seconds < 1 || shot.seconds > 8))
    throw new Error('Each planned edit must select 1–8 seconds from a generated clip')
  const seconds = plan.shots.reduce((sum, shot) => sum + shot.seconds, 0)
  if (!Number.isSafeInteger(seconds) || input.durationSeconds !== undefined && seconds !== input.durationSeconds)
    throw new Error('The shot timeline must match the requested duration exactly')
  const generationSeconds = shot => input.videoProvider ? shot.seconds : [4, 6, 8].find(duration => duration >= shot.seconds)
  const supplied = input.shots ?? []
  if (!Array.isArray(supplied) || supplied.length > plan.shots.length || supplied.some((shot, index) => shot.index !== index || shot.seconds !== plan.shots[index].seconds || typeof shot.file?.$ref !== 'string'))
    throw new Error('Supplied shots must be a complete source-ordered prefix with retained file operands')
  const musicMode = input.musicMode ?? 'once'
  const project = input.resume ? saved.value : {format: 'video-studio/2', brief: input.brief, seconds, plan, visualMode: input.visualMode ?? 'image_to_video', ...(input.videoProvider ? {videoProvider: input.videoProvider} : {}), character: input.reference ?? null, music: null, musicMode, shots: supplied, edits: [], reviews: [], generations: [], pending: null}
  let version = saved.version
  project.generations ??= []
  const save = async () => {
    const updated = await tools["machine.instance.state.write"]({key: 'project', version, value: project})
    version = updated.version
  }
  const checkpoint = () => ({decision: 'continue', request: {brief: project.brief, resume: true}})
  const generate = async (kind, args, role, index) => {
    const higgsfield = kind === 'clip' && project.videoProvider?.kind === 'higgsfield'
    const original = project.pending?.job
    const image = kind === 'image' ? await tools.prepare_image({...args, context: {brief: project.brief, role}}) : null
    if (!higgsfield) {
      project.pending = {kind, role, ...(index === undefined ? {} : {index}), ...(original ? {job: original} : {}), ...(image ? {image} : {})}
      await save()
    }
    let result
    try {
      if (higgsfield) {
        const advanced = await tools.higgsfield_clip({...args, role, index})
        version = advanced.version; project.pending = advanced.pending; project.higgsfieldCredits = advanced.credits
        result = advanced.result
        if (result.pending) return null
      } else result = await tools[original ? 'video.collect' : image ? 'generate_image' : 'video.' + kind](original ? {job: original} : image ?? args)
    }
    catch (error) {
      if (higgsfield) throw error
      if (error.outcome) {
        project.generations.push({role, ...(index === undefined ? {} : {index}), outcome: error.outcome})
        if (kind === 'clip' && error.outcome.content?.job?.$ref) project.pending.job = error.outcome.content.job
        await save()
      }
      throw error
    }
    project.generations.push({role, ...(index === undefined ? {} : {index}), result})
    const file = kind === 'image' ? result.file : result.assets?.length === 1 ? result.assets[0].file : null
    if (!file?.$ref) {
      await save()
      throw new Error('The original ' + kind + ' call returned no single retained asset. Its result is saved; inspect it before any new attempt.')
    }
    // Retained media and incomplete billing are separate facts. Existing Usage
    // applies the configured monetary policy before every later paid dispatch.
    if (role === 'music') project.music = file
    else if (role === 'reference') project.character = file
    else if (role === 'frame') project.frames = {...project.frames, [index]: file}
    else if (role === 'clip') {
      project.shots.push({index, frame: project.frames?.[index] ?? null, file, seconds: plan.shots[index].seconds, caption: plan.shots[index].caption})
      project.needsRender = true
    } else if (role === 'revision-frame') project.revisionFrame = file
    else if (role === 'revision-clip') {
      project.shots[index] = {...project.shots[index], frame: project.revisionFrame ?? null, file}
      project.needsRender = true
    }
    project.pending = null
    await save()
    return file
  }
  if (project.pending?.job || project.pending?.higgsfield) {
    const pending = project.pending
    if (!['clip', 'revision-clip'].includes(pending.role) || !Number.isInteger(pending.index)
      || pending.index < 0 || pending.index >= plan.shots.length
      || pending.role === 'clip' && pending.index !== project.shots.length)
      throw new Error('The retained operation does not match the pending project position')
    await generate('clip', {}, pending.role, pending.index)
    return checkpoint()
  }
  if (project.videoProvider && !project.higgsfieldModel) {
    project.higgsfieldModel = await tools.higgsfield_preflight({profile: project.videoProvider, shots: plan.shots, images})
  }
  await save()
  if (!project.music) {
    project.music = input.music ?? await generate('music', {prompt: `${plan.music}\nThe selected film lasts ${seconds} seconds. Create an instrumental cue covering at least ${seconds + 2} seconds.`}, 'music')
    await save()
    return checkpoint()
  }
  if (project.soundtrack?.file?.$ref !== project.music.$ref || project.soundtrack.seconds !== seconds || project.soundtrack.mode !== musicMode) {
    const soundtrack = await tools['video.probe']({file: project.music})
    const musicSeconds = Number(soundtrack.format?.duration)
    if (!soundtrack.streams?.some(stream => stream.codec_type === 'audio') || !Number.isFinite(musicSeconds) || musicSeconds <= 0 || musicMode === 'once' && musicSeconds < seconds)
      throw new Error('The soundtrack does not cover the selected duration; supply a longer track or explicitly select loop mode')
    project.soundtrack = {file: project.music, seconds, mode: musicMode, observation: soundtrack}
    await save()
  }
  if (images && !project.character && supplied.length < plan.shots.length) {
    await generate('image', {prompt: `${plan.style}\n${plan.character}\nVisual reference for this film's recurring subject or motif. Follow its described form and environment. Include the described subjects; do not invent additional people. No text.`}, 'reference')
    return checkpoint()
  }
  for (const [index, shot] of plan.shots.entries()) {
    if (index < project.shots.length) continue
    const frame = images ? project.frames?.[index] ?? await generate('image', {prompt: `${plan.style}\n${plan.character}\nPreserve the referenced subject, motif and visual language.\n${shot.image}\nNo text.`, reference: project.character}, 'frame', index) : null
    await generate('clip', {prompt: `${plan.style}\n${plan.character}\n${shot.image}\n${shot.motion}\nNo text, no speech.`, ...(frame ? {reference: frame} : {}), seconds: generationSeconds(shot)}, 'clip', index)
    return checkpoint()
  }
  const edit = async () => tools['video.render']({title: plan.title, music: project.music, musicMode,
    shots: project.shots.map(({file, seconds, caption}) => ({file, seconds, caption}))})
  const review = rendered => tools.inspect_edit({brief: input.brief, plan, edit: rendered})
  let rendered = project.edits.at(-1)
  if (!rendered || project.needsRender) {
    rendered = await edit()
    project.edits.push(rendered)
    project.needsRender = false
    await save()
    return checkpoint()
  }
  let quality = project.reviews.at(-1)
  if (project.reviews.length < project.edits.length) {
    quality = await review(rendered)
    project.reviews.push(quality)
    await save()
  }
  if (!project.automaticRevisionUsed && quality.verdict === 'revise' && Number.isInteger(quality.replace) && quality.replace >= 0 && quality.replace < plan.shots.length) {
    project.automaticRevisionUsed = true
    await save()
    const index = quality.replace, shot = plan.shots[index]
    if (images && !project.character) await generate('image', {prompt: `${plan.style}\n${plan.character}\nVisual reference for the described subject or motif. No text.`}, 'reference')
    const frame = images ? await generate('image', {prompt: `${plan.style}\n${plan.character}\n${shot.image}\nCorrection: ${quality.instruction}\nNo text.`, reference: project.character}, 'revision-frame', index) : null
    await generate('clip', {prompt: `${plan.style}\n${plan.character}\n${shot.image}\n${shot.motion}\nCorrection: ${quality.instruction}\nNo text or speech.`, ...(frame ? {reference: frame} : {}), seconds: generationSeconds(shot)}, 'revision-clip', index)
    return checkpoint()
  }
  return {decision: 'completed', file: rendered.file, contact: rendered.contact, seconds: rendered.seconds, review: quality, project}
}
