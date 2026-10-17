import type {Annotation} from './annotation.ts'

// A reply quotes text above a message, as messengers show one. The message
// carries it as its leading Markdown block quote followed by a blank line: a
// model reads the quoted text as text, and messages sent before replies existed
// read as replies without being rewritten. Where the quote came from is its
// annotation, which the message carries for the agent apart from its text.
export type Reply = Readonly<{quote: string; annotation?: Annotation}>

// Markdown's block quote, line by line, so the quoted text keeps its lines and
// their indentation; blank lines around the quote are not part of it.
export const blockQuote = (text: string): string => text.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '').split(/\r?\n/)
  .map(line => line.trimEnd() ? '> ' + line.trimEnd() : '>').join('\n')

/** The text a message carries: its reply's quote, then its own text. */
export const replyText = (reply: Reply | undefined, text: string): string =>
  [reply && reply.quote.trim() ? blockQuote(reply.quote) : '', text.trim()].filter(Boolean).join('\n\n')

/** A text that opens with a block quote followed by a blank line, or by
 * nothing, replies to that quote; its own text follows. */
export function readReply(text: string): Readonly<{quote?: string; text: string}> {
  const match = /^((?:>[^\r\n]*(?:\r?\n|$))+)(?:[ \t]*(?:\r?\n|$))/.exec(text)
  if (!match) return {text}
  const quote = match[1]!.replace(/\r?\n$/, '').split(/\r?\n/).map(line => line.replace(/^> ?/, '')).join('\n')
  return quote.trim() ? {quote, text: text.slice(match[0].length)} : {text}
}
