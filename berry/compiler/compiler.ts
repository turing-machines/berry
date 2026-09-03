export type SourcePart = string | Readonly<{ symbol: string }>

export type SourceUnit = Readonly<{
  symbol: string
  source: readonly SourcePart[]
}>

export type SourceProgram = Readonly<{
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

export type ObjectProgram = Readonly<{
  entry: string
  units: ReadonlyMap<string, ObjectUnit>
}>

/** Compile source text to object code; symbolic references remain for the linker. */
export const compile = (program: SourceProgram): ObjectProgram => {
  if (program.entry === "") throw new Error("program entry is empty")
  const encoder = new TextEncoder()
  const units = new Map<string, ObjectUnit>()
  for (const unit of program.units) {
    if (unit.symbol === "") throw new Error("source symbol is empty")
    if (units.has(unit.symbol)) throw new Error(`source symbol occurs twice: ${unit.symbol}`)
    const parts: ObjectPart[] = []
    const text = (value: string): void => {
      if (value === "") return
      const prior = parts.at(-1)
      if (prior?.kind === "text") {
        const joined = new Uint8Array(prior.bytes.length + encoder.encode(value).length)
        joined.set(prior.bytes)
        joined.set(encoder.encode(value), prior.bytes.length)
        parts[parts.length - 1] = { kind: "text", bytes: joined }
      } else parts.push({ kind: "text", bytes: encoder.encode(value) })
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
  if (!units.has(program.entry)) throw new Error(`entry does not name a source unit: ${program.entry}`)
  return Object.freeze({ entry: program.entry, units })
}
