// A service can be mounted below a gateway path. This is a concrete HTTP
// transport policy, not Resource identity, deployment ownership or authority.
// Keep origin-only spellings exact for existing accepted connection identities.
export function serviceURL(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#\s\\]/.test(value)
    || url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('Service access requires HTTPS or loopback HTTP, without URL credentials, queries or fragments')
  const segments = url.pathname.split('/').slice(1)
  if (segments.at(-1) === '') segments.pop()
  if (segments.some(segment => !segment || /[\/\\?#\s\x00-\x1f\x7f]/.test(decodeURIComponent(segment))))
    throw new Error('Service mount paths require unambiguous nonempty segments')
  return url.origin + (segments.length ? '/' + segments.join('/') : '')
}
