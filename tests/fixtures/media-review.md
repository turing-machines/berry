---
name: open_review
description: Open the existing film, source shots and retained edits for read-only playback in this conversation.
language: javascript
tools:
  - machine.instance.state.read
  - machine.instance.state.write
  - video.review
  - machine.service.inspect
  - machine.service.replace
---
export default async function (_input, tools) {
  const saved = await tools["machine.instance.state.read"]({key: 'project'})
  if (!saved.value) throw new Error('There is no saved project in this conversation yet')
  const previous = await tools["machine.instance.state.read"]({key: 'review'})
  const observed = await tools["machine.service.inspect"]({})
  const current = observed.items.find(item => item.id === previous.value?.service.id)
  if (previous.value?.projectVersion === saved.version && current?.status === 'running') return current
  const configuration = {name: 'Video Studio · ' + saved.value.plan.title, scope: 'instance', project: saved.value}
  const service = current
    ? await tools["machine.service.replace"]({id: current.id, configuration})
    : await tools['video.review'](configuration)
  await tools["machine.instance.state.write"]({key: 'review', version: previous.version, value: {projectVersion: saved.version, service}})
  return service
}
