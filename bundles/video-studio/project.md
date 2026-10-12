---
name: inspect_project
description: Read this conversation's original project, retained shots, edits and review observations without generation.
language: javascript
tools:
  - machine.instance.state.read
  - machine.context.read
---
export default async function (_input, tools) {
  const observed = await tools["machine.context.read"]({select: ['$.parent.calls']})
  const work = observed.values['$.parent.calls'].filter(call => ['video_studio', 'revise_shot'].includes(call.name)
    && ['accepted', 'running'].includes(call.status))
  const saved = await tools["machine.instance.state.read"]({key: 'project'})
  const project = saved.value
  return {version: saved.version, project, work, status: work.length ? 'working' : !project ? 'empty' : project.pending ? 'needs_original_outcome'
    : project.edits?.length ? project.reviews?.length < project.edits.length ? 'rendered_awaiting_review' : 'rendered' : 'partial',
    retained: project ? {music: !!project.music, reference: !!project.character, frames: Object.keys(project.frames ?? {}).length,
      shots: project.shots?.length ?? 0, edits: project.edits?.length ?? 0} : null,
    unconfirmedCharges: (project?.generations ?? []).filter(item => item.result?.billingUnknown || item.outcome?.content?.billingUnknown
      || item.outcome?.status === 'unknown').length}

}
