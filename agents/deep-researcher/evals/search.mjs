/**
 * Search the documents supplied by the case.
 * @param {{query: string, limit?: number, [key: string]: unknown}} input
 */
export async function search(input, ctx) {
  if (input.limit !== undefined && (!Number.isInteger(input.limit))) throw new RangeError("Invalid limit")
  const result = await (await ctx.call('fixture_input', {})).wait()
  if (result.status !== 'completed') throw new Error(JSON.stringify(result))
  return {results: result.value.pages.filter(page => page.title).slice(0, input.limit ?? 10).map(({title, url}) => ({title, url, snippet: ''}))}
}
