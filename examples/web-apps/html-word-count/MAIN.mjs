/**
 * Count words in the submitted text.
 * @param {string} text
 * @returns {number}
 */
export function work(text) {
  return text.match(/\S+/gu)?.length ?? 0
}
