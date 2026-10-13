---
name: higgsfield_clip
description: Advance the original selected Higgsfield shot through its quoted submission, original job observation and retained download.
language: javascript
catalog: true
input:
  type: object
  properties:
    prompt: {type: string}
    seconds: {type: integer, minimum: 1}
    reference:
      type: object
      properties:
        $ref: {type: string}
      required: [$ref]
      additionalProperties: false
    role: {type: string, enum: [clip, revision-clip]}
    index: {type: integer, minimum: 0}
  required: [role, index]
  additionalProperties: false
tools:
  - machine.instance.state.read
  - machine.instance.state.write
  - files.read
---
import {higgsfieldClip} from './higgsfield.mjs';

export default async function (input, tools, context) {
  const saved = await tools["machine.instance.state.read"]({key: 'project'});
  const project = saved.value;
  if (!project?.plan?.shots?.[input.index] || input.role === 'clip' && input.index !== project.shots.length)
    throw new Error('The video request does not match the original project position');
  let version = saved.version;
  const save = async () => {version = (await tools["machine.instance.state.write"]({key: 'project', version, value: project})).version};
  const result = await higgsfieldClip(tools, project, save, input, context.catalog());
  return {result, version, pending: project.pending, credits: project.higgsfieldCredits ?? 0};
}
