---
name: studio_request
description: Keep an explicit project restoration separate from media production.
language: javascript
tools: [machine.context.read]
---
export default async function (input, tools) {
  const context = await tools["machine.context.read"]({recent: 0})
  const message = context.messages?.at(-1)?.content
  let document = message
  if (typeof message === 'string' || Array.isArray(message?.parts)) {
    const text = typeof message === 'string' ? message : message.parts.map(part => part.text ?? '').join('\n')
    try { document = JSON.parse(text) } catch { return {} }
  }
  if (!['restore_project', 'replace_pending_image'].includes(document?.operation)) return {}
  const inspection = ['machine.catalog.read', 'inspect_project', 'files.read', document.operation, 'open_review']
  return {model: {select: {operation: 'generation', interaction: 'stream', input_modalities: ['text', 'image'], tool_choice: ['allowed_tools']}},
    tools: input.request.tools.filter(name => inspection.includes(name))}
}
