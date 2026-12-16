/** @param {object} argument */
export async function draft(argument, ctx) {
  const {issue, path, source} = argument
  if (!path.split('/').every(segment => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(segment)))
    throw new Error('Supply a relative repository path with plain file and directory names.')
  if (!source.endsWith('\n') || source.includes('\r') || source.includes('\0'))
    throw new Error('Supply an LF-terminated text file.')

  const edit = await (await ctx.call('edit_source', {issue, path, source})).wait()
  if (edit.status !== 'completed') throw new Error('Source edit failed: ' + JSON.stringify(edit))
  const {lines} = edit.value
  if (lines.some(line => /[\r\n\0]/.test(line))) throw new Error('Each array entry must be one line.')
  const before = source.slice(0, -1).split('\n')
  if (before.join('\n') === lines.join('\n')) throw new Error('The candidate has no changes.')
  // The caller owns the target path and preimage. The model supplies only replacement lines.
  const patch = ['--- a/' + path, '+++ b/' + path, '@@ -1,' + before.length + ' +1,' + lines.length + ' @@',
    ...before.map(line => '-' + line), ...lines.map(line => '+' + line), ''].join('\n')
  return {lines, patch}
}
