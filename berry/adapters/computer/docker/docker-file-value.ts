import type { FileValue } from "../../../world/files.ts"

export const DOCKER_WIRE_BYTES = 24 * 1024 * 1024
type WireFile = { kind: "file"; base64: string } | { kind: "directory"; entries: { name: string; value: WireFile }[] }
type Budget = { bytes: number; entries: number }
const count = (budget: Budget, depth: number): void => {
  if (++budget.entries > 10_000 || depth > 64 || budget.bytes > 16 * 1024 * 1024) throw new Error("Docker file transfer exceeds its bounds")
}

export async function packFile(value: FileValue, budget: Budget = { bytes: 0, entries: 0 }, depth = 0): Promise<WireFile> {
  count(budget, depth)
  if (value.kind === "directory") {
    const entries: { name: string; value: WireFile }[] = []
    for (const entry of value.entries) entries.push({ name: entry.name, value: await packFile(entry.value, budget, depth + 1) })
    return { kind: "directory", entries }
  }
  if (!Number.isSafeInteger(value.size) || value.size < 0 || (budget.bytes += value.size) > 16 * 1024 * 1024) throw new Error("Docker file transfer exceeds its bounds")
  const bytes = await value.read()
  if (bytes.length !== value.size) throw new Error("file changed during Docker transfer")
  return { kind: "file", base64: Buffer.from(bytes).toString("base64") }
}

export function unpackFile(value: unknown, budget: Budget = { bytes: 0, entries: 0 }, depth = 0): FileValue {
  count(budget, depth)
  if (!value || typeof value !== "object") throw new Error("invalid Docker file value")
  if ("kind" in value && value.kind === "file" && "base64" in value && typeof value.base64 === "string") {
    if (value.base64.length > Math.ceil((16 * 1024 * 1024 - budget.bytes) / 3) * 4) throw new Error("Docker file transfer exceeds its bounds")
    const bytes = Buffer.from(value.base64, "base64")
    if ((budget.bytes += bytes.length) > 16 * 1024 * 1024 || bytes.toString("base64") !== value.base64) throw new Error("invalid Docker file bytes")
    return { kind: "file", size: bytes.length, read: () => Uint8Array.from(bytes) }
  }
  if ("kind" in value && value.kind === "directory" && "entries" in value && Array.isArray(value.entries)) {
    const names = new Set<string>()
    return { kind: "directory", entries: value.entries.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || !("name" in entry) || typeof entry.name !== "string" || !("value" in entry)) throw new Error("invalid Docker directory entry")
      if (!entry.name || entry.name === "." || entry.name === ".." || /[/\\\0]/.test(entry.name) || names.has(entry.name)) throw new Error("invalid Docker directory name")
      names.add(entry.name)
      return { name: entry.name, value: unpackFile(entry.value, budget, depth + 1) }
    }) }
  }
  throw new Error("invalid Docker file value")
}
