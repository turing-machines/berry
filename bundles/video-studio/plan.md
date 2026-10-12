---
name: plan_film
description: Inspect retained visual references and design an original film of the requested duration, without generating media.
language: javascript
input:
  type: object
  properties:
    brief: {type: string}
    durationSeconds: {type: integer, minimum: 1}
    direction: {type: object}
    references:
      type: array
      maxItems: 4
      items:
        type: object
        properties:
          $ref: {type: string}
        required: [$ref]
        additionalProperties: false
  required: [brief]
  additionalProperties: false
tools:
  - video.sample
  - files.read
  - design_film
---
export default async function (input, tools) {
  const references = [], images = []
  for (const file of input.references ?? []) {
    const sampled = await tools['video.sample']({file, count: 12})
    const metadata = await tools['files.read']({file: sampled.contact, length: 0})
    if (metadata.mediaType !== 'image/jpeg' || !Number.isSafeInteger(metadata.bytes) || metadata.bytes <= 0 || metadata.bytes > 1048576)
      throw new Error('Reference contact sheet must be a retained JPEG within 1 MiB')
    const image = await tools['files.read']({file: sampled.contact, encoding: 'base64', offset: 0, length: metadata.bytes})
    references.push({file, mediaType: sampled.mediaType, seconds: sampled.seconds, contact: sampled.contact, samples: sampled.samples})
    images.push({mediaType: 'image/jpeg', raw: image.data})
  }
  const plan = await tools.design_film({parts: [{text: JSON.stringify({brief: input.brief,
    ...(input.durationSeconds === undefined ? {} : {durationSeconds: input.durationSeconds}),
    ...(input.direction ? {direction: input.direction} : {}), references})}, ...images]})
  return {...plan, references}
}
