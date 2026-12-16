async function unwrap(name, handlePromise) {
  const outcome = await (await handlePromise).wait()
  if (outcome.status !== 'completed') throw new Error(name + ' failed: ' + JSON.stringify(outcome))
  return outcome.value
}

export async function solve(input, ctx) {
  // Pass 1: Focused implementation and test verification.
  const first = await unwrap('implement', ctx.call('implement', {
    prompt: input.prompt,
    reviewIssues: [],
  }))

  // Pass 2: Independent read-only code review in a completely fresh context.
  // Reviewer reads the actual files on disk against every invariant in the prompt.
  const listed = await unwrap('files_list', ctx.call('files_list', {path: '.', limit: 100}))
  const files = (listed.entries ?? [])
    .filter(entry => entry.type === 'file' && entry.name.endsWith('.mjs'))
    .map(entry => entry.name)
    .sort()

  const audit = await unwrap('review', ctx.call('review', {
    prompt: input.prompt,
    files,
    summary: String(first ?? ''),
  }))

  if (!audit.issues.length) {
    return {
      summary: String(first ?? ''),
      _meta: {reviewRounds: 1, reviewCaughtIssues: 0},
    }
  }

  // Pass 3: Targeted fix pass driven strictly by the verified reviewer findings.
  const fixed = await unwrap('implement', ctx.call('implement', {
    prompt: input.prompt,
    reviewIssues: audit.issues,
  }))

  return {
    summary: String(fixed ?? ''),
    _meta: {reviewRounds: 1, reviewCaughtIssues: audit.issues.length},
  }
}
