---
name: higgsfield_clip
description: Advance the original selected Higgsfield shot through its quoted submission, original job observation and retained download.
language: javascript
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
  - get_instance_state
  - set_instance_state
  - read_file
  - load_tool:
      allow: granted
---
import {higgsfieldClip} from './higgsfield.mjs';

export default async function (input, tools) {
  const saved = await tools.get_instance_state({key: 'project'});
  const project = saved.value;
  if (!project?.plan?.shots?.[input.index] || input.role === 'clip' && input.index !== project.shots.length)
    throw new Error('The video request does not match the original project position');
  let version = saved.version;
  const save = async () => {version = (await tools.set_instance_state({key: 'project', version, value: project})).version};
  const result = await higgsfieldClip(tools, project, save, input);
  return {result, version, pending: project.pending, credits: project.higgsfieldCredits ?? 0};
}
