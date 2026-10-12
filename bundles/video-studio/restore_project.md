---
name: restore_project
description: Restore the exact project in the current original message into this empty conversation. The message must contain JSON with operation restore_project, project and source. Call with no arguments; code reads the original message directly, never a model-rewritten copy. Does not generate media or clear uncertain generations.
language: javascript
input:
  type: object
  properties: {}
  additionalProperties: false
tools:
  - machine.instance.state.read
  - machine.instance.state.write
  - files.read
  - machine.context.read
---
export default async function (_input, tools) {
  const saved = await tools["machine.instance.state.read"]({key: 'project'})
  if (saved.value) throw new Error('Restore requires an empty conversation; the existing project is preserved')
  const context = await tools["machine.context.read"]({})
  const message = context.messages?.at(-1)?.content
  const input = typeof message === 'string' ? JSON.parse(message)
    : Array.isArray(message?.parts) ? JSON.parse(message.parts.map(part => part.text ?? '').join('\n')) : message
  if (input?.operation !== 'restore_project') throw new Error('The current original message must explicitly supply a restore_project document')
  const project = input.project, plan = project?.plan
  const pending = project?.pending, operation = pending?.higgsfield, profile = project?.videoProvider
  const retainedJob = !operation && /^sha256:[a-f0-9]{64}$/.test(pending?.job?.$ref)
  const unresolvedImage = pending?.kind === 'image' && ['reference', 'frame', 'revision-frame'].includes(pending.role)
    && !pending.job && !operation && typeof pending.image?.profile === 'string' && pending.image.profile.trim()
    && typeof pending.image.request?.prompt === 'string' && pending.image.request.prompt.trim()
    && (pending.role === 'reference' ? pending.index === undefined
      : Number.isInteger(pending.index) && pending.index >= 0 && pending.index < plan?.shots?.length)
  const providerIdentity = !pending?.job && operation
    && profile?.kind === 'higgsfield' && typeof profile.connection === 'string' && profile.connection.trim()
    && typeof profile.model === 'string' && profile.model.trim()
    && operation.model === profile.model && operation.request?.params?.model === profile.model
    && Number.isFinite(profile.maxCredits) && profile.maxCredits > 0
    && Number.isFinite(project.higgsfieldCredits ?? 0) && (project.higgsfieldCredits ?? 0) >= 0
    && (project.higgsfieldCredits ?? 0) <= profile.maxCredits
  const providerUnsubmitted = providerIdentity
    && !['jobId', 'submission', 'quote'].some(key => Object.hasOwn(operation, key))
    && operation.request.params.count === 1 && operation.request.params.use_unlim === false
    && operation.request.params.get_cost === undefined
    && typeof operation.request.params.prompt === 'string' && operation.request.params.prompt.trim()
    && Number.isInteger(operation.request.params.duration) && operation.request.params.duration >= plan?.shots?.[pending.index]?.seconds
  const uploadReceipt = operation?.uploadReceipt?.accepted === true && operation.uploadReceipt.status === 200
    && operation.uploadReceipt.file?.$ref === operation.reference?.$ref
  const uploadObservation = /^sha256:[a-f0-9]{64}$/.test(operation?.uploadObservation?.file?.$ref)
    && /^sha256:[a-f0-9]{64}$/.test(operation.uploadObservation.sha256)
    && Number.isSafeInteger(operation.uploadObservation.bytes) && operation.uploadObservation.bytes > 0
  const providerPrepared = providerUnsubmitted && operation.phase === 'prepared' && !Object.hasOwn(operation, 'upload')
    && (!operation.reference || typeof operation.mediaId === 'string' && operation.mediaId.trim() && (uploadReceipt || uploadObservation))
  const providerUpload = providerUnsubmitted && ['uploading', 'uploaded'].includes(operation.phase)
    && operation.reference && !operation.mediaId && operation.upload?.method === 'PUT'
    && typeof operation.upload.media_id === 'string' && operation.upload.media_id.trim()
    && /^https:\/\//.test(operation.upload.url) && /^https:\/\//.test(operation.upload.upload_url)
    && (operation.phase === 'uploading' || uploadReceipt || uploadObservation)
  const providerJob = providerIdentity && operation.phase === 'collecting'
    && typeof operation.jobId === 'string' && operation.jobId.trim()
    && operation.submission?.id === operation.jobId && operation.submission.model === profile.model
    && Number.isFinite(operation.quote?.credits_exact) && operation.quote.credits_exact >= 0
    && Number.isFinite(project.higgsfieldCredits) && project.higgsfieldCredits >= operation.quote.credits_exact
  if (!input.source?.trim() || project?.format !== 'video-studio/2'
    || project.pending && !unresolvedImage && (project.pending.kind !== 'clip' || !['clip', 'revision-clip'].includes(project.pending.role)
      || !Number.isInteger(project.pending.index) || project.pending.index < 0 || project.pending.index >= plan?.shots?.length
      || !retainedJob && !providerJob && !providerPrepared && !providerUpload)
    || typeof project.brief !== 'string' || !Number.isSafeInteger(project.seconds) || project.seconds < 1
    || !['image_to_video', 'text_to_video'].includes(project.visualMode)
    || !['once', 'loop'].includes(project.musicMode ?? 'once')
    || !Array.isArray(plan?.shots) || !plan.shots.length
    || ![plan.title, plan.style, plan.character, plan.music].every(value => typeof value === 'string' && value.trim())
    || plan.shots.some(shot => !Number.isInteger(shot.seconds) || shot.seconds < 1 || shot.seconds > 8
      || ![shot.image, shot.motion, shot.caption].every(value => typeof value === 'string' && value.trim()))
    || plan.shots.reduce((total, shot) => total + shot.seconds, 0) !== project.seconds
    || !Array.isArray(project.shots) || project.shots.length > plan.shots.length
    || !Array.isArray(project.edits) || !Array.isArray(project.reviews)
    || project.reviews.length > project.edits.length
    || project.shots.some((shot, index) => shot.index !== index || shot.seconds !== plan.shots[index].seconds))
    throw new Error('Restore requires a complete original project and an exact retained job, original upload or unsubmitted prepared request for any unresolved clip')
  const check = async (file, prefix) => {
    if (!/^sha256:[a-f0-9]{64}$/.test(file?.$ref)) throw new Error('Restore requires an exact retained file operand')
    const metadata = await tools['files.read']({file, length: 0})
    if (!metadata.mediaType?.startsWith(prefix)) throw new Error('Restored media does not match its project role')
    return metadata
  }
  if (project.music) await check(project.music, 'audio/')
  if (project.character) await check(project.character, 'image/')
  if (operation?.reference) {
    const reference = await check(operation.reference, 'image/')
    if (providerUpload && operation.upload.content_type !== reference.mediaType)
      throw new Error('The original upload must match the retained reference media type')
    if (operation.uploadObservation) {
      const observed = await check(operation.uploadObservation.file, 'image/')
      if (!uploadObservation || observed.sha256 !== operation.uploadObservation.sha256 || observed.bytes !== operation.uploadObservation.bytes
        || observed.sha256 !== reference.sha256 || observed.bytes !== reference.bytes)
        throw new Error('The original upload observation must match the actual retained reference bytes')
    }
  }
  if (unresolvedImage && pending.image.request.reference) await check(pending.image.request.reference, 'image/')
  for (const file of Object.values(project.frames ?? {})) await check(file, 'image/')
  if (project.revisionFrame) await check(project.revisionFrame, 'image/')
  for (const shot of project.shots) {await check(shot.file, 'video/'); if (shot.frame) await check(shot.frame, 'image/')}
  for (const edit of project.edits) {await check(edit.file, 'video/'); if (edit.contact) await check(edit.contact, 'image/')}
  await tools["machine.instance.state.write"]({key: 'project', version: saved.version, value: project})
  return {restored: true, source: input.source, project, generated: false}
}
