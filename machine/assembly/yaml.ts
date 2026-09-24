import type { Json } from "../record/canonical.ts"

/** A strict reader for the part of YAML that declarations use: block mappings and sequences, flow collections,
 * quoted and plain scalars, literal and folded block scalars, and comments. Plain scalars resolve by the YAML 1.2
 * core schema, so `no` stays a string. Everything else, such as anchors, aliases, tags, complex keys, repeated
 * keys, tabs in indentation and values JSON cannot hold, is refused with its line, never guessed. */
export class YamlError extends Error {}

type Line = Readonly<{ number: number; indent: number; text: string }>

const fail = (line: number, reason: string): never => {
  throw new YamlError(`line ${line}: ${reason}`)
}

/** The text of a line without a trailing comment. A `#` starts a comment only outside quotes, after whitespace. */
const uncomment = (text: string): string => {
  let quote: string | undefined
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (quote === "\"" && char === "\\") at++
    else if (quote !== undefined) { if (char === quote) quote = undefined }
    else if (char === "\"" || char === "'") quote = char
    else if (char === "#" && (at === 0 || /\s/.test(text[at - 1]!))) return text.slice(0, at).trimEnd()
  }
  return text.trimEnd()
}

const INT = /^[-+]?[0-9]+$/
const FLOAT = /^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/

/** A plain scalar resolved by the YAML 1.2 core schema. */
const plain = (text: string, line: number): Json => {
  if (/^(null|Null|NULL|~)?$/.test(text)) return null
  if (/^(true|True|TRUE)$/.test(text)) return true
  if (/^(false|False|FALSE)$/.test(text)) return false
  if (INT.test(text)) {
    const value = Number(text)
    return Number.isSafeInteger(value) ? value : fail(line, `${text} is too large an integer to hold exactly`)
  }
  if (FLOAT.test(text)) return Number(text)
  if (/^[-+]?\.(inf|Inf|INF|nan|NaN|NAN)$/.test(text) || /^0[ox]/.test(text)) return fail(line, `${text} is not a value this reader holds`)
  if (/^[&*!%@`]/.test(text)) return fail(line, `${text[0]} (anchors, aliases, tags, directives and reserved indicators) is not supported`)
  if (/^[-?|>](\s|$)/.test(text)) return fail(line, `${text} is not a value that can start here`)
  if (/:\s/.test(text) || text.endsWith(":")) return fail(line, `"${text}" holds ": "; quote the value`)
  return text
}

const ESCAPES: { readonly [char: string]: string } = { "\"": "\"", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", "0": "\0", " ": " " }

/** Reads a quoted scalar starting at `from`; returns its value and the position after the closing quote. */
const quoted = (text: string, from: number, line: number): [string, number] => {
  const quote = text[from]!
  let value = ""
  for (let at = from + 1; at < text.length; at++) {
    const char = text[at]!
    if (quote === "'" && char === "'") {
      if (text[at + 1] === "'") { value += "'"; at++; continue }
      return [value, at + 1]
    }
    if (quote === "\"" && char === "\"") return [value, at + 1]
    if (quote === "\"" && char === "\\") {
      const next = text[++at]
      if (next === "u") {
        const hex = text.slice(at + 1, at + 5)
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail(line, "a \\u escape needs four hex digits")
        value += String.fromCharCode(parseInt(hex, 16))
        at += 4
      } else if (next !== undefined && ESCAPES[next] !== undefined) value += ESCAPES[next]
      else fail(line, `the escape \\${next ?? ""} is not supported`)
      continue
    }
    value += char
  }
  return fail(line, "a quoted value is not closed on its line")
}

/** A flow collection or scalar, read from one logical line. */
class Flow {
  #at = 0
  readonly #text: string
  readonly #line: number

  constructor(text: string, line: number) {
    this.#text = text
    this.#line = line
  }

  static read(text: string, line: number): Json {
    const flow = new Flow(text, line)
    const value = flow.#value()
    flow.#space()
    if (flow.#at !== text.length) fail(line, `unexpected ${JSON.stringify(text.slice(flow.#at))} after a value`)
    return value
  }

  #space(): void {
    while (this.#at < this.#text.length && /\s/.test(this.#text[this.#at]!)) this.#at++
  }

  #value(): Json {
    this.#space()
    const char = this.#text[this.#at]
    if (char === "[") return this.#sequence()
    if (char === "{") return this.#mapping()
    if (char === "\"" || char === "'") {
      const [value, next] = quoted(this.#text, this.#at, this.#line)
      this.#at = next
      return value
    }
    const start = this.#at
    while (this.#at < this.#text.length && !",]}".includes(this.#text[this.#at]!) && !(this.#text[this.#at] === ":" && /\s|$/.test(this.#text[this.#at + 1] ?? ""))) this.#at++
    return plain(this.#text.slice(start, this.#at).trim(), this.#line)
  }

  #sequence(): Json {
    this.#at++
    const items: Json[] = []
    for (;;) {
      this.#space()
      if (this.#text[this.#at] === "]") { this.#at++; return items }
      items.push(this.#value())
      this.#space()
      const next = this.#text[this.#at++]
      if (next === "]") return items
      if (next !== ",") return fail(this.#line, "a flow sequence needs , or ]")
    }
  }

  #mapping(): Json {
    this.#at++
    const entries = new Map<string, Json>()
    for (;;) {
      this.#space()
      if (this.#text[this.#at] === "}") { this.#at++; return Object.fromEntries(entries) }
      const key = this.#value()
      if (typeof key !== "string" && typeof key !== "number" && typeof key !== "boolean") return fail(this.#line, "a key is a scalar")
      this.#space()
      if (this.#text[this.#at] !== ":") return fail(this.#line, `key ${String(key)} has no value`)
      this.#at++
      if (entries.has(String(key))) fail(this.#line, `key ${String(key)} repeats`)
      entries.set(String(key), this.#value())
      this.#space()
      const next = this.#text[this.#at++]
      if (next === "}") return Object.fromEntries(entries)
      if (next !== ",") return fail(this.#line, "a flow mapping needs , or }")
    }
  }
}

/** Where a block mapping key ends: the first `:` followed by a space or the end, outside quotes and brackets. */
const keyEnd = (text: string): number => {
  if (text.startsWith("\"") || text.startsWith("'")) {
    try {
      const [, after] = quoted(text, 0, 0)
      return text[after] === ":" && /\s|$/.test(text[after + 1] ?? "") ? after : -1
    } catch {
      return -1
    }
  }
  if (/^[[{]/.test(text)) return -1
  for (let at = 0; at < text.length; at++) if (text[at] === ":" && /\s|$/.test(text[at + 1] ?? "")) return at
  return -1
}

const balance = (text: string): number => {
  let depth = 0
  let quote: string | undefined
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (quote === "\"" && char === "\\") at++
    else if (quote !== undefined) { if (char === quote) quote = undefined }
    else if (char === "\"" || char === "'") quote = char
    else if (char === "[" || char === "{") depth++
    else if (char === "]" || char === "}") depth--
  }
  return depth
}

class Reader {
  readonly #raw: readonly string[]
  #at = 0

  constructor(text: string) {
    if (text.includes("\t")) {
      const line = text.split("\n").findIndex(row => /^\s*\t/.test(row))
      if (line >= 0) fail(line + 1, "a tab indents this line; indent with spaces")
    }
    this.#raw = text.replace(/\r\n/g, "\n").split("\n")
  }

  static read(text: string): Json {
    const reader = new Reader(text)
    const first = reader.#peek()
    if (first === undefined) return null
    if (first.indent !== 0) fail(first.number, "the document is indented")
    const value = reader.#block()
    const rest = reader.#peek()
    if (rest !== undefined) fail(rest.number, "unexpected indentation")
    return value
  }

  /** The next line holding content, skipping blank lines and comments. */
  #peek(): Line | undefined {
    while (this.#at < this.#raw.length) {
      const raw = this.#raw[this.#at]!
      const text = uncomment(raw.trimStart())
      if (text.length > 0) {
        if (/^(---|\.\.\.)(\s|$)/.test(text)) fail(this.#at + 1, "several documents in one text are not supported")
        return { number: this.#at + 1, indent: raw.length - raw.trimStart().length, text }
      }
      this.#at++
    }
    return undefined
  }

  /** A block mapping or sequence at the indentation of its first line. */
  #block(): Json {
    const line = this.#peek()!
    return /^-(\s|$)/.test(line.text) ? this.#sequence(line.indent) : this.#mapping(line.indent)
  }

  #mapping(indent: number): Json {
    // A map, so a key such as __proto__ is an ordinary key and never an object's prototype.
    const entries = new Map<string, Json>()
    for (let line = this.#peek(); line !== undefined && line.indent >= indent; line = this.#peek()) {
      if (line.indent > indent) fail(line.number, "unexpected indentation")
      if (/^-(\s|$)/.test(line.text)) fail(line.number, "a sequence item where a key was expected")
      if (/^\?(\s|$)/.test(line.text)) fail(line.number, "complex keys are not supported")
      const end = keyEnd(line.text)
      if (end < 0) fail(line.number, `"${line.text}" is not a key: value pair`)
      const head = line.text.slice(0, end).trim()
      const key = head.startsWith("\"") || head.startsWith("'") ? quoted(head, 0, line.number)[0] : head
      if (key === "<<") fail(line.number, "merge keys are not supported")
      if (/^[&*!]/.test(key)) fail(line.number, "anchors, aliases and tags are not supported")
      if (entries.has(key)) fail(line.number, `key ${key} repeats`)
      entries.set(key, this.#value(line, line.text.slice(end + 1).trim(), indent))
    }
    return Object.fromEntries(entries)
  }

  #sequence(indent: number): Json {
    const items: Json[] = []
    for (let line = this.#peek(); line !== undefined && line.indent >= indent; line = this.#peek()) {
      if (line.indent > indent) fail(line.number, "unexpected indentation")
      if (!/^-(\s|$)/.test(line.text)) break
      const rest = line.text.slice(1).trimStart()
      const offset = line.text.length - rest.length
      if (rest.length > 0 && (keyEnd(rest) >= 0 || /^-(\s|$)/.test(rest))) {
        // An item that opens a nested block on its own line reads as if it began on the next line, indented.
        this.#rewrite(line, indent + offset, rest)
        items.push(this.#block())
      } else items.push(this.#value(line, rest, indent))
    }
    return items
  }

  #rewrite(line: Line, indent: number, text: string): void {
    const raw = this.#raw as string[]
    raw[line.number - 1] = `${" ".repeat(indent)}${text}`
  }

  /** The value after a key or a dash: a nested block, a block scalar, a flow collection or a scalar. */
  #value(line: Line, text: string, indent: number): Json {
    this.#at = line.number
    if (text.length === 0) {
      const next = this.#peek()
      if (next === undefined) return null
      if (next.indent > indent) return this.#block()
      // A sequence may sit at its key's own indentation.
      if (next.indent === indent && /^-(\s|$)/.test(next.text) && !/^-(\s|$)/.test(line.text)) return this.#sequence(indent)
      return null
    }
    if (/^[|>]/.test(text)) return this.#scalar(line, text, indent)
    if (/^[[{]/.test(text)) {
      let flow = text
      while (balance(flow) > 0) {
        const next = this.#raw[this.#at]
        if (next === undefined) fail(line.number, "a flow collection is not closed")
        this.#at++
        flow += ` ${uncomment(next!.trim())}`
      }
      return Flow.read(flow, line.number)
    }
    const value = text.startsWith("\"") || text.startsWith("'") ? Flow.read(text, line.number) : plain(text, line.number)
    const next = this.#peek()
    if (next !== undefined && next.indent > indent) fail(next.number, "a value continues on this line; use a block scalar (| or >) or quotes on one line")
    return value
  }

  /** A literal (|) or folded (>) block scalar, with optional - or + chomping. */
  #scalar(line: Line, header: string, indent: number): string {
    const match = /^([|>])([-+]?)$/.exec(header)
    if (match === null) return fail(line.number, `block scalar header ${header} is not supported`)
    const [, style, chomp] = match
    const lines: string[] = []
    let content: number | undefined
    while (this.#at < this.#raw.length) {
      const raw = this.#raw[this.#at]!
      const blank = raw.trim().length === 0
      const depth = raw.length - raw.trimStart().length
      if (!blank && depth <= indent) break
      if (!blank) content ??= depth
      if (!blank && depth < content!) fail(this.#at + 1, "a block scalar line is less indented than its first line")
      lines.push(blank ? "" : raw.slice(content))
      this.#at++
    }
    let trailing = 0
    while (lines.length > 0 && lines.at(-1) === "") { lines.pop(); trailing++ }
    const body = style === "|" ? lines.join("\n") : lines.reduce((text, row, at) => {
      if (at === 0) return row
      const previous = lines[at - 1]!
      const kept = row === "" || previous === "" || /^\s/.test(row) || /^\s/.test(previous)
      return text + (kept ? "\n" : " ") + row
    }, "").replace(/ ?\n\n/g, "\n")
    if (lines.length === 0) return ""
    return chomp === "-" ? body : chomp === "+" ? body + "\n".repeat(trailing + 1) : `${body}\n`
  }
}

export const parseYaml = (text: string): Json => Reader.read(text)
