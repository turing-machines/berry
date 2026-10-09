---
name: inspect_edit
description: Read and review one retained contact sheet within a separate finite call.
language: javascript
input:
  type: object
  properties:
    brief:
      type: string
    plan:
      type: object
    edit:
      type: object
  required: [brief, plan, edit]
  additionalProperties: false
tools:
  - read_file
  - review_film
---
export default async function (input, tools) {
  const {brief, plan, edit} = input
  const metadata = await tools.read_file({file: edit.contact})
  if (!Number.isSafeInteger(metadata.bytes) || metadata.bytes <= 0 || metadata.bytes > 1048576)
    throw new Error('Review contact sheet exceeds the finite media allowance')
  const image = await tools.read_file({file: edit.contact, offset: 0, length: metadata.bytes})
  return tools.review_film({parts: [{text: JSON.stringify({brief, plan, seconds: edit.seconds, samples: edit.samples})},
    {mediaType: 'image/jpeg', raw: image.base64}]})
}
