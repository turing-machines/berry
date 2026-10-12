// Called only in an explicit user gesture. No embedded page, prefetch or opener.
export function openExternalLink(url: string): void | Promise<void> {
  if (window.berry) return window.berry.openExternal(url)
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function openAccountAuthorization(url: string): void | Promise<void> {
  if (window.berry) return window.berry.openExternal(url)
  window.location.assign(url)
}
