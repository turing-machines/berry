import type { Block } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"

/** The exact local grammar of a processor-minted frame entry. The entry is
 * the child's initial head and stable frame identity; this record only names
 * the call slot that caused the fork. Graph authentication remains
 * Processor's responsibility. */
export const forkOf = (block: Block): Readonly<{ call: string; at: number }> | undefined => {
  if (block.provenance !== "processor" || block.body.kind !== "output") return undefined
  const completion = block.body.completion
  if (completion.stop !== "halt" || completion.call?.tool !== "call" || completion.calls !== undefined || completion.reasoning !== undefined || completion.content.length !== 1) return undefined
  const part = completion.content[0]
  if (part?.kind !== "json" || !CanonicalCodec.isRecord(part.value) || Object.keys(part.value).length !== 1) return undefined
  const fork = part.value["fork"]
  if (!CanonicalCodec.isRecord(fork) || Object.keys(fork).length !== 2) return undefined
  if (typeof fork["call"] !== "string" || !Number.isSafeInteger(fork["at"]) || (fork["at"] as number) < 0) return undefined
  return { call: fork["call"], at: fork["at"] as number }
}
