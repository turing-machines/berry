import {filePartFields} from '../../runtime/memory/file.ts'
import {resultObject} from '../../runtime/linking/contract.ts'
import manifest from './package.json' with {type: 'json'}
import {fileCodec} from '../files/codec.ts'
import type {ContractDefinition, Schema} from '../../runtime/linking/contract.ts'
import {referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {pdfOperation, pdfLimits, pdfStandardFonts, type PDFOperation, type PDFFieldChange, type PDFTextChange, type PDFImageChange} from './operation.ts'
import {imageMediaType} from '../images/image.ts'

const file = {...referenceSchema, description: 'Retained PDF operand (up to 64 MiB).'}
const pages: Schema = {type: 'array', minItems: 1, maxItems: 1000, items: {type: 'integer', minimum: 1},
  description: 'One-based page numbers in order; omit to keep all pages.'}
const style: Schema = {type: 'object', description: 'Standard-font style for new or restyled text (no reflow).',
  properties: {font: {type: 'string', enum: [...pdfStandardFonts]}, size: {type: 'number', minimum: 0, maximum: 1000, description: 'Font size in PDF points.'},
    matrix: {type: 'array', minItems: 6, maxItems: 6, items: {type: 'number', minimum: -1000000, maximum: 1000000}, description: 'Invertible PDF text matrix [a,b,c,d,e,f] (e,f baseline origin).'},
    color: {type: 'array', minItems: 3, maxItems: 3, items: {type: 'integer', minimum: 0, maximum: 255}, description: 'Opaque RGB [r,g,b].'}},
  required: ['font', 'size', 'matrix', 'color'], additionalProperties: false}
const text: Schema = {type: 'object', properties: {page: {type: 'integer', minimum: 1},
  index: {type: 'integer', minimum: 0}, before: {type: 'string'},
  value: {type: 'string', description: 'Nonempty text without control characters.'}, style},
  oneOf: [
    {required: ['page', 'value', 'style'], not: {anyOf: [{required: ['index']}, {required: ['before']}]}},
    {required: ['page', 'index', 'before', 'value']},
  ], additionalProperties: false}
const definitions: Readonly<Record<PDFOperation['operation'], ContractDefinition>> = {
  read: {description: 'Extract structured PDF text blocks, tables (0-based row/col/spans, literal values), form widgets (id, fieldValue), and bounds (top-left rotated-page points) from a retained PDF. Reads up to 8 pages (first 8 by default; continue via nextPage). Native tags define semantics; untagged inferred tables are marked geometry—verify ambiguous tables with pdf_render before calculations and never invent missing cells or treat blank as zero. No OCR: pages with absent/suspect text or inferred tables auto-include up to 4 page images (visualReview.remaining lists more). Set objects:true for top-level editable textObjects/imageObjects indices and native coordinates. Password-protected PDFs require a decrypted operand.',
    input: {type: 'object', properties: {file, pages: {...pages, maxItems: pdfLimits.readPages, description: 'Up to 8 one-based pages; omit for first 8, continue from nextPage.'},
      objects: {type: 'boolean', description: 'Include native page-object indices/appearance for editing.'}}, required: ['file'], additionalProperties: false}, output: resultObject({parts: {type: 'array'}})},
  render: {description: 'Render up to 4 PDF pages as native PNG observations visible in context (default page 1, 1600px long edge), including saved form values. Read-only.',
    input: {type: 'object', properties: {file, pages: {...pages, maxItems: pdfLimits.renderPages, description: 'Up to 4 one-based pages; defaults to page 1.'},
      maxEdge: {type: 'integer', minimum: 64, maximum: 4096}}, required: ['file'], additionalProperties: false}, output: resultObject({parts: {type: 'array'}})},
  edit: {description: 'Edit retained PDF text/images (PDFium), form fields, and page selection/reordering (PDF.js); original stays immutable (64 MiB limit). Replace text with 1-based page, 0-based index, and exact before from pdf_read (omit style to preserve font/placement, or supply complete standard-font style); add text by omitting index/before with value+style. Insert image with retained file and x/y/width (aspect preserved); scale existing image with index, before matrix, and uniform scale. No reflow, OCR, redaction, or signing; page edits require unsigned, unencrypted PDFs. Form fields use widget id (string text, boolean checkbox/radio, string/array choice; each object/field edits once; radios switch but cannot clear). Returns retained PDF: review via pdf_render, publish via files_export.',
    input: {type: 'object', properties: {file, pages,
      filename: {type: 'string', description: 'Filename of the retained PDF result; this is not a filesystem destination.'},
      fields: {type: 'array', minItems: 1, maxItems: 1000, items: {type: 'object', properties: {
        id: {type: 'string'}, value: {oneOf: [{type: 'string'}, {type: 'boolean'}, {type: 'array', items: {type: 'string'}}]},
      }, required: ['id', 'value'], additionalProperties: false}},
      text: {type: 'array', minItems: 1, maxItems: 1000, items: text},
      images: {type: 'array', minItems: 1, maxItems: 100, items: {oneOf: [
        {type: 'object', properties: {page: {type: 'integer', minimum: 1}, file: referenceSchema,
          x: {type: 'number'}, y: {type: 'number'}, width: {type: 'number', minimum: 0, maximum: 1000000}},
          required: ['page', 'file', 'x', 'y', 'width'], additionalProperties: false},
        {type: 'object', properties: {page: {type: 'integer', minimum: 1}, index: {type: 'integer', minimum: 0},
          before: {type: 'array', minItems: 6, maxItems: 6, items: {type: 'number'}}, scale: {type: 'number', minimum: 0, maximum: 100}},
          required: ['page', 'index', 'before', 'scale'], additionalProperties: false},
      ]}},
    }, required: ['file', 'filename'], anyOf: ['pages', 'fields', 'text', 'images'].map(key => ({required: [key]})), additionalProperties: false}, output: resultObject({...filePartFields, source: referenceSchema})},
}

type ImageInput = Exclude<PDFImageChange, {image: Uint8Array}> | (Omit<Extract<PDFImageChange, {image: Uint8Array}>, 'image'> & {file: Reference})
type Input = Readonly<{file: Reference; filename?: string; pages?: readonly number[]; maxEdge?: number; objects?: boolean;
  fields?: readonly PDFFieldChange[]; text?: readonly PDFTextChange[]; images?: readonly ImageInput[]}>

// PDF.js and PDFium receive only these finite captured operands. The returned
// PNG parts carry the same explicit file references a model or another Call can consume.
export function pdfBindings() {
  return new Map((['read', 'render', 'edit'] as const).map(operation =>
    fileCodec('pdf.' + operation, definitions[operation], pdfLimits, manifest.dependencies, async (args, files, ctx) => {
      const {file, filename, images: supplied, ...options} = args as Input, source = await files.read(file)
      const images: PDFImageChange[] = []
      for (const operand of supplied ?? []) {
        if (!('file' in operand)) {images.push(operand); continue}
        const {file: image, ...placement} = operand, raster = await files.read(image)
        if (!imageMediaType(raster.manifest.mediaType)) throw new Error('PDF insertion requires a retained raster image')
        images.push({...placement, image: raster.bytes})
      }
      const result = await pdfOperation(source.bytes, {operation, ...options, ...(images.length && {images})}, ctx.signal)
      const value = {document: result.document, diagnostics: result.diagnostics, source: file}
      if (operation === 'read' || result.images) {
        const parts: Value[] = operation === 'read' ? [{data: value}] : []
        for (const image of result.images ?? []) {
          parts.push({text: 'Page ' + image.page + ' (' + image.width + ' × ' + image.height + ')'},
            await files.retain(image.bytes, 'page-' + image.page + '.png', 'image/png'))
        }
        return {parts}
      }
      if (!result.bytes || !filename) throw new Error('PDF edit did not produce a document')
      const part = await files.retain(result.bytes, filename, 'application/pdf')
      return {...value, ...part, sha256: (await ctx.content.open(part.file.$ref, ctx.signal)).sha256}
    })))
}
