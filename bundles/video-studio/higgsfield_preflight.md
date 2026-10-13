---
name: higgsfield_preflight
description: Verify the selected video model, shot durations and captured resource permissions before any paid film media operation.
language: javascript
catalog: true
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
---
import {higgsfieldPreflight} from './higgsfield.mjs';

export default async function (input, tools, context) {
  return higgsfieldPreflight(tools, input.profile, input.shots, input.images, context.catalog());
}
