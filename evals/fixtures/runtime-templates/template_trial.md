---
name: template_trial
description: Retain invocation data, publish a plan and delegate generation and independent classification.
language: javascript
input:
  type: object
tools:
  - make_plan
  - set_instance_state
  - draft
  - check
---
export default async function(input, tools) {
  const plan = await tools.make_plan(input.marker)
  await tools.set_instance_state({key: 'plan', version: 0, value: plan})
  const text = await tools.draft('Return the shared marker.')
  const decision = await tools.check(text)
  return {text, decision}
}
