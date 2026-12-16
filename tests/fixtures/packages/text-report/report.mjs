/**
 * Report the exact word count of the supplied text.
 * @param {string} input
 * @returns {string}
 */
export async function text_report(input, ctx) {
  const count = await (await ctx.call('berry.word-count/word-count', input)).wait()
  if (count.status !== 'completed') throw new Error(String(count.value))
  return 'Words: ' + count.value
}
