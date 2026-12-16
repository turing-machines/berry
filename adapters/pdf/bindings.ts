import {filePartFields} from '../../runtime/memory/file.ts'
import {resultObject} from '../../runtime/linking/contract.ts'
import manifest from './package.json' with {type: 'json'}
import {fileCodec} from '../files/codec.ts'
import type {ContractDefinition, Schema} from '../../runtime/linking/contract.ts'
import {referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {pdfOperation, pdfLimits, pdfStandardFonts, type PDFOperation, type PDFFieldChange, type PDFTextChange, type PDFImageChange} from './operation.ts'
import {imageMediaType} from '../images/image.ts'

const file = {...referenceSchema, description: 'An explicitly supplied retained PDF operand, up to 64 MiB.'}
const pages: Schema = {type: 'array', minItems: 1, maxItems: 1000, items: {type: 'integer', minimum: 1},
  description: 'Existing one-based page numbers, in requested order. Editing keeps exactly these pages; omit to keep the whole document.'}
const style: Schema = {type: 'object', description: 'Complete standard-font style for new text or explicit restyling of an unmarked, unclipped object. Opaque filled text with normal blending, no paragraph reflow.',
  properties: {font: {type: 'string', enum: [...pdfStandardFonts]}, size: {type: 'number', minimum: 0, maximum: 1000, description: 'Positive font size in PDF points.'},
    matrix: {type: 'array', minItems: 6, maxItems: 6, items: {type: 'number', minimum: -1000000, maximum: 1000000}, description: 'Invertible PDF text matrix [a,b,c,d,e,f]; e,f set the baseline origin in PDF coordinates.'},
    color: {type: 'array', minItems: 3, maxItems: 3, items: {type: 'integer', minimum: 0, maximum: 255}, description: 'Opaque RGB fill [red,green,blue].'}},
  required: ['font', 'size', 'matrix', 'color'], additionalProperties: false}
const text: Schema = {type: 'object', properties: {page: {type: 'integer', minimum: 1},
  index: {type: 'integer', minimum: 0}, before: {type: 'string'},
  value: {type: 'string', description: 'Nonempty text without control characters.'}, style},
  oneOf: [
    {required: ['page', 'value', 'style'], not: {anyOf: [{required: ['index']}, {required: ['before']}]}},
    {required: ['page', 'index', 'before', 'value']},
  ], additionalProperties: false}
const definitions: Readonly<Record<PDFOperation['operation'], ContractDefinition>> = {
  read: {description: 'Extract structured PDF content directly from the retained attachment: ordered text blocks, tables with zero-based row/column and cell spans, literal values, page numbers and bounds in rotated-page points with top-left origin. Reads up to eight pages (the first eight by default); nextPage continues the document, never assume this batch covers every year. Native tags establish semantics where present. Untagged layout and aligned numeric tables are inferred, explicitly marked geometry; verify ambiguous tables with render before calculations. Do not invent missing cells or equate a blank cell with zero. No learned OCR is performed: pages with absent or suspect text or inferred table structure automatically include visible page images (up to four); visualReview.remaining identifies additional pages to render. Charts, scans and unusual layouts require visual inspection. objects:true additionally returns native editable textObjects (index, text, bounds, appearance) and imageObjects (index, bounds, width/height, matrix). These indices and native PDF coordinates address only top-level objects of this immutable operand, not paragraphs. Fields are vendor form widgets on selected pages; use their id and fieldValue for edits. Password-protected PDFs require a separately decrypted operand.',
    input: {type: 'object', properties: {file, pages: {...pages, maxItems: pdfLimits.readPages, description: 'One-based pages to read, up to eight. Omit for the first eight; continue from nextPage.'},
      objects: {type: 'boolean', description: 'Include native page-object indices and appearance for editing; omit for compact document analysis.'}}, required: ['file'], additionalProperties: false}, output: resultObject({parts: {type: 'array'}})},
  render: {description: 'Render PDF pages as native PNG image observations for visual inspection, including saved form values. Defaults to page 1 at a 1600-pixel long edge. The returned images are visible directly in model context; no filesystem export or separate reader is needed. Does not change the PDF.',
    input: {type: 'object', properties: {file, pages: {...pages, maxItems: pdfLimits.renderPages, description: 'One-based pages to render, up to four; defaults to page 1.'},
      maxEdge: {type: 'integer', minimum: 64, maximum: 4096}}, required: ['file'], additionalProperties: false}, output: resultObject({parts: {type: 'array'}})},
  edit: {description: 'Edit page text and images through PDFium, then save form values and/or select and reorder pages through PDF.js. To replace text, supply one-based page, zero-based index and exact before text from pdf_read on this operand; omit style to preserve its font and placement. Explicit style replaces its appearance using a standard PDF font. To add text such as a date, omit index/before and supply value and complete style. To insert a signature or other image, supply its retained file and PDF x/y/width; height preserves the image aspect ratio. To enlarge an existing image, supply its index and before matrix from pdf_read plus one uniform scale; position, rotation and proportions remain unchanged. No paragraph reflow, OCR, secure redaction or cryptographic signing. Page-content edits require unsigned, unencrypted documents. Use widget IDs for fields: strings for text, booleans for checkboxes/radio, export-value strings or arrays for choices. Each field or existing object may change only once. A selected radio can be switched but cannot be cleared. Saved content and fields are reopened and checked. The original remains immutable. Returns retained PDF bytes: review with pdf_render, then publish with files_export and the observed destination version. Input and output are each limited to 64 MiB.',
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
