/**
 * The redaction the boundary applies. Credentials are recognized by name
 * convention; their values must never reach the tape — not from user input,
 * not from tool output.
 */

const CREDENTIAL = /(_API_KEY|_TOKEN|_SECRET|_KEY|_URL)$/

/**
 * Replace any known credential value with $NAME before text reaches the tape.
 * The tape is append-only and eternal; redaction must happen at the boundary
 * or not at all.
 */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text
  for (const [name, value] of Object.entries(env)) {
    if (!CREDENTIAL.test(name) || !value || value.length < 8) continue
    if (out.includes(value)) out = out.split(value).join(`$${name}`)
  }
  return out
}
