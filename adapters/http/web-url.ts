export class WebError extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

export function webURL(raw: string, base?: string, allowNonStandardPort = false): URL {
  let url: URL
  try { url = new URL(raw, base) } catch { throw new WebError('invalid_url', 'Expected an absolute HTTP(S) URL') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (!allowNonStandardPort && url.port)) {
    throw new WebError('invalid_url', 'Public web URLs require HTTP(S), a standard port and no credentials')
  }
  url.hash = ''
  return url
}
