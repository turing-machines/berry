export async function view(input, ctx) {
  const publication = await ctx.call('ui_publish', {format: 'html', title: 'Example', fallback: 'Example', document: '<p>Wire example</p>'})
  await publication.wait()
  if (input === 'interactive') return (await ctx.io.read()).done
  return null
}
