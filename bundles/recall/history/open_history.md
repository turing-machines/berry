---
name: open_history
description: Present the exact selected original Berry conversation, or open a selected native conversation through its original harness. Copy history from a verified reader or search locator, never infer identity from a title or similarity score. Checks ordinary access, sends no model prompt and creates no replacement for existing work. Presentation acceptance does not prove the client changed screens.
language: javascript
input:
  type: object
  properties:
    history: {type: object, additionalProperties: true, description: "Original Berry thread, or source/agent/session from discovery or a verified history locator."}
  required: [history]
  additionalProperties: false
tools: [machine.thread.read, machine.context.read, machine.session.present: {output: true}, open_session: {output: true}]
port: {input: false, output: true, limits: {messages: 4, bytes: 16384, pending: 4}}
---
export default async function(input, tools) {
  const history = input.history;
  if (!history.thread) return tools.open_session(history);
  if (Object.keys(history).length !== 1) throw new Error('Select one exact original conversation.');
  const work = await tools['machine.thread.read']({thread: history.thread, limit: 1});
  if (work.access !== 'context' || work.thread !== history.thread) throw new Error('The original conversation is unavailable or outside this grant.');
  let context;
  try {context = await tools['machine.context.read']({recent: 1});}
  catch {return {thread: history.thread, reused: true, presentation: {published: false, reason: 'The initiating model context could not be read.'}};}
  const trigger = context.messages?.filter(message => !message.source).at(-1)?.id;
  const presentation = trigger ? await tools['machine.session.present']({reference: history.thread, trigger}) : {published: false, reason: 'No initiating user view is available.'};
  return {thread: history.thread, reused: true, presentation};
}
