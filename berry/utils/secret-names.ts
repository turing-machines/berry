/** A secret's name and the places it may be used, as every reader spells them: the machine's key store
 * (world/secrets.ts), the card grammar that lets the person set a key (utils/cards.ts) and Glass. One spelling, so a
 * name a card accepts is a name the store takes. */

/** A secret's name, the handle's word: upper snake case, so it reads as what it is and never as prose. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/

/** Where a secret may be put in: an origin a web request goes to, an MCP server by its connection's name, or a
 * command's environment. */
export const SECRET_USE = /^(?:https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?|mcp:[A-Za-z0-9_.-]{1,64}|exec)$/

/** The origin a URL is used at, as a secret's uses spell it. */
export const useOf = (url: string): string => { const parsed = new URL(url); return `${parsed.protocol}//${parsed.host}` }

/** A use in its normal form (an origin loses its path), or undefined when it is none. */
export const normalUse = (use: string): string | undefined => {
  let held = use
  if (/^https?:\/\//.test(use)) try { held = useOf(use) } catch { return undefined }
  return SECRET_USE.test(held) ? held : undefined
}
