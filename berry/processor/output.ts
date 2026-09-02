import type { Output, OutputItem } from "../memory/block.ts"
import type { ModelResponse } from "../model/model.ts"

/** The sole transformation from the model port into durable Memory matter. */
export const outputOf = (response: ModelResponse): Output => {
  const emitted: OutputItem[] = response.output.map((item) => item.type === "text"
    ? { kind: "text", text: item.text }
    : { kind: "call", tool: item.name, args: item.args })
  return {
    status: response.status,
    items: emitted,
    ...(response.status === "incomplete" ? { reason: response.reason } : {}),
    ...(response.continuation === undefined ? {} : { continuation: response.continuation }),
    ...(response.usage === undefined ? {} : { usage: response.usage }),
  }
}
