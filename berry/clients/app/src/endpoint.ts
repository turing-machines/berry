/** Deployment selects a default endpoint; explicit user settings still take precedence. */
export function defaultEndpoint(hint?: string | null, page?: string): string {
  if (!hint) return "http://localhost:8787"
  const url = new URL(hint, page)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Berry endpoint must be an HTTP(S) URL without credentials, query or fragment")
  }
  return url.href.replace(/\/$/, "")
}
