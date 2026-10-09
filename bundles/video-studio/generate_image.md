---
name: generate_image
description: Execute one selected image profile with the exact original prompt and retained reference operands.
language: javascript
input:
  type: object
  properties:
    profile: {type: string}
    request: {type: object}
  required: [profile, request]
  additionalProperties: false
tools:
  - image.sunburst
  - image.flare
---
import {selectedProfile} from './image-profiles.mjs';

export default async function (input, tools) {
  const selected = selectedProfile(input.profile);
  const result = await tools[selected.tool]({...input.request, settings: selected.settings});
  // Original provider output remains on its child call; the project also retains
  // which creative decision produced this asset. Failure never changes models.
  return {...result, imageSelection: selected};
}
