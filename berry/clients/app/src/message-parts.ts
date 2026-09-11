import type { WireMessage, WirePart } from "../../../server/wire.ts"

type FileReference = Readonly<{ address: string; name?: string; path?: string }>

/** A path selects only an observed version; ambiguous basenames never pick a file by luck. */
export const resolveFile = <T extends FileReference>(target: string, files: readonly T[]): T | undefined => {
  let name: string
  try { name = decodeURIComponent(target) } catch { return undefined }
  const reference = /^sha256:([0-9a-f]{12,64})$/.exec(name)
  if (reference === null && (/^[a-z][a-z0-9+.-]*:/i.test(name) || name.split("/").includes(".."))) return undefined
  name = name.replace(/^\.\//, "")
  const matches = files.filter(file => reference !== null ? file.address.startsWith(reference[1]!)
    : file.path === name || file.name === name || (!name.startsWith("/") && file.path?.endsWith(`/${name}`)))
  return new Set(matches.map(file => file.address)).size === 1 ? matches[0] : undefined
}

/** Keep model text intact and restore display data that did not ride its media window. */
export const displayParts = (message: WireMessage): readonly WirePart[] => {
  const present = new Set(message.content.flatMap(part => part.kind === "data" ? [`${part.address}:${part.mediaType}`] : []))
  return [...message.content, ...(message.media ?? []).filter(part => {
    const key = `${part.address}:${part.mediaType}`
    if (present.has(key)) return false
    present.add(key)
    return true
  })]
}
