import type { Dialect, TextDecoder } from '../models/dialect.ts'
import { plainDialect } from '../models/dialect.ts'

// DeepSeek V4 serializes tool calls as DSML: <｜DSML｜tool_calls>, <｜DSML｜invoke
// name="...">, <｜DSML｜parameter name="..." string="true|false">value</｜DSML｜parameter>
// (encoding/encoding_dsv4.py in the published model repository, read 2026-10-03).
// Live builds received responses whose text was a stray fragment of that markup
// beside the parsed calls, cut at different places by the serving route and
// sometimes after a paragraph of prose: `｜DSML｜ parameter name="id" string="true">x`,
// `parameter name="action" string="true">new`, `="id" string="true">invoice_intake`,
// `...bookings.\n\n="id" string="true">invoice_intake`, `...service.\n\n paramet`.
// Such text is never prose for the user; the response is an invalid
// representation and is generated again through the common correction path.
const token = '｜DSML｜'
const line = /^\s*(?:<\/?｜DSML｜|｜DSML｜|parameter name="|invoke name="|="[^"\n]*" string="(?:true|false)">)/
const opening = /="[^"\n]*" string="(?:true|false)">/
const openers = ['parameter name="', 'invoke name="']
// Every observed leak opened with one of these characters; other prose is
// shown at once, so that a short answer stays visible as it streams.
const starts = ['<', '｜', 'p', 'i', '=']
const decision = 160
const error = 'Model returned native tool markup as text instead of a tool call'

// A response opening with a character no leak opened with is prose at once;
// otherwise the first line, or the first 160 characters, decide whether it
// opens with markup. Prose is then appended as it arrives, and every completed
// line is checked. An unfinished last line that is the beginning of
// a parameter or invoke tag is markup too: the response is refused at its end.
class DeepSeekText implements TextDecoder {
  #value = ''
  #buffer = ''
  #seen = ''
  #decided = false
  #error: string | undefined

  get value(): string { return this.#value }
  get error(): string | undefined { return this.#error }
  // The invoke tag names the tool when the route left that part of the markup;
  // it may arrive in fragments after the refusal, so the name is read at the end.
  get markup(): Readonly<{name: string | null}> | undefined {
    return this.#error === undefined ? undefined : {name: /invoke name="([^"\n]+)"/.exec(this.#seen)?.[1] ?? null}
  }

  write(fragment: string): string {
    this.#seen += fragment
    if (this.#error) return ''
    const recent = this.#value.slice(-120) + this.#buffer + fragment
    if (recent.includes(token) || opening.test(recent)) return this.#refuse()
    if (this.#decided) return this.#append(fragment)
    this.#buffer += fragment
    const head = this.#buffer.trimStart()
    if (head && !starts.includes(head[0]!)) return this.#decide()
    if (!head.includes('\n') && head.length < decision) return ''
    return this.#decide()
  }

  finish(): string {
    if (this.#error) { this.#buffer = ''; return '' }
    const shown = this.#decided ? '' : this.#decide()
    if (this.#error) return shown
    const last = this.#value.slice(this.#value.lastIndexOf('\n') + 1).trim()
    if (last && (line.test(last) || openers.some(opener => opener.startsWith(last) || last.startsWith(opener)))) this.#refuse()
    return shown
  }

  #decide(): string {
    const head = this.#buffer.trimStart()
    if (line.test(head) || /^[^\n]{0,80}string="(?:true|false)">/.test(head)) return this.#refuse()
    this.#decided = true
    const text = this.#buffer
    this.#buffer = ''
    return this.#append(text)
  }

  // Every line completed by this fragment is checked; the line being typed is
  // checked when it completes or when the response ends.
  #append(text: string): string {
    const before = this.#value
    this.#value += text
    const from = before.lastIndexOf('\n') + 1, to = this.#value.lastIndexOf('\n')
    if (to >= from && this.#value.slice(from, to).split('\n').some(item => line.test(item))) { this.#refuse(); return text }
    return text
  }

  // Streamed fragments are append-only, but the retained text drops the line
  // the markup began on: what the model said stays, its markup does not.
  #refuse(): string {
    this.#error = error
    this.#buffer = ''
    const cut = this.#value.lastIndexOf('\n') + 1, last = this.#value.slice(cut).trim()
    if (last && (/(?:｜DSML｜|<\/?｜|parameter|invoke|="|string=)/.test(last) || openers.some(opener => opener.startsWith(last)))) this.#value = this.#value.slice(0, cut)
    return ''
  }
}

export const deepseekDialect: Dialect = {
  tool: plainDialect.tool,
  text: () => new DeepSeekText(),
}
