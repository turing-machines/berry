---
name: read_session
description: Capture a selected native conversation through its separately granted history capability. Returns immutable transcript references and replay coverage without opening a Berry instance, navigating, prompting or granting native tools. Source and agent must come from discovery. Read captured chunks through the same source history capability, or use read_history for text pages; partial replay does not establish complete history.
language: javascript
catalog: true
input:
  type: object
  properties:
    source: {type: string}
    agent: {type: string}
    session: {type: object, properties: {$ref: {type: string}}, required: [$ref], additionalProperties: false}
  required: [source, agent, session]
  additionalProperties: false
tools: [machine.catalog.read]
---
export default async function(input, tools, invocation) {
  const path = '$.machine.agents';
  const catalog = await tools['machine.catalog.read']({query: {path, id: input.agent, limit: 1}});
  const agent = catalog.values[path].items[0];
  if (!agent?.conversation || agent.connections?.['acp.session'] !== input.source + '.session') throw new Error('The selected agent does not own this native source.');
  const selected = invocation.catalog().find(tool => tool.binding === input.source + '.history');
  if (!selected) throw new Error('Native history reading is unavailable or not granted. Session metadata access does not grant reading conversations.');
  const original = await tools[selected.name]({native: input.session});
  return {...original, agent: input.agent, session: input.session, harness: agent.title, location: agent.description};
}
