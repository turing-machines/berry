export const navigationGuidance = 'Navigate to an HTTP(S) URL. To preview workspace HTML, start a local HTTP server with start_service and use its URL. For installed site resources, use the URL returned by serve. A file:/// resource identifier or workspace path is not a browser URL. Keep persistent servers in start_service, not exec.'

export function navigationURL(value: string): string {
  let url: URL
  try { url = new URL(value) }
  catch { throw new Error(navigationGuidance) }
  if ((url.href !== 'about:blank' && !['http:', 'https:'].includes(url.protocol)) || url.username || url.password) {
    throw new Error(navigationGuidance)
  }
  return url.href
}
