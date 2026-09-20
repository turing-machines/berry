import { mkdirSync, openSync, readSync, closeSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { RotatingFile } from "../utils/log.ts"

/** Where a developer's stack keeps what it said: the Cloud's terminal, the phone's log. BERRY_DEV_LOGS names another. */
export const journalDirectory = (): string => process.env["BERRY_DEV_LOGS"] ?? resolve(import.meta.dirname, "../logs")

/** A log kept on disk whoever reads the terminal: `npm run dev | tail -3` showed three lines and kept none, so a
 * failure on the phone had no Cloud side to be read against (2026-09-19). The file is the one rotating log of
 * utils/log.ts: synchronous appends, a file past its size becomes .1, and the oldest of three goes. */
export class Journal {
  readonly file: string
  readonly #log: RotatingFile
  constructor(name: string, directory = journalDirectory()) {
    mkdirSync(directory, { recursive: true })
    this.file = join(directory, `${name}.log`)
    this.#log = new RotatingFile(this.file)
  }
  write(line: string): void {
    try { this.#log.append(`${line}\n`) } catch { /* a log that cannot be written never stops what it records */ }
  }
  /** The end of what is kept, for a writer that resumes where it stopped. */
  tail(bytes = 8192): string {
    try {
      const size = statSync(this.file).size
      const held = Buffer.alloc(Math.min(bytes, size))
      const descriptor = openSync(this.file, "r")
      try { readSync(descriptor, held, 0, held.length, size - held.length) } finally { closeSync(descriptor) }
      return held.toString("utf8")
    } catch { return "" }
  }
}

// `command | node scripts/dev-log.ts cloud`: every line goes on to the terminal as it came and into the journal under
// its time. It outlives the terminal's reader and the signals that end the stack, so the last words are kept too.
if (import.meta.main) {
  const journal = new Journal(process.argv[2] ?? "dev")
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGPIPE"] as const) process.on(signal, () => {})
  process.stdout.on("error", () => {})
  journal.write(`${new Date().toISOString()} ---- ${process.argv[2] ?? "dev"} journal opened ----`)
  let rest = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk: string) => {
    try { process.stdout.write(chunk) } catch { /* the terminal's reader left; the journal stays */ }
    const lines = (rest + chunk).split("\n")
    rest = lines.pop() ?? ""
    const time = new Date().toISOString()
    // Colour codes are the terminal's; the file holds the words.
    for (const line of lines) journal.write(`${time} ${line.replace(/\x1b\[[0-9;]*m/g, "")}`)
  })
  process.stdin.on("end", () => { if (rest) journal.write(`${new Date().toISOString()} ${rest}`); process.exit(0) })
}
