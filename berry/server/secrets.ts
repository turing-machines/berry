import type { IncomingMessage, ServerResponse } from "node:http"
import { parseJson } from "../utils/parse-json.cjs"
import { SECRET_MAX, SECRET_NAME, SecretRefused, type SecretEntry, type Secrets } from "../world/secrets.ts"
import { answer, fault, headers } from "./answer.ts"
import type { WireSecret, WireSecrets } from "./wire.ts"

/** What the door needs of the machine's one owner of secrets. */
export type SecretsPort = Pick<Secrets, "vendor" | "names" | "put" | "allow" | "forget">

/** A body holds one value and its uses: JSON escapes widen a value at most sixfold, and a use list is short. */
export const SECRET_BODY_BYTES = SECRET_MAX * 6 + 16 * 1024
/** A secret is used at a few places; a longer list is a mistake in what was sent. */
const USES_MAX = 64
const NO_STORE = { "cache-control": "no-store" }
const BODY_WORDS = `A secret is sent as JSON {"value": "…", "uses": ["https://api.example.com", "exec", "mcp:server"]} of at most ${SECRET_BODY_BYTES} bytes; a standing secret's uses change without a value`

const wire = (entry: SecretEntry): WireSecret => ({ name: entry.name, uses: entry.uses, hint: entry.hint, updated: entry.updated, ...(entry.used === undefined ? {} : { used: entry.used }) })

/** A body read strictly: bounded, parsed without repair. The door's shared reader repairs malformed JSON, which could
 * make a mistyped value into another value, and a parser's fault quotes the text it failed on, which here is a
 * secret; so a body that is not JSON is refused in fixed words, never with a word of what it held. */
const strictBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += bytes.length
    if (size > SECRET_BODY_BYTES) throw new SecretRefused(BODY_WORDS)
    chunks.push(bytes)
  }
  try { return parseJson(Buffer.concat(chunks).toString("utf8"), { repair: false }) } catch { throw new SecretRefused(BODY_WORDS) }
}

/** The door of the machine's secrets, beside the Settings pane and the card that asks for a key: `GET /secrets` names
 * them, `PUT /secrets/<NAME>` gives a value or changes where it may be used, `DELETE /secrets/<NAME>` forgets it.
 * A value crosses this door inward only: no answer carries one, no body is logged, every answer is `no-store`, and a
 * refusal speaks of names and uses alone. The values never pass the record, the chat or a model: the owner seals them
 * where the composition's vendor keeps them, and the redactor learns each before it is stored. */
export async function secretDoor(request: IncomingMessage, response: ServerResponse, name: string | undefined, secrets: SecretsPort | undefined): Promise<void> {
  if (secrets === undefined) { fault(response, 404, "secrets_unavailable", "This machine keeps no secrets store"); return }
  try {
    if (name === undefined) {
      if (request.method !== "GET") { fault(response, 405, "method_not_allowed"); return }
      const listed: WireSecrets = { vendor: secrets.vendor, secrets: (await secrets.names()).map(wire) }
      answer(response, 200, listed, NO_STORE)
      return
    }
    if (!SECRET_NAME.test(name)) { fault(response, 400, "secret_name_invalid", "A secret's name is upper snake case, 2 to 64 characters (GITHUB_TOKEN)"); return }
    if (request.method === "DELETE") {
      await secrets.forget(name)
      response.writeHead(204, headers(NO_STORE))
      response.end()
      return
    }
    if (request.method !== "PUT") { fault(response, 405, "method_not_allowed"); return }
    const body = await strictBody(request)
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new SecretRefused(BODY_WORDS)
    const held = body as Readonly<Record<string, unknown>>
    const { value, uses } = held
    if (Object.keys(held).some(key => key !== "value" && key !== "uses") || (value !== undefined && typeof value !== "string")
      || !Array.isArray(uses) || uses.length > USES_MAX || uses.some(use => typeof use !== "string")) throw new SecretRefused(BODY_WORDS)
    const places = uses as readonly string[]
    let entry: SecretEntry
    if (typeof value === "string") entry = await secrets.put(name, value, places)
    else if ((await secrets.names()).some(standing => standing.name === name)) entry = await secrets.allow(name, places)
    else { fault(response, 400, "secret_value_required", `${name} is new: it is given with its value`); return }
    answer(response, 200, wire(entry), NO_STORE)
  } catch (error) {
    if (error instanceof SecretRefused) { fault(response, 400, "secret_refused", error.message); return }
    throw error
  }
}
