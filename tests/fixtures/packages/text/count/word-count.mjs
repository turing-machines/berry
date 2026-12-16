/**
 * Count whitespace-separated words in text.
 * @param {string} input
 * @returns {number}
 */
export function word_count(input) {
  return input.trim() === '' ? 0 : input.trim().split(/\s+/u).length
}
