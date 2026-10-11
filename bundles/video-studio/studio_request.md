---
name: studio_request
description: Keep an explicit project restoration separate from media production.
language: javascript
tools: [get_context]
---
export default async function (input, tools) {
  const context = await tools.get_context({recent: 0})
  const message = context.messages?.at(-1)?.content
  let document = message
  if (typeof message === 'string' || Array.isArray(message?.parts)) {
    const text = typeof message === 'string' ? message : message.parts.map(part => part.text ?? '').join('\n')
    try { document = JSON.parse(text) } catch { return {} }
  }
  if (!['restore_project', 'replace_pending_image'].includes(document?.operation)) return {}
  const inspection = ['get_machine', 'inspect_project', 'inspect_file', document.operation, 'open_review']
  return {model: {select: {operation: 'generation', interaction: 'stream', input_modalities: ['text', 'image'], tool_choice: ['allowed_tools']}},
    tools: input.request.tools.filter(name => inspection.includes(name))}
}
