/** The json-record test at the client, stated once — the wire rule keeps
 * the tape's own notation (isJsonRecord) out of the bundle, so the client
 * carries its one twin here and every tolerant reader narrows through
 * it. */
export const recordOf = (value: unknown): Readonly<{ [key: string]: unknown }> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { readonly [key: string]: unknown }) : undefined
