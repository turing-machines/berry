export function outcomeText(outcome: any) {
  const value = outcome?.value
  if (typeof value === 'string' && value.trim()) return value
  if (value && typeof value === 'object') {
    if (typeof value.message === 'string' && value.message.trim()) return value.message
    if (typeof value.error === 'string' && value.error.trim()) return value.error
    if (value.error && typeof value.error === 'object' && typeof value.error.message === 'string') return value.error.message
  }
  return outcome?.status ? 'Operation ' + outcome.status : 'Operation failed'
}

export async function callTool(call: any) {
  const outcome = await (await call).wait()
  if (outcome.status !== 'completed') throw new Error(outcomeText(outcome))
  return outcome.value
}

/** Ask the workbench to open a workspace document in the opposite pane. */
export async function show_document(input: {path: string}, ctx: any) {
  const inspected = await callTool(ctx.call('files_inspect', {path: input.path}))
  if (inspected.kind !== 'file') throw new Error('Select a regular file')
  await ctx.io.write({event: 'document', path: input.path})
  return 'Shared ' + input.path
}
show_document.description = 'Open a workspace document in the opposite pane.'
show_document.input = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: {path: {type: 'string', minLength: 1}},
}

export async function watch_session(input: {sessionId: string; label?: string}, ctx: any) {
  const sessionId = input.sessionId.trim()
  if (!sessionId || sessionId === ctx.sessionId) throw new Error('Select another session to watch')
  const value = {event: 'watch', sessionId, label: input.label?.trim() || sessionId}
  await callTool(ctx.call('session_send', {sessionId: ctx.sessionId, value}))
  return {sessionId}
}
watch_session.description = 'Request one notification when a session finishes or needs input. Use only for requested follow-up or a task that depends on the result. Return to the operator after registering.'
watch_session.input = {
  type: 'object',
  additionalProperties: false,
  required: ['sessionId'],
  properties: {
    sessionId: {type: 'string', minLength: 1},
    label: {type: 'string'},
  },
}
