import type { Json } from "../tape/hash.ts"
import type { Completion, Name } from "../tape/block.ts"
import type { Context } from "../machine/compile.ts"
import type { Model, Sampling } from "../model/model.ts"

/**
 * The openai-chat dialect adapter (§4): vendor spellings are absorbed here
 * and mapped into the tape's canonical stop vocabulary — the machine never
 * sees a vendor word. The trap table projects as wire tools, narrowed by
 * the head's mask (§5: config.tools names which entries project). Calls
 * pair with results by the machine's own topology: the wire call id IS the
 * trap output's tape address.
 */

/** The wire projection of the machine instructions. One entry per trap
 * table row — a drift between the two tables is pinned by a witness. */
export const INSTRUCTION_WIRE: Readonly<{ [tool: string]: Readonly<{ description: string; parameters: Json }> }> = {
  bind: {
    description:
      "Bind a name to a block address; value null unbinds. Reserved names system/model/after/tools configure the head. The recorded result IS the effect.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "the name to bind" },
        value: {
          description: "a sha256:… address, a standing name, an array of instruction names (for tools), or null to unbind",
        },
      },
      required: ["name"],
    },
  },
  load: {
    description: "Read a named or addressed block's content into this result. Applies nothing, restores nothing.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "a standing name or a sha256:… address" } },
      required: ["name"],
    },
  },
  boot: {
    description:
      "Power on a NEW head: write its boot block — the base of every future fold. Restart does not exist: to talk to a head send, to end it close, new work is a new boot.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "the new head's address" },
        input: { type: "string", description: "the first activation, creating the debt" },
        bindings: { type: "object", description: "grants: { name: address-or-your-standing-name }" },
        config: { type: "object", description: "system/model/after pins and a tools mask; omitting tools hands your own mask" },
      },
      required: ["name"],
    },
  },
  send: {
    description:
      "Deliver a block or text into another head's input queue — one-way. The acknowledgment is enqueued, not answered; answers, if any, arrive as future inputs.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "the target head" },
        value: { description: "text, JSON, a sha256:… address, or a standing name" },
      },
      required: ["to", "value"],
    },
  },
  close: {
    description: "End a trace with a terminal, forever. Without head: close yourself. The trace stays readable but takes no input.",
    parameters: {
      type: "object",
      properties: { head: { type: "string", description: "the head to close; omit to close yourself" } },
    },
  },
}

/** Flatten canonical content parts into wire text: text speaks, json spells
 * itself, a block part spells its address (bind or load reads it back). */
export const textOfParts = (content: Json): string => {
  if (!Array.isArray(content)) return ""
  const out: string[] = []
  for (const part of content) {
    if (typeof part !== "object" || part === null || Array.isArray(part)) continue
    const held = part as { [key: string]: Json }
    if (held["kind"] === "text" && typeof held["text"] === "string") out.push(held["text"])
    else if (held["kind"] === "json") out.push(JSON.stringify(held["value"]))
    else if (held["kind"] === "block" && typeof held["block"] === "string") out.push(held["block"])
  }
  return out.join("\n")
}

type WireMessage = { [key: string]: Json }

/** The dialect caps a call id at 64 characters; the bare digest is the
 * address inside the cap — still minted by our own tape, never by the wire. */
const wireCallId = (call: string): string => (call.startsWith("sha256:") ? call.slice(7) : call.slice(0, 64))

/** Render the canonical context onto the wire. A trap output and its result
 * always ride the trace in the same breath (§3 pairing law), so pairing is
 * positional: the result's call — the trap output's tape address — becomes
 * the wire call id on both sides. A result whose trap fell outside the
 * window (the after cursor cut it) renders as delivered information. */
export const wireMessages = (context: Context): readonly WireMessage[] => {
  const out: WireMessage[] = []
  const standing = context.system.map((held) => textOfParts(held)).filter((held) => held !== "")
  if (standing.length > 0) out.push({ role: "system", content: standing.join("\n\n") })

  let pending: { at: number; call: Readonly<{ tool: string; args: Json }> } | undefined
  for (const message of context.messages) {
    if (typeof message !== "object" || message === null || Array.isArray(message)) continue
    const held = message as { [key: string]: Json }
    const role = held["role"]
    if (role === "user") {
      out.push({ role: "user", content: textOfParts(held["content"] ?? null) })
    } else if (role === "assistant") {
      const text = textOfParts(held["content"] ?? null)
      out.push({ role: "assistant", content: text === "" ? null : text })
      const call = held["call"]
      pending =
        typeof call === "object" && call !== null && !Array.isArray(call)
          ? { at: out.length - 1, call: call as { tool: string; args: Json } }
          : undefined
    } else if (role === "result") {
      const call = typeof held["call"] === "string" ? (held["call"] as string) : ""
      const text = textOfParts(held["content"] ?? null)
      if (pending !== undefined && call !== "") {
        const assistant = out[pending.at] as WireMessage
        const id = wireCallId(call)
        assistant["tool_calls"] = [
          {
            id,
            type: "function",
            function: { name: pending.call.tool, arguments: JSON.stringify(pending.call.args ?? {}) },
          },
        ]
        out.push({ role: "tool", tool_call_id: id, content: text })
      } else {
        out.push({ role: "user", content: text }) // the window begins mid-pair: delivered information, not a wire pair
      }
      pending = undefined
    }
  }
  return out
}

/** The trap table's wire projection, narrowed by the head's mask. */
export const wireTools = (mask?: readonly Name[]): readonly Json[] =>
  Object.entries(INSTRUCTION_WIRE)
    .filter(([name]) => mask === undefined || mask.includes(name))
    .map(([name, held]) => ({ type: "function", function: { name, description: held.description, parameters: held.parameters } }))

/** Read a vendor completion into the canonical vocabulary. Every dialect
 * word dies here: finish reasons map to the tape's stop spellings, the
 * first tool call is the trap, arguments parse charitably. */
export const readCompletion = (payload: Json): Completion => {
  const root = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? (payload as { [key: string]: Json }) : {}
  const choices = root["choices"]
  const choice = Array.isArray(choices) && choices.length > 0 ? choices[0] : undefined
  const held = typeof choice === "object" && choice !== null && !Array.isArray(choice) ? (choice as { [key: string]: Json }) : {}
  const message =
    typeof held["message"] === "object" && held["message"] !== null && !Array.isArray(held["message"])
      ? (held["message"] as { [key: string]: Json })
      : {}

  const content: { kind: "text"; text: string }[] = []
  if (typeof message["content"] === "string" && message["content"] !== "") {
    content.push({ kind: "text", text: message["content"] })
  }

  const calls = message["tool_calls"]
  if (Array.isArray(calls) && calls.length > 0) {
    const first = calls[0]
    const call = typeof first === "object" && first !== null && !Array.isArray(first) ? (first as { [key: string]: Json }) : {}
    const fn =
      typeof call["function"] === "object" && call["function"] !== null && !Array.isArray(call["function"])
        ? (call["function"] as { [key: string]: Json })
        : {}
    const spelled = typeof fn["name"] === "string" ? fn["name"] : ""
    const tool = spelled.replace(/^(functions?[./]|tools[./])/, "") // tools/<name> and <name> are the same tool
    let args: Json = null
    const raw = fn["arguments"]
    if (typeof raw === "string") {
      try {
        args = JSON.parse(raw) as Json
      } catch {
        args = raw // the services read charitably and teach on the fault
      }
    } else if (raw !== undefined) {
      args = raw
    }
    return { stop: "trap", content, call: { tool, args } }
  }

  const reason = held["finish_reason"]
  const stop = reason === "length" ? "watchdog" : reason === "content_filter" ? "policy" : "halt"
  return { stop, content }
}

export type Fetcher = (url: string, init: Readonly<{ method: string; headers: { [key: string]: string }; body: string }>) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

export type OpenAIChatSeat = Readonly<{
  baseUrl: string
  key: string
  wire: string
  maxTokensParam: "max_tokens" | "max_completion_tokens"
  maxOutput?: number
  temperature?: number
  fetcher?: Fetcher
}>

/** A seated compute organ speaking the openai-chat dialect. */
export class OpenAIChatModel implements Model {
  private readonly seat: OpenAIChatSeat
  private readonly fetcher: Fetcher

  constructor(seat: OpenAIChatSeat) {
    this.seat = seat
    this.fetcher = seat.fetcher ?? (globalThis.fetch as unknown as Fetcher)
  }

  async complete(context: Context, sampling: Sampling): Promise<Completion> {
    const body: { [key: string]: Json } = {
      model: this.seat.wire,
      messages: wireMessages(context) as unknown as Json,
      stream: false,
    }
    const tools = wireTools(context.tools)
    if (tools.length > 0) body["tools"] = tools as unknown as Json
    const temperature = sampling.temperature ?? this.seat.temperature
    if (temperature !== undefined) body["temperature"] = temperature
    if (this.seat.maxOutput !== undefined) body[this.seat.maxTokensParam] = this.seat.maxOutput

    const response = await this.fetcher(`${this.seat.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.seat.key}` },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`openai-chat ${this.seat.wire}: HTTP ${response.status} — ${text.slice(0, 300)}`)
    }
    let payload: Json
    try {
      payload = JSON.parse(text) as Json
    } catch {
      throw new Error(`openai-chat ${this.seat.wire}: the wire answered non-JSON — ${text.slice(0, 120)}`)
    }
    return readCompletion(payload)
  }
}
