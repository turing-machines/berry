/** A document's words, read on the machine itself: whatever model stands behind it, a PDF the person sent is
 * text the machine can read with its own tools. Layout, images and scans are not text; an encrypted or
 * malformed document reads as nothing rather than as an error the model must reason about. */

import { isPdf } from "../../utils/media.ts"
import type { DocumentText } from "../../world/files.ts"

type TextItem = Readonly<{ str?: string; hasEOL?: boolean }>
type Page = Readonly<{ getTextContent(): Promise<Readonly<{ items: readonly TextItem[] }>>; cleanup?(): void }>
type Document = Readonly<{ numPages: number; getPage(index: number): Promise<Page> }>
type LoadingTask = Readonly<{ promise: Promise<Document>; destroy(): Promise<void> }>
type Reader = Readonly<{ getDocument(options: Readonly<Record<string, unknown>>): LoadingTask }>

/** Pages past this bound are not read: a document that long is read in parts through the file tools. */
const PAGE_LIMIT = 400

let reader: Promise<Reader> | undefined
const load = (): Promise<Reader> => reader ??= import("pdfjs-dist/legacy/build/pdf.mjs").then(module => module as unknown as Reader)

/** Extracts the document's text page by page, up to `limit` characters. */
export async function pdfText(bytes: Uint8Array, limit = 2 * 1024 * 1024): Promise<DocumentText | undefined> {
  if (!isPdf(bytes)) return undefined
  let task: LoadingTask | undefined
  try {
    const { getDocument } = await load()
    task = getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 })
    const document = await task.promise
    const pages = Math.min(document.numPages, PAGE_LIMIT)
    const parts: string[] = []
    let length = 0
    let truncated = document.numPages > PAGE_LIMIT
    for (let index = 1; index <= pages; index++) {
      const page = await document.getPage(index)
      const content = await page.getTextContent()
      let line = ""
      const lines: string[] = []
      for (const item of content.items) {
        if (typeof item.str === "string") line += item.str
        if (item.hasEOL) { lines.push(line); line = "" }
      }
      if (line !== "") lines.push(line)
      page.cleanup?.()
      const words = lines.map(value => value.replace(/[ \t]+/g, " ").trimEnd()).join("\n").trim()
      const part = `--- page ${index} of ${document.numPages} ---\n${words}`
      if (length + part.length > limit) { truncated = true; parts.push(part.slice(0, Math.max(0, limit - length))); break }
      parts.push(part)
      length += part.length + 2
    }
    return { text: parts.join("\n\n"), pages: document.numPages, truncated }
  } catch {
    return undefined
  } finally {
    await task?.destroy().catch(() => undefined)
  }
}
