/** The json-record test at the glass, spelled once — the wire wall keeps
 * the tape's own spelling (isJsonRecord) out of the bundle, so the glass
 * carries its one twin here and every charitable reader narrows through
 * it. */
export const recordOf = (value: unknown): Readonly<{ [key: string]: unknown }> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { readonly [key: string]: unknown }) : undefined
