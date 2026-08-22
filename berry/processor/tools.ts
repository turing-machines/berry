import type { Json } from "../tape/hash.ts"
import type { Call, Content, ToolName } from "../tape/block.ts"
import type { Registers } from "./registers.ts"
import type { Context } from "./compile.ts"

/**
 * The step's tool definitions are its PERMISSIONS (D17, P§4.8): there is
 * no mode bit — the executor never reaches the ISA (E2), and the "mode" of
 * a step is the list of tools handed to it. compile renders only that
 * list, parse admits a call only from it; a call outside it is a trap,
 * never an execution. The shape faces the wire (name, description,
 * parameters — JSON schema), as the world's tools declare it. Serving a
 * tool is never the processor's: the loop hands the call to `serve` — the
 * world's or the monitor's hand — and records the answer.
 */
export type ToolDefinition = Readonly<{ name: ToolName; description: string; parameters: Json }>

export type Serve = (call: Call, registers: Registers, context: Context) => Promise<Content>
