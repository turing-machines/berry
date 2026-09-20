/** A link selects an application value the person can open, never an execution target: a page Berry made, a
 * recording's transcript, or a thread's conversation. The reference may be spelled short, as the window spells it. */
export type ReferenceLink = Readonly<{ kind: "screen" | "recording" | "session"; address: string }>
export const referenceLink = (href: string): ReferenceLink | undefined => {
  const match = /^(screen|recording|session):sha256:([0-9a-f]{12,64})$/.exec(href)
  return match === null ? undefined : { kind: match[1] as ReferenceLink["kind"], address: match[2]! }
}
export const screenAddress = (href: string): string | undefined => { const link = referenceLink(href); return link?.kind === "screen" ? link.address : undefined }

/** The pages a message names, in the order its words name them: the target of every screen link in its text, spelled
 * as the words spell it, short or whole. */
export const screenLinks = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string[] =>
  message.content.flatMap(part => part.kind === "text" && typeof part.text === "string"
    ? [...part.text.matchAll(/screen:sha256:([0-9a-f]{12,64})(?![0-9a-z_])/g)].map(match => match[1]!) : [])

/** Whether a URL is this screen's own content at this server: its site tree, plain or under a capability, or its
 * single-file frame and data. */
export const ownContent = (url: string, server: string, address: string): boolean => {
  let parsed: URL
  try { parsed = new URL(url) } catch { return false }
  if (parsed.origin !== new URL(server).origin) return false
  const site = /^\/site\/(?:[A-Za-z0-9._-]+~)?([a-f0-9]{64})(?:\/|$)/.exec(parsed.pathname)
  if (site) return site[1] === address
  return (parsed.pathname === "/screen/frame" || parsed.pathname === "/screen/data") && (parsed.searchParams.get("address") ?? "").replace(/^sha256:/, "") === address
}
