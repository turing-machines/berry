---
name: prepare_image
description: Choose a declared image profile from the original task and captured resource interfaces, without generating media.
language: javascript
catalog: true
input:
  type: object
  properties:
    prompt: {type: string}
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
    context: {type: object}
  required: [prompt]
  additionalProperties: false
tools:
  - choose_image
  - image.sunburst
  - image.flare
---
import {profiles, selectedProfile} from './image-profiles.mjs';

export default async function (input, tools, runtime) {
  if (!input.prompt.trim()) throw new Error('An image request needs its original prompt');
  const catalog = runtime.catalog();
  const candidates = profiles.map(profile => {
    const resource = catalog.find(tool => tool.name === profile.tool);
    if (!resource) throw new Error('An image profile has no captured resource');
    return {...profile, resource};
  });
  const decision = await tools.choose_image({prompt: input.prompt, context: input.context ?? {},
    referenceCount: (input.reference ? 1 : 0) + (input.references?.length ?? 0), candidates});
  if (decision === 'unavailable') throw new Error('No declared image profile meets the mandatory task requirements; revise the request or explicitly prepare other resources');
  selectedProfile(decision);
  // The classifier never rewrites the generation prompt or transcribes hashes.
  const {context, ...request} = input;
  return {profile: decision, request};
}
