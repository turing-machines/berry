// JSON embedded in an HTML script element must remain data, including closing
// tags and line separators. This is neither canonical memory encoding nor HTML
// attribute escaping; the caller owns the document and its execution authority.
export function scriptValue(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}
