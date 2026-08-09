import type { JsonValue } from "../core/json.ts"
import type { ToolName } from "../core/names.ts"
import type { LlmToolDeclaration } from "../ports/llm.ts"

/**
 * The serializable systool contract value used by each SystoolTable entry
 * (§13). The table pairs one contract with one handler; ACI consumes the
 * capability-filtered contract values and adds wording but cannot change
 * semantics or authority. Within one block-codec version a systool ToolName
 * denotes one stable contract.
 */
export type SystoolContract = Readonly<{
  name: ToolName
  description: string
  /** LLM-facing input declaration (JSON-Schema-shaped). */
  input: JsonValue
  /** The exact field on a successful result (§10 table). */
  success: string
  /** External capability the table entry requires; composition can expose
   * only entries whose requirements it supplies (§10). */
  capability?: "computer"
}>

export const toolDeclaration = (contract: SystoolContract): LlmToolDeclaration => ({
  name: contract.name,
  description: contract.description,
  input: contract.input,
})
