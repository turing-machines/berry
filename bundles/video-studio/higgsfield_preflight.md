---
name: higgsfield_preflight
description: Verify the selected video model, shot durations and captured resource permissions before any paid film media operation.
language: javascript
input:
  type: object
  properties:
    profile: {type: object}
    shots:
      type: array
      items: {type: object}
    images: {type: boolean}
  required: [profile, shots, images]
  additionalProperties: false
tools:
  - load_tool:
      allow: granted
---
import {higgsfieldPreflight} from './higgsfield.mjs';

export default async function (input, tools) {
  return higgsfieldPreflight(tools, input.profile, input.shots, input.images);
}
