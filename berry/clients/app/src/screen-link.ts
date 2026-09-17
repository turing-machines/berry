/** A link selects an application value the person can open, never an execution target: a page Berry made, a
 * recording's transcript, or a thread's conversation. The reference may be spelled short, as the window spells it. */
export type ReferenceLink = Readonly<{ kind: "screen" | "recording" | "session"; address: string }>
export const referenceLink = (href: string): ReferenceLink | undefined => {
  const match = /^(screen|recording|session):sha256:([0-9a-f]{12,64})$/.exec(href)
  return match === null ? undefined : { kind: match[1] as ReferenceLink["kind"], address: match[2]! }
}
export const screenAddress = (href: string): string | undefined => { const link = referenceLink(href); return link?.kind === "screen" ? link.address : undefined }
