---
name: open_session
description: Open the exact native session selected by the user in its original harness. Supply source and agent from discovery and the unchanged session reference. Reuses the original Berry session, publishes a workspace navigation request and sends no model prompt. Admission and presentation are separate from native readiness.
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
tools:
  - machine.catalog.read
  - machine.context.read
  - machine.session.open
  - machine.thread.read
  - machine.session.present: {output: true}
port:
  input: false
  output: true
  limits: {messages: 4, bytes: 16384, pending: 4}
---
export default async function(input, tools, invocation) {
  const path = '$.machine.agents';
  const catalog = await tools['machine.catalog.read']({query: {path, id: input.agent, limit: 1}});
  const agent = catalog.values[path].items[0];
  if (!agent?.conversation || agent.connections?.['acp.session'] !== input.source + '.session') throw new Error('The selected agent does not own this native source.');
  const selected = invocation.catalog().find(tool => tool.binding === input.source + '.sessions');
  if (!selected) throw new Error('Session discovery is unavailable or not granted.');
  const resolved = await tools[selected.name]({operation: 'resolve', native: input.session});
  if (resolved.session && !resolved.thread) throw new Error('The original Berry association has no readable public session. No replacement was created.');
  const opened = resolved.thread ? {session: resolved.thread, reused: true}
    : await tools['machine.session.open']({agent: input.agent, input: {type: 'conversation.open', session: input.session}});
  // Reusing a native association still requires ordinary access to its history.
  const work = await tools['machine.thread.read']({thread: opened.session, limit: 1});
  if (work.access !== 'context') throw new Error('Opening this original conversation requires its existing access grant.');
  let context;
  try {context = await tools['machine.context.read']({recent: 1});}
  catch {return {...opened, presentation: {published: false, reason: 'The initiating model context could not be read.'}, nativeReadiness: 'Observe the opened conversation; no prompt was sent by this operation.'};}
  const trigger = context?.messages?.filter(message => !message.source).at(-1)?.id;
  const presentation = trigger ? await tools['machine.session.present']({reference: opened.session, trigger}) : {published: false, reason: 'No initiating user view is available.'};
  return {...opened, presentation, nativeReadiness: 'Observe the opened conversation; no prompt was sent by this operation.'};
}
