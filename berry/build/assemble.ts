export type SourcePart = string | Readonly<{ symbol: string }>

export type SourceUnit = Readonly<{
  symbol: string
  source: readonly SourcePart[]
}>

export type Source = Readonly<{
  entry: string
  units: readonly SourceUnit[]
}>

export type ObjectPart =
  | Readonly<{ kind: "text"; bytes: Uint8Array }>
  | Readonly<{ kind: "relocation"; symbol: string }>

export type ObjectUnit = Readonly<{
  symbol: string
  parts: readonly ObjectPart[]
}>

export type ObjectCode = Readonly<{
  entry: string
  units: ReadonlyMap<string, ObjectUnit>
}>

/** Encode source text while leaving symbolic addresses for link. */
export const assemble = (source: Source): ObjectCode => {
  if (source.entry === "") throw new Error("source entry is empty")
  const encoder = new TextEncoder()
  const units = new Map<string, ObjectUnit>()
  for (const unit of source.units) {
    if (unit.symbol === "") throw new Error("source symbol is empty")
    if (units.has(unit.symbol)) throw new Error(`source symbol occurs twice: ${unit.symbol}`)
    const parts: ObjectPart[] = []
    const text = (value: string): void => {
      if (value === "") return
      const encoded = encoder.encode(value)
      const prior = parts.at(-1)
      if (prior?.kind === "text") {
        const joined = new Uint8Array(prior.bytes.length + encoded.length)
        joined.set(prior.bytes)
        joined.set(encoded, prior.bytes.length)
        parts[parts.length - 1] = { kind: "text", bytes: joined }
      } else parts.push({ kind: "text", bytes: encoded })
    }
    for (const part of unit.source) {
      if (typeof part === "string") text(part)
      else {
        if (part.symbol === "") throw new Error(`unit ${unit.symbol} has an empty relocation`)
        parts.push({ kind: "relocation", symbol: part.symbol })
      }
    }
    units.set(unit.symbol, Object.freeze({ symbol: unit.symbol, parts: Object.freeze(parts) }))
  }
  if (!units.has(source.entry)) throw new Error(`entry does not name a source unit: ${source.entry}`)
  return Object.freeze({ entry: source.entry, units })
}
