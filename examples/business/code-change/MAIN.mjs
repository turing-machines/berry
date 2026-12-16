/** @param {{issue: string, revision: string, path: string, source: string, [key: string]: unknown}} argument */
export async function patch(argument, ctx) {
  if (argument.issue.length < 1) throw new RangeError("Invalid issue")
  if (argument.revision.length < 1) throw new RangeError("Invalid revision")
  if (argument.source.length < 1) throw new RangeError("Invalid source")
  const {issue, revision, path, source} = argument
  const change = await (await ctx.call('./draft.mjs#draft', {issue, path, source})).wait()
  if (change.status !== 'completed') throw new Error('Patch generation failed: ' + JSON.stringify(change))
  const {lines, patch} = change.value
  const scope = await (await ctx.call('change_scope', {issue, source, candidate: lines.join('\n')})).wait()
  if (scope.status !== 'completed') throw new Error('Scope review failed: ' + JSON.stringify(scope))
  if (scope.value === 'needs_review') return {revision, path, status: scope.value, candidate: lines}

  return {revision, path, status: scope.value, patch}
}
