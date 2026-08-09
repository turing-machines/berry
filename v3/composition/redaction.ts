/**
 * Host-credential redaction (§10). Composition owns the environment and the
 * name convention; everything else receives only the scrubbing function, so
 * no other layer ever holds the secret list. The law it enforces: text never
 * lands on the record or leaves toward eyes carrying a credential value —
 * the mark that replaces it names the credential and counts its characters,
 * so a scrubbed value reads as evidence that a live value flowed, never as
 * absence.
 */
const SECRET_NAME = /(_API_KEY|_TOKEN|_SECRET|_PASSWORD|_KEY)$/

/** Below this length a value is too generic to scrub without corrupting
 * ordinary text (e.g. "true", "8080"). */
const MIN_SECRET_LENGTH = 8

export type Redactor = (text: string) => string

export const buildRedactor = (env: Readonly<{ [name: string]: string | undefined }>): Redactor => {
  const secrets = Object.entries(env)
    .filter(
      (entry): entry is [string, string] =>
        SECRET_NAME.test(entry[0]) && typeof entry[1] === "string" && entry[1].length >= MIN_SECRET_LENGTH,
    )
    // Longest value first: a secret containing another secret scrubs whole.
    .sort((a, b) => b[1].length - a[1].length)
  if (secrets.length === 0) return (text) => text
  return (text) => {
    let out = text
    for (const [name, value] of secrets) {
      if (out.includes(value)) out = out.split(value).join(`[redacted ${name}, ${value.length} chars]`)
    }
    return out
  }
}
