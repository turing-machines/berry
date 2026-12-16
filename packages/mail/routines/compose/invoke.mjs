// Only a completed child can supply a value to the next operation.
export async function invoke(pending) {
  const child = await pending
  const outcome = await child.wait()
  if (outcome.status !== 'completed') throw new Error('Child ended with ' + outcome.status)
  return outcome.value
}

// This key selects the last submission in the calling conversation.
export function latestSubmission(ctx) {
  return invoke(ctx.call('state_read', {key: 'mail/latest'}))
}

// Select the surface, whose current revision and edits belong to the UI host.
export function latestDraft(ctx) {
  return invoke(ctx.call('state_read', {key: 'mail/draft'}))
}
