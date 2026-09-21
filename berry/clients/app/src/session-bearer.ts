/** The signed session token out of the cookie text the vendor auth client keeps, as the edge reads a Bearer: the
 * cookie's own value, still URL-encoded. `__Secure-` is the same cookie under HTTPS. Absent: not signed in. */
export function sessionBearer(cookie: string | null | undefined): string | undefined {
  const value = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=([^;\s]+)/.exec(cookie ?? "")?.[1]
  return value !== undefined && value.includes(".") ? value : undefined
}
