/**
 * Publish text to the connected conversation. Use this for replies and progress while work continues; returning a model result alone publishes nothing.
 * @param {string} value
 * @returns {string}
 */
export async function reply(value, ctx) {
  // The caller chooses where to forward this output. Finish after delivery.
  await ctx.io.write(value)
  return value
}
