/** A link selects an application value, never an execution target. */
export const screenAddress = (href: string): string | undefined => /^screen:sha256:([0-9a-f]{12,64})$/.exec(href)?.[1]
