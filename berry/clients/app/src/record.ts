/** The json-record test at the client, stated once — the wire rule keeps
 * Memory's own record notation out of the client bundle, so the client
 * carries its one twin here and every tolerant reader narrows through
 * it. */
export const recordOf = (value: unknown): Readonly<{ [key: string]: unknown }> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { readonly [key: string]: unknown }) : undefined
