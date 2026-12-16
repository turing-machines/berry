/**
 * Count characters in the submitted text.
 * @param {string} text
 * @returns {number}
 */
export function work(text) {
  // Iteration counts Unicode code points, including emoji outside the BMP.
  return Array.from(text).length
}
