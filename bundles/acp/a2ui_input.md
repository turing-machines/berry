---
name: a2ui_input
description: Submit the text from an A2UI form action to its explicitly attached conversation. Requires instance input access; this handler never chooses a recipient.
language: javascript
input:
  type: object
  required: [message, metadata]
  additionalProperties: false
  properties:
    message:
      type: object
      required: [version, action]
      properties:
        version: {const: v0.9.1}
        action:
          type: object
          required: [context]
          properties:
            context:
              type: object
              required: [content]
              properties:
                content: {type: string}
    metadata: {type: object}
tools: [machine.instance.send]
---
export default async function(input, tools) {
  const content = input.message.action.context.content;
  if (!content.trim() || content.length > 65536) throw new Error('A form reply requires nonempty text within the conversation allowance');
  return await tools["machine.instance.send"]({content});
}
