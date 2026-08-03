/**
 * The redaction the boundary applies. Credentials are recognized by name
 * convention; their values must never reach the tape — not from user input,
 * not from tool output.
 */

const CREDENTIAL = /(_API_KEY|_TOKEN|_SECRET|_KEY|_URL)$/

/**
 * The smallest projection worth stealing: any contiguous window of a secret
 * this long IS the secret leaking — `head -c 8` on a live key once laid
 * eight plain chars on the eternal tape, straight past a full-value match.
 * Shorter shreds carry too little entropy to redact without mangling
 * innocent text; a value shorter than the window is not redactable at all.
 */
const WINDOW = 8

/**
 * Replace any known credential value — or any window of it — before text
 * reaches the tape. The tape is append-only and eternal; redaction must
 * happen at the boundary or not at all. The mark says what it is: a bare
 * `$NAME` reads as an unexpanded variable and sends an honest model digging
 * for the "real" value until a partial dig slips through — the mark must
 * read as redaction, and name the variable that still expands to the value.
 */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text
  for (const [name, value] of Object.entries(env)) {
    if (!CREDENTIAL.test(name) || !value || value.length < WINDOW) continue
    const mark = `[$${name}: redacted]`
    if (value.includes('://')) {
      // A connection URL is structured prose: its scheme and host are
      // common words, and window-matching them would scrub "localhost"
      // out of innocent output everywhere. The whole value redacts as
      // one; the password inside it is the one opaque part, and that
      // part redacts by window like any secret.
      if (out.includes(value)) out = out.split(value).join(mark)
      const pass = /:\/\/[^/@:]*:([^@]+)@/.exec(value)?.[1]
      if (pass && pass.length >= WINDOW) out = scrub(out, pass, mark)
    } else {
      out = scrub(out, value, mark)
    }
  }
  return out
}

/**
 * Replace every maximal run of `text` that is a contiguous substring of
 * `value` at least WINDOW long — the full value is just the longest window.
 */
function scrub(text: string, value: string, mark: string): string {
  const grams = new Set<string>()
  for (let i = 0; i + WINDOW <= value.length; i++) grams.add(value.slice(i, i + WINDOW))
  let out = ''
  let i = 0
  while (i < text.length) {
    if (!grams.has(text.slice(i, i + WINDOW))) {
      out += text[i++]
      continue
    }
    let len = WINDOW
    while (i + len < text.length && value.includes(text.slice(i, i + len + 1))) len++
    out += mark
    i += len
  }
  return out
}
