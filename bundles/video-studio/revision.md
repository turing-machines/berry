---
name: render_revision
description: Make an explicit edit from retained assets without generating or charging for new media.
language: javascript
input:
  type: object
  properties:
    title:
      type: string
    music:
      type: object
    musicMode:
      type: string
      enum: [once, loop]
    shots:
      type: array
      items:
        type: object
  required: [title, music, shots]
  additionalProperties: false
tools:
  - video.render
---
export default (input, tools) => tools['video.render'](input)
