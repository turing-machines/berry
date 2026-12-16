import type {PDFLayout} from './layout.ts'
import {workerOperation} from '../process/worker.ts'
import type {Value} from '../../runtime/memory/value.ts'

export const pdfLimits = Object.freeze({bytes: 64 * 1024 * 1024, resultBytes: 4 * 1024 * 1024, imagePixels: 8 * 1024 * 1024, readPages: 8, renderPages: 4, milliseconds: 60000})
export const pdfStandardFonts = ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
  'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique',
  'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic', 'Symbol', 'ZapfDingbats'] as const
export type PDFTextStyle = Readonly<{font: typeof pdfStandardFonts[number]; size: number; matrix: readonly number[]; color: readonly number[]}>
export type PDFFieldChange = Readonly<{id: string; value: string | boolean | readonly string[]}>
export type PDFTextChange = Readonly<{page: number; value: string} & (
  {index: number; before: string; style?: PDFTextStyle} | {index?: never; before?: never; style: PDFTextStyle})>
export type PDFImageChange = Readonly<{page: number} & (
  {image: Uint8Array; x: number; y: number; width: number; index?: never} |
  {index: number; before: readonly number[]; scale: number; image?: never})>
export type PDFOperation = Readonly<{operation: 'read'; pages?: readonly number[]; objects?: boolean; visuals?: boolean}>
  | Readonly<{operation: 'render'; pages?: readonly number[]; maxEdge?: number}>
  | Readonly<{operation: 'edit'; pages?: readonly number[]; fields?: readonly PDFFieldChange[]; text?: readonly PDFTextChange[]; images?: readonly PDFImageChange[]}>
export type PDFResult = Readonly<{document: Value; bytes?: Uint8Array;
  images?: readonly Readonly<{page: number; width: number; height: number; bytes: Uint8Array}>[]; diagnostics: string}>

// Decoding a finite retained operand has no filesystem publication authority.
// The worker owns vendor CPU/memory lifetime; Content and Files remain the only
// owners of retained results and version-checked workspace replacements.
export async function pdfOperation(bytes: Uint8Array, operation: PDFOperation, signal: AbortSignal): Promise<PDFResult> {
  signal.throwIfAborted()
  if (bytes.byteLength > pdfLimits.bytes) throw new Error('The PDF exceeds the 64 MiB encoded input allowance')
  return workerOperation<Omit<PDFResult, 'diagnostics'>>(import.meta.url.endsWith('.ts') ? new URL('./worker.ts', import.meta.url) : new URL('./worker.js', import.meta.url),
    {bytes, operation}, {milliseconds: pdfLimits.milliseconds, memoryMiB: 256}, signal)
}

export async function pdfPreviewLines(bytes: Uint8Array, signal: AbortSignal): Promise<string[]> {
  const result = await pdfOperation(bytes, {operation: 'read', visuals: false}, signal)
  const document = result.document as {pages: number; selected: readonly (PDFLayout & {number: number})[]; nextPage: number | null}
  const lines: string[] = []
  for (const page of document.selected) {
    lines.push('Page ' + page.number + ' of ' + document.pages)
    for (const block of page.blocks) {
      if (block.type === 'text') lines.push(block.text)
      else {
        const rows: string[][] = Array.from({length: block.rows}, () => [])
        for (const cell of block.cells) rows[cell.row]![cell.column] = cell.text
        for (const row of rows) lines.push(row.join('    '))
      }
    }
    if (!page.blocks.length) lines.push('[No text layer]')
    lines.push('')
  }
  if (document.nextPage) lines.push('[Preview limited to the first ' + document.selected.length + ' pages]')
  return lines
}
