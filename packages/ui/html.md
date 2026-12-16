---
name: ui.html
description: Publish a custom isolated HTML interface when ready-made controls or declarative components do not express the task.
---
Use HTML for custom drawing, layout or browser interactions. Publish a complete
document using the granted tool, for example:

```js
ui_publish({format:"html", title:"Sketch", fallback:"Drawing surface",
  document:"<canvas width='640' height='400'></canvas>", actions:[]})
```

The returned source identifies the surface and revision. Local controls may edit
the document or canvas without calling the runtime. To reach a routine, agree
on the input message with the owning session. Its HTML view accepts a relative
POST to `api/calls/send` with `{input}`. The receipt confirms input
delivery. The routine publishes the resulting output. Use the actions guide for
a draft or handler tied to the current revision. For a multi-file page, publish
an installed directory export as a resource or serve it as an application.
