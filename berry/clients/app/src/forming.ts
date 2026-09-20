import type { WireConversation, WireGenerating, WireJson, WireSession } from "../../../server/wire.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

type Message = WireConversation["messages"][number]

/** The fields of a call's argument that have come whole, read from the beginning of its text while the rest is still
 * being written: a name, a colon, and a string, a number or a word that has closed. A string still open, a file's
 * content being written, is not there yet and is left out. Agnostic of the tool: whatever names the call's subject,
 * a path, an address, a query, a command, stands as soon as it is whole. */
export const partialArgs = (head: string): WireJson => {
  const fields: Record<string, WireJson> = {}
  for (const match of head.matchAll(/"([A-Za-z_][\w-]*)"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?=\s*[,}])|true|false|null)/g)) {
    try { if (!(match[1]! in fields)) fields[match[1]!] = parseJson(match[2]!) as WireJson } catch { /* an escape cut at the head's end */ }
  }
  return fields
}

/** The step a generation is making, in the shape it will have once it lands: the note said before its calls, and each
 * call the stream has named, with what is whole of its argument and how much of it has come. It stands at the end of
 * the conversation while the generation lasts, so whatever reads the conversation, the work stream with its spinner,
 * the presence pill, a session's standing, shows it by the one rule it shows any running call by; when the step lands,
 * the record's own message takes its place. Nothing of it while no call is named: words alone may be the reply
 * itself, which the feed shows whole. */
export const formingMessage = (generating: WireGenerating | undefined): Message | undefined => {
  if (generating === undefined || (generating.calls ?? []).length === 0) return undefined
  const id = `forming:${generating.at}`
  return { id, at: generating.at, role: "assistant", content: generating.text === undefined ? [] : [{ kind: "text", text: generating.text }],
    calls: generating.calls!.map((call, index) => ({ id: `${id}:${index}`, tool: call.tool, args: partialArgs(call.head), forming: call.chars })) }
}

/** A conversation with the step being made at its end. */
export const withForming = <T extends Readonly<{ messages: readonly Message[]; settled?: readonly string[] }>>(conversation: T | undefined, generating: WireGenerating | undefined): T | undefined => {
  const forming = formingMessage(generating)
  return conversation === undefined || forming === undefined || conversation.settled?.includes(generating!.at) || conversation.messages.some(message => message.at === generating!.at)
    ? conversation : { ...conversation, messages: [...conversation.messages, forming] }
}

/** A session as it stands with the call its generation is writing: the list's own word for it, `calling <tool>`. */
export const sessionForming = (session: WireSession, generating: WireGenerating | undefined): WireSession => {
  const tool = generating?.done === true ? undefined : generating?.calls?.at(-1)?.tool
  return tool === undefined ? session : { ...session, busy: true, doing: `calling ${tool}` }
}
