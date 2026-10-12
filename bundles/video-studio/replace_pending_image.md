---
name: replace_pending_image
description: After explicit user authorization, abandon one unresolved image intent so a subsequent production request may create its replacement. This does not retry, generate media, resolve the original outcome or erase possible charges. Read inspect_project first; use its exact version.
language: javascript
input:
  type: object
  properties:
    version: {type: integer}
    reason: {type: string}
  required: [version, reason]
  additionalProperties: false
tools: [machine.instance.state.read, machine.instance.state.write, machine.context.read]
---
export default async function (input, tools) {
  const context = await tools["machine.context.read"]({select: ['$.parent.calls']})
  if (context.values['$.parent.calls'].some(call => ['video_studio', 'revise_shot'].includes(call.name)
    && ['accepted', 'running'].includes(call.status))) throw new Error('Original production is still active; replacement is not admitted')
  const saved = await tools["machine.instance.state.read"]({key: 'project'})
  if (saved.version !== input.version || !input.reason.trim()) throw new Error('Inspect the current project and supply the explicit replacement reason')
  const project = saved.value, pending = project?.pending
  if (pending?.kind !== 'image' || !['reference', 'frame', 'revision-frame'].includes(pending.role)
    || !pending.image || pending.job || pending.higgsfield) throw new Error('Only an unresolved image intent can be replaced here')
  const original = {role: pending.role, ...(pending.index === undefined ? {} : {index: pending.index}),
    request: pending.image, outcome: {status: 'unknown', content: {billingUnknown: true,
      message: 'The original image result remains unknown. A separately authorized replacement does not reconcile its effect or charges.'}},
    replacement: {reason: input.reason, version: saved.version}}
  await tools["machine.instance.state.write"]({key: 'project', version: saved.version,
    value: {...project, generations: [...project.generations, original], pending: null}})
  return {generated: false, replacementAllowed: true, original}
}
