// Called only in an explicit user gesture. No embedded page, prefetch or opener.
export function openExternalLink(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}
